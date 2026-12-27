import { type TFile } from "obsidian";
import { Level, levelOf, textIn } from "./item";
import { money, showCount } from "./money";
import type { Store } from "./store";
import type { Props } from "./sync-core";
import { locale, t } from "./words";

/** What is needed to show an item. */
export interface Look {
  file: TFile;
  title: string;
  /** Its brand and unit. */
  about: string;
  photo: string | null;
  stock: number;
  unit?: string;
  level: Level;
  price?: string;
}

export const inStock = (l: Pick<Look, "stock" | "unit">): string => t`${showCount(l.stock, l.unit, locale())} in stock`;
export const levelText = (level: Level): string => (level === "out" ? t("Out of stock") : level === "low" ? t("Low stock") : "");

export function lookOf(store: Store, file: TFile): Look {
  const props = store.props(file) ?? {};
  const goods = store.goodsOf(props);
  return {
    file, title: store.title(file), about: [textIn(props.brand), textIn(props.category)].filter(Boolean).join(" · "), photo: store.photoSrc(file),
    stock: goods.stock, unit: textIn(props.unit), level: levelOf(goods), price: goods.sell === undefined ? undefined : money(goods.sell, store.currency, locale()),
  };
}

const tint = (s: string): number => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

/** Its photo, or its first letters on a quiet colour of its own. */
export function drawPhoto(parent: HTMLElement, title: string, photo: string | null): HTMLElement {
  const el = parent.createDiv("stinv-photo");
  const letters = () => {
    el.setCssProps({ "--stinv-tint": String(tint(title)) });
    el.addClass("is-blank");
    const all = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    // The "1" of "Rice 1 kg" says little.
    const [a = "", b = ""] = [all[0], ...all.slice(1).filter((w) => !/\p{N}/u.test(w) && w.length > 2)].filter(Boolean);
    el.createSpan({ text: ((a.match(/./u)?.[0] ?? "") + (b.match(/./u)?.[0] ?? "")).toLocaleUpperCase(locale()) });
  };
  if (!photo) letters();
  else {
    const img = el.createEl("img", { attr: { src: photo, alt: "", loading: "lazy", referrerpolicy: "no-referrer" } });
    img.addEventListener("error", () => {
      img.remove();
      letters();
    });
  }
  return el;
}

/** Shown elsewhere, or not worth showing. */
const KNOWN = new Set([
  "type", "title", "barcode", "sku", "category", "brand", "supplier", "unit", "photo", "url", "added", "received", "stock", "minStock", "sellPrice", "buyPrice", "vat", "soldAs", "itemId", "tags", "aliases", "cssclasses",
]);
/** Where something stands, and whatever else the user wrote on it. */
export const placeOf = (props: Props): string =>
  Object.entries(props)
    .filter(([k, v]) => !KNOWN.has(k) && (typeof v === "string" || typeof v === "number") && String(v).trim() && String(v).length < 40)
    .slice(0, 4).map(([k, v]) => (k === "location" ? String(v) : `${t(k)} ${v}`)).join(" · ");
