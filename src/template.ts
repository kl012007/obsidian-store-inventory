import { getFrontMatterInfo, parseYaml, stringifyYaml } from "obsidian";
import { ITEM, ItemData, itemProps, today } from "./item";
import type { Props } from "./sync-core";
import { t } from "./words";

/** The code block that shows an item or an order in its note. */
export const BLOCK = "store-inventory";
const CARD = `\`\`\`${BLOCK}\n\`\`\``;

/** Templates put in the Templates folder the first time. After that they belong to the user. By their English names. */
export const STARTERS = ["Item", "Simple"] as const;

/** With its headings in the user's language. */
export const starter = (name: string): string => (name === "Simple" ? `${CARD}\n` : `${CARD}\n\n{{description}}\n\n## ${t("Notes")}\n`);

export const PLACEHOLDERS = ["title", "barcode", "sku", "category", "brand", "supplier", "unit", "location", "photo", "url", "description", "date"] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

export function splitNote(content: string): { props: Props; body: string } {
  const info = getFrontMatterInfo(content);
  if (!info.exists) return { props: {}, body: content };
  const parsed: unknown = parseYaml(info.frontmatter);
  return {
    props: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Props) : {},
    body: content.slice(info.contentStart),
  };
}

export const joinNote = (props: Props, body: string): string => `---\n${stringifyYaml(props)}---\n${body.replace(/^\n+/, "")}`;

/** Fills in a template. Its own properties are kept, and win over the item's when they have a value. */
export function render(template: string, item: ItemData, photo: string | undefined): string {
  const values: Record<Placeholder, unknown> = {
    title: item.title, barcode: item.barcode, sku: item.sku, category: item.category, brand: item.brand, supplier: item.supplier, unit: item.unit, location: item.location,
    photo, url: item.url, description: item.description, date: today(),
  };
  // {{title}} means something else in YAML, so it is swapped for a plain word until the YAML has been read.
  const info = getFrontMatterInfo(template);
  const front = info.exists ? template.slice(info.from, info.to).replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => (k in values ? `stinvvar_${k}_` : all)) : "";
  let own: Props = {};
  if (front.trim()) {
    const parsed: unknown = parseYaml(front);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) own = fill(parsed, values) as Props;
  }
  const props: Props = {};
  for (const [k, v] of Object.entries(itemProps(item, photo))) if (v !== undefined) props[k] = v;
  for (const [k, v] of Object.entries(own)) if (!(k in props) || (v !== null && v !== "" && v !== undefined)) props[k] = v ?? null;
  props.type = ITEM;
  const body = (info.exists ? template.slice(info.contentStart) : template)
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => (k in values ? asText(values[k as Placeholder]) : all))
    .replace(/\n{3,}/g, "\n\n");
  return joinNote(props, body);
}

const asText = (v: unknown): string => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));

function fill(v: unknown, values: Record<string, unknown>): unknown {
  if (Array.isArray(v)) return v.flatMap((x) => fill(x, values)).filter((x) => x !== undefined);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)]));
  if (typeof v !== "string") return v;
  const whole = v.match(/^stinvvar_(\w+?)_$/);
  if (whole) return values[whole[1]];
  return v.replace(/stinvvar_(\w+?)_/g, (_, k: string) => asText(values[k]));
}

/** Adds what a template has and a note lacks. Never changes or removes anything already there. */
export function applyTemplate(note: string, rendered: string): string {
  const [have, add] = [splitNote(note), splitNote(rendered)];
  const props = { ...have.props };
  for (const [k, v] of Object.entries(add.props)) if (!(k in props)) props[k] = v;
  const heading = (l: string) => l.match(/^#{1,6}\s+(.*?)\s*$/)?.[1].toLowerCase();
  const present = new Set(have.body.split("\n").map(heading));
  let body = have.body.trimEnd();
  for (const section of add.body.split(/^(?=#{1,6}\s)/m)) {
    const h = heading(section.split("\n")[0]);
    if (h && !present.has(h)) body += `\n\n${section.trimEnd()}`;
  }
  const [card, whole] = [new RegExp(`^\`\`\`${BLOCK}\\b`, "m"), new RegExp(`^\`\`\`${BLOCK}\\b[\\s\\S]*?^\`\`\``, "m")];
  if (card.test(add.body) && !card.test(have.body)) body = `${add.body.match(whole)?.[0] ?? ""}\n\n${body.trimStart()}`;
  return joinNote(props, `${body}\n`);
}
