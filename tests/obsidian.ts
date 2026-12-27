// Stands in for the parts of Obsidian that the tested files use.
export async function requestUrl(p: { url: string; method?: string; headers?: Record<string, string>; body?: string; contentType?: string }) {
  const res = await fetch(p.url, {
    method: p.method,
    body: p.body,
    headers: { "User-Agent": "Mozilla/5.0", ...p.headers, ...(p.contentType ? { "Content-Type": p.contentType } : {}) },
  });
  const arrayBuffer = await res.arrayBuffer();
  return { status: res.status, arrayBuffer, text: new TextDecoder().decode(arrayBuffer) };
}

export const notices: string[] = [];
export class Notice {
  constructor(text: string) {
    notices.push(text);
  }
  hide(): void {}
}

export class TAbstractFile {
  constructor(public path: string) {}
  get name(): string {
    return this.path.split("/").pop()!;
  }
}
export class TFile extends TAbstractFile {
  stat = { mtime: 0 };
  get basename(): string {
    return this.name.replace(/\.[^.]*$/, "");
  }
  get extension(): string {
    return this.name.split(".").pop()!;
  }
}
export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

/** What Obsidian itself is in. */
export const interfaceIn = { language: "en" };
export const getLanguage = (): string => interfaceIn.language;
export const normalizePath = (p: string): string => p.replace(/[\\/]+/g, "/").replace(/^\/|\/$/g, "") || "/";
export const arrayBufferToBase64 = (b: ArrayBuffer): string => Buffer.from(b).toString("base64");
export const base64ToArrayBuffer = (s: string): ArrayBuffer => new Uint8Array(Buffer.from(s, "base64")).buffer;

export function getFrontMatterInfo(text: string) {
  const m = text.match(/^---[ \t]*\r?\n([\s\S]*?)(?<=\n)---[ \t]*(?:\r?\n|$)/);
  if (!m) return { exists: false, frontmatter: "", from: 0, to: 0, contentStart: 0 };
  const from = text.indexOf("\n") + 1;
  return { exists: true, frontmatter: m[1], from, to: from + m[1].length, contentStart: m[0].length };
}

/** A small part of YAML: one property per line, with JSON or plain values and "- " lists. Throws on anything else. */
export function parseYaml(text: string): unknown {
  const out: Record<string, unknown> = {};
  let list: unknown[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const item = line.match(/^\s*- (.*)$/);
    if (item && list) {
      list.push(scalar(item[1]));
      continue;
    }
    const m = line.match(/^("(?:[^"\\]|\\.)*"|[^\s"'[\]{}:-][^:"]*):(?: +(.*))?$/);
    if (!m) throw new Error(`YAML: ${line}`);
    const key = m[1].startsWith('"') ? JSON.parse(m[1]) : m[1];
    if (Object.keys(out).includes(key)) throw new Error(`YAML: repeated ${key}`);
    list = [];
    const [k, v] = [key, m[2]?.trim()];
    const items = list;
    Object.defineProperty(out, k, v ? { value: scalar(v), enumerable: true, writable: true, configurable: true } : { get: () => (items.length ? items : null), enumerable: true, configurable: true });
  }
  const done = Object.entries(out).map(([k, v]) => [k, v]);
  return done.length ? Object.fromEntries(done) : null;
}

function scalar(s: string): unknown {
  if (/^["[{]/.test(s)) return JSON.parse(s);
  if (/: |^[&*!|>%@`']/.test(s)) throw new Error(`YAML: ${s}`);
  if (/^(null|~|)$/.test(s)) return null;
  if (/^(true|false)$/.test(s)) return s === "true";
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
}

/** JSON is YAML too. */
export const stringifyYaml = (o: Record<string, unknown>): string =>
  Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}\n`).join("");

export class Events {
  private all = new Map<string, Set<(...data: unknown[]) => unknown>>();
  on(name: string, cb: (...data: unknown[]) => unknown): { name: string; cb: typeof cb } {
    if (!this.all.has(name)) this.all.set(name, new Set());
    this.all.get(name)!.add(cb);
    return { name, cb };
  }
  offref(ref: { name: string; cb: (...data: unknown[]) => unknown }): void {
    this.all.get(ref.name)?.delete(ref.cb);
  }
  trigger(name: string, ...data: unknown[]): void {
    this.all.get(name)?.forEach((cb) => cb(...data));
  }
}
