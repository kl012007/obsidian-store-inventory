import { prepareZXingModule, readBarcodes, type ReadInputBarcodeFormat } from "zxing-wasm/reader";
import { codeIn, fromUpcE } from "./codes";
import wasm from "../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm";

let ready = false;

/** What to look for: dark bars on any colour, or light bars on a dark one. */
type Bars = "dark" | "light";

/**
 * Turns a picture into pure black and white, so that bars stand out on coloured packages too.
 * Each spot is compared with the darkest and lightest ones around it. For dark bars it goes by the
 * strongest of red, green and blue, which is high for every colour except black. For light bars the
 * weakest counts for half, which keeps every colour except white low, but still shows gold.
 */
export function flatten({ data, width, height }: Pick<ImageData, "data" | "width" | "height">, bars: Bars): Pick<ImageData, "data" | "width" | "height"> {
  const [size, across, down] = [32, Math.ceil(width / 32), Math.ceil(height / 32)];
  const light = new Uint8Array(width * height);
  const low = new Uint8Array(across * down).fill(255);
  const high = new Uint8Array(across * down);
  for (let y = 0, i = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++, p += 4) {
      const [r, g, b] = [data[p], data[p + 1], data[p + 2]];
      const v = (light[i] = bars === "dark" ? Math.max(r, g, b) : 255 - ((Math.min(r, g, b) + ((r * 2 + g * 5 + b) >> 3)) >> 1));
      const tile = ((y / size) | 0) * across + ((x / size) | 0);
      if (v < low[tile]) low[tile] = v;
      if (v > high[tile]) high[tile] = v;
    }
  }
  // Halfway between the extremes of a tile and its neighbours. Plain areas become white.
  const middle = new Uint8Array(across * down);
  for (let ty = 0; ty < down; ty++) {
    for (let tx = 0; tx < across; tx++) {
      let [lo, hi] = [255, 0];
      for (let ny = Math.max(0, ty - 1); ny <= Math.min(down - 1, ty + 1); ny++) {
        for (let nx = Math.max(0, tx - 1); nx <= Math.min(across - 1, tx + 1); nx++) {
          lo = Math.min(lo, low[ny * across + nx]);
          hi = Math.max(hi, high[ny * across + nx]);
        }
      }
      middle[ty * across + tx] = hi - lo < 24 ? 0 : (lo + hi) >> 1;
    }
  }
  const out = new Uint32Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    const row = ((y / size) | 0) * across;
    for (let x = 0; x < width; x++, i++) out[i] = light[i] >= middle[row + ((x / size) | 0)] ? 0xffffffff : 0xff000000;
  }
  return { data: new Uint8ClampedArray(out.buffer), width, height };
}

/** What products have, and what label printers in shops make. */
const BARS: ReadInputBarcodeFormat[] = ["EAN13", "EAN8", "UPCA", "UPCE", "ITF14", "Code128"];

type View = "plain" | Bars;

/** The codes in a picture, with how many lines of it say so. With `onlyBarcodes`, QR codes are not even looked for. */
async function look(image: ImageData, view: View, onlyBarcodes: boolean): Promise<Map<string, number>> {
  if (!ready) {
    // The reader normally downloads its engine; giving it the bytes keeps it offline.
    prepareZXingModule({ overrides: { wasmBinary: wasm.slice().buffer as ArrayBuffer } });
    ready = true;
  }
  const found = await readBarcodes((view === "plain" ? image : flatten(image, view)) as ImageData, {
    formats: onlyBarcodes ? BARS : [...BARS, "QRCode", "DataMatrix"],
    tryHarder: true,
    maxNumberOfSymbols: 4,
    ...(view === "plain" ? {} : { binarizer: "FixedThreshold" }),
  });
  const votes = new Map<string, number>();
  for (const r of found) {
    if (!r.isValid) continue;
    // The same number, however it is printed. What has none in it is kept as it is, to say so.
    const text = (r.format === "UPCE" ? fromUpcE(r.text) : null) ?? codeIn(r.text) ?? r.text;
    votes.set(text, (votes.get(text) ?? 0) + Math.max(1, r.lineCount));
  }
  return votes;
}

/** Reads a still picture in every way. A blurry code can be misread, so what most lines agree on comes first and the rest is dropped. */
export async function decode(image: ImageData, onlyBarcodes: boolean): Promise<string[]> {
  const votes = new Map<string, number>();
  for (const view of ["plain", "dark", "light"] as const) {
    for (const [text, n] of await look(image, view, onlyBarcodes)) votes.set(text, (votes.get(text) ?? 0) + n);
  }
  const most = Math.max(...votes.values());
  return [...votes].filter(([, n]) => n * 3 >= most).sort((a, b) => b[1] - a[1]).map(([text]) => text);
}

/** Reads live video. Misreads differ from frame to frame, so a code counts once a second frame agrees and no other comes close. */
export class LiveReader {
  private frame = 0;
  private seen = new Map<string, { frames: number; lines: number; last: number }>();

  async read(image: ImageData, onlyBarcodes: boolean): Promise<string[]> {
    const now = ++this.frame;
    for (const [text, s] of this.seen) if (now - s.last > 8) this.seen.delete(text);
    // Phones are slow, so the two harder ways take turns.
    for (const view of ["plain", now % 2 ? "dark" : "light"] as const) {
      for (const [text, lines] of await look(image, view, onlyBarcodes)) {
        const s = this.seen.get(text) ?? { frames: 0, lines: 0, last: 0 };
        this.seen.set(text, { frames: s.frames + (s.last === now ? 0 : 1), lines: s.lines + lines, last: now });
      }
    }
    // There can really be two, such as a product's own code and a shop's sticker. Those both keep coming back.
    const rival = (text: string, lines: number) => [...this.seen].some(([t, s]) => t !== text && s.lines * 3 > lines);
    return [...this.seen]
      .filter(([text, s]) => s.last === now && (s.frames >= 5 || (s.frames >= 2 && !rival(text, s.lines))))
      .sort((a, b) => b[1].lines - a[1].lines)
      .map(([text]) => text);
  }
}

export function grab(ctx: CanvasRenderingContext2D, source: CanvasImageSource, w: number, h: number, max: number): ImageData {
  const scale = Math.min(1, max / Math.max(w, h));
  const { canvas } = ctx;
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Photos are tried at several sizes: blur and screen patterns disappear at some of them. */
export async function decodePhoto(file: Blob, onlyBarcodes: boolean): Promise<string[]> {
  return withImage(file, async (img, ctx) => {
    for (const max of [1600, 1000, 2600, 640]) {
      const codes = await decode(grab(ctx, img, img.naturalWidth, img.naturalHeight, max), onlyBarcodes);
      if (codes.length) return codes;
    }
    return [];
  });
}

/** Makes a picture small enough to sync, with neither side longer than `max`. */
export const shrink = (file: Blob, max: number): Promise<Blob> =>
  withImage(file, async (img, ctx) => {
    grab(ctx, img, img.naturalWidth, img.naturalHeight, max);
    return new Promise<Blob>((done, fail) => ctx.canvas.toBlob((b) => (b ? done(b) : fail(new Error("No picture"))), "image/jpeg", 0.88));
  });

async function withImage<T>(file: Blob, work: (img: HTMLImageElement, ctx: CanvasRenderingContext2D) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = createEl("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No canvas");
    return await work(img, ctx);
  } finally {
    URL.revokeObjectURL(url);
  }
}
