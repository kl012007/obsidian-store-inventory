import { describe, expect, it } from "vitest";
import { decode, LiveReader } from "../src/decode";

const LEFT = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
const flip = (s: string) => [...s].map((c) => (c === "1" ? "0" : "1")).join("");
function bars(code: string): string {
  const left = [...code.slice(1, 7)].map((d, i) => (PARITY[Number(code[0])][i] === "L" ? LEFT[Number(d)] : [...flip(LEFT[Number(d)])].reverse().join("")));
  return `101${left.join("")}01010${[...code.slice(7)].map((d) => flip(LEFT[Number(d)])).join("")}101`;
}

type Colour = [number, number, number];
/** A package in one colour with a barcode printed right on it, seen by a camera with noise in uneven light. */
function photo(code: string | null, ground: Colour, ink: Colour, seed = 1): ImageData {
  const [width, height, unit] = [640, 360, 3];
  const data = new Uint8ClampedArray(width * height * 4);
  const line = code ? bars(code) : "";
  const noise = () => (((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5) * 14;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = y > 100 && y < 250 && line[Math.floor((x - 175) / unit)] === "1";
      const light = 0.65 + (x / width) * 0.35;
      for (let c = 0; c < 3; c++) data[(y * width + x) * 4 + c] = (on ? ink : ground)[c] * light + noise();
      data[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { data, width, height } as unknown as ImageData;
}

const CODE = "8690504000006";
const BLACK: Colour = [14, 12, 12];
const WHITE: Colour = [240, 240, 236];

describe("barcodes on any background", () => {
  it.each<[string, Colour, Colour]>([
    ["black on white", WHITE, BLACK], ["black on red", [190, 25, 30], BLACK], ["black on dark red", [110, 14, 20], BLACK], ["black on navy", [28, 40, 100], BLACK],
    ["black on green", [30, 130, 60], BLACK], ["black on brown", [110, 70, 40], BLACK], ["white on black", BLACK, WHITE], ["white on red", [180, 25, 30], WHITE],
    ["white on blue", [30, 60, 150], WHITE], ["gold on black", BLACK, [190, 150, 70]], ["green on orange", [235, 130, 40], [15, 80, 45]],
  ])("reads %s", async (_, ground, ink) => {
    expect(await decode(photo(CODE, ground, ink), true)).toEqual([CODE]);
    const live = new LiveReader();
    const seen: string[][] = [];
    for (let f = 1; f <= 4; f++) seen.push(await live.read(photo(CODE, ground, ink, f), true));
    expect(seen[0]).toEqual([]); // one frame alone could be a misread
    expect([...new Set(seen.flat())]).toEqual([CODE]);
  });
  it("sees nothing where nothing is", async () => {
    expect(await decode(photo(null, [190, 25, 30], BLACK), true)).toEqual([]);
    const live = new LiveReader();
    for (let f = 1; f <= 4; f++) expect(await live.read(photo(null, WHITE, BLACK, f), false)).toEqual([]);
  });
  it("forgets what it saw long ago", async () => {
    const live = new LiveReader();
    await live.read(photo(CODE, WHITE, BLACK), true);
    for (let f = 0; f < 9; f++) await live.read(photo(null, WHITE, BLACK), true);
    expect(await live.read(photo(CODE, WHITE, BLACK), true)).toEqual([]);
  });
});
