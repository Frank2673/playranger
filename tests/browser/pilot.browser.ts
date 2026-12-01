import { expect, test } from "vitest";
import { createServer } from "node:http";
import { PilotBrowser } from "../../packages/runner/src/pilot-browser.ts";

async function fixture(drift: boolean, run: (url: string, counters: { privateRequests: number }) => Promise<void>) {
  const counters = { privateRequests: 0 };
  const server = createServer((req, res) => {
    if (req.url !== "/") { counters.privateRequests++; res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><html><body><canvas width="200" height="100"></canvas><script>
      let index = 0, done = false;
      const canvas = document.querySelector('canvas');
      canvas.getContext('2d').fillRect(20, 20, 50, 50);
      fetch('/api/private', {method:'POST',body:'do-not-send'}).catch(() => {});
      function observe() {
        if (${drift}) index++;
        return {version:'pilot-0.1',projectId:'browser-fixture',buildId:'test-build',observationId:'obs-'+index,
          checkpointId:'initial',paused:true,rng:{kind:'not_applicable',seed:null},facts:{done},
          legalActions:done?[]:[{id:'finish',label:'Finish fixture'}],terminal:done};
      }
      window.__playrangerPilot = {observe:async()=>observe(),reset:async()=>{index=0;done=false;return observe()},
        act:async command=>{done=true;index++;return observe()}};
    </script></body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test fixture bind failed");
    await run(`http://127.0.0.1:${address.port}/`, counters);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}
test("实际浏览器桥与 PNG：重置、动作、回执；同源 POST 也不发送", async () => {
  await fixture(false, async (url, counters) => {
    const driver = await PilotBrowser.open(url);
    try {
      expect((await driver.reset("start-path")).facts.done).toBe(false);
      const before = await driver.capture();
      expect(before.png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      await driver.act({ actionId: "finish", expectedObservationId: before.snapshot.observationId });
      expect((await driver.capture()).snapshot.facts.done).toBe(true);
      expect(counters.privateRequests).toBe(0);
    } finally { await driver.close(); }
  });
}, 20000);
test("截图前后状态变化必须拒绝同帧声明", async () => {
  await fixture(true, async url => {
    const driver = await PilotBrowser.open(url);
    try { await expect(driver.capture()).rejects.toThrow("PILOT_FRAME_STATE_DRIFT"); }
    finally { await driver.close(); }
  });
}, 20000);
