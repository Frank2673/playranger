import { inflateSync } from "node:zlib";

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
  if (upDistance <= upperLeftDistance) return up;
  return upperLeft;
}

export function decodePng(input: Uint8Array): RgbaImage {
  const bytes = Buffer.from(input);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("PNG_INVALID");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  let ended = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      if (length !== 13 || width) throw new Error("PNG_INVALID");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      ended = true;
      break;
    }
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!ended || !width || !height || !channels || bitDepth !== 8 || interlace !== 0 || width * height > 33_554_432) {
    throw new Error("PNG_UNSUPPORTED");
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rowBytes = width * channels;
  if (raw.length !== (rowBytes + 1) * height) throw new Error("PNG_INVALID");
  const rgba = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(rowBytes);
  let sourceOffset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[sourceOffset++]!;
    if (filter > 4) throw new Error("PNG_INVALID");
    const row = new Uint8Array(rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= channels ? row[x - channels]! : 0;
      const up = previous[x]!;
      const upperLeft = x >= channels ? previous[x - channels]! : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upperLeft);
      row[x] = (raw[sourceOffset++]! + predictor) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const source = x * channels;
      const target = (y * width + x) * 4;
      if (colorType === 0 || colorType === 4) {
        const gray = row[source]!;
        rgba[target] = gray; rgba[target + 1] = gray; rgba[target + 2] = gray;
        rgba[target + 3] = colorType === 4 ? row[source + 1]! : 255;
      } else {
        rgba[target] = row[source]!; rgba[target + 1] = row[source + 1]!; rgba[target + 2] = row[source + 2]!;
        rgba[target + 3] = colorType === 6 ? row[source + 3]! : 255;
      }
    }
    previous = row;
  }
  return { width, height, data: rgba };
}
