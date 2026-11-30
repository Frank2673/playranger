import Phaser from "phaser";
import type { GameState } from "../../../packages/protocol/src/index.ts";

const tile = 64;
const origin = { x: 48, y: 40 };
export class TestScene extends Phaser.Scene {
  private state: GameState | null = null;
  private player!: Phaser.GameObjects.Image;
  private objects: Phaser.GameObjects.GameObject[] = [];
  private grid!: Phaser.GameObjects.Graphics;
  constructor() { super("test-world"); }
  preload() {
    this.load.svg("ranger", "/assets/ranger.svg");
    this.load.svg("chest", "/assets/chest.svg");
  }
  create() {
    this.grid = this.add.graphics();
    this.player = this.add.image(0, 0, "ranger").setDisplaySize(42, 53).setDepth(10);
    this.draw();
  }
  sync(state: GameState) {
    this.state = structuredClone(state);
    if (this.grid) this.draw();
  }
  private draw() {
    if (!this.state) return;
    const state = this.state;
    this.grid.clear();
    for (const object of this.objects) object.destroy();
    this.objects = [];
    this.grid.fillStyle(0xe5eee3).fillRoundedRect(24, 16, 624, 496, 12);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 9; x++) {
        const px = origin.x + x * tile, py = origin.y + y * tile;
        this.grid.fillStyle((x + y) % 2 ? 0xd5e3cf : 0xdce8d6).fillRoundedRect(px + 2, py + 2, 60, 60, 5);
        this.grid.fillStyle(0xb4ccac, .6);
        if ((x * 7 + y * 3) % 5 === 0) {
          this.grid.fillRect(px + 10, py + 46, 2, 5).fillRect(px + 14, py + 43, 2, 8);
        }
        if (state.walls.some(wall => wall.x === x && wall.y === y)) {
          this.grid.fillStyle(0x7d9e8c).fillRoundedRect(px + 7, py + 11, 50, 45, 5);
          this.grid.fillStyle(0xa9bfa9).fillRoundedRect(px + 7, py + 5, 50, 39, 5);
          this.grid.lineStyle(2, 0xc5d3bc).strokeRect(px + 15, py + 13, 33, 20);
        }
      }
    }
    const point = (position: { x: number; y: number }) =>
      ({ x: origin.x + position.x * tile + 32, y: origin.y + position.y * tile + 30 });
    const exit = point(state.exitPosition);
    this.grid.fillStyle(state.hasKey ? 0x467a67 : 0x91aa98).fillRoundedRect(exit.x - 23, exit.y - 25, 46, 50, 8);
    this.grid.fillStyle(0xd9efd2).fillRoundedRect(exit.x - 14, exit.y - 16, 28, 34, 4);
    this.objects.push(this.add.text(exit.x, exit.y, "EXIT", {
      fontFamily: "Consolas", fontSize: "10px", color: "#315649",
    }).setOrigin(.5));
    if (!state.hasKey) {
      const key = point(state.keyPosition);
      this.grid.lineStyle(5, 0xc69237).strokeCircle(key.x - 5, key.y - 3, 7);
      this.grid.lineBetween(key.x, key.y + 3, key.x + 10, key.y + 13);
      this.grid.lineBetween(key.x + 7, key.y + 9, key.x + 13, key.y + 4);
    }
    for (const chest of state.chests) {
      const at = point(chest.position);
      const image = this.add.image(at.x, at.y, "chest").setDisplaySize(49, 49).setAlpha(chest.opened ? .55 : 1);
      this.objects.push(image);
      this.objects.push(this.add.text(at.x, at.y + 28, chest.opened ? "已开启" : `+${chest.reward}`, {
        fontFamily: "Microsoft YaHei", fontSize: "10px", color: "#48634f",
      }).setOrigin(.5));
    }
    const player = point(state.player);
    this.player.setPosition(player.x, player.y - 6);
  }
}
export function createWorld(parent: HTMLElement, state: GameState) {
  const scene = new TestScene();
  const game = new Phaser.Game({
    type: Phaser.CANVAS,
    width: 672, height: 528, parent, transparent: true,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: [scene], render: { antialias: true },
    audio: { noAudio: true },
  });
  scene.sync(state);
  return { sync: (next: GameState) => scene.sync(next), destroy: () => game.destroy(true) };
}
