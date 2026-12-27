/** What a cell of a spreadsheet or database can hold. */
export type Cell = string | number | boolean | null | Uint8Array;

export interface Table {
  name: string;
  columns: string[];
  rows: Cell[][];
}

/** Makes names different where they only differ in case, as databases don't tell those apart. */
export function unique(names: string[], taken: string[] = []): string[] {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  return names.map((name) => {
    let free = name;
    for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name} ${n}`;
    used.add(free.toLowerCase());
    return free;
  });
}

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A table from a file, where a cell can still be anything. */
export interface Sheet {
  name: string;
  columns: string[];
  rows: unknown[][];
}

/** Excel in Turkey saves CSV in an older encoding, where ş and ğ would come out wrong. */
export function readText(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1254").decode(data);
  }
}
