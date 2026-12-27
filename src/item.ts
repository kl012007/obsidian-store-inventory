import { fold, toCode, toGtin } from "./codes";
import { tidy } from "./money";
import { ORDER } from "./order";
import type { Props } from "./sync-core";
import { t } from "./words";

/** The `type` of a note about something that is sold. */
export const ITEM = "store-item";

/** What an item is, apart from how many there are and what they cost. */
export interface ItemData {
  title?: string;
  barcode?: string;
  /** The store's own code for it. */
  sku?: string;
  category?: string;
  brand?: string;
  supplier?: string;
  /** What it is counted in, such as "kg". Pieces if it says nothing. */
  unit?: string;
  location?: string;
  description?: string;
  url?: string;
  /** Web addresses, the best one first. */
  photos?: string[];
}

/** The texts among them, which are also the properties they are kept in. */
export const DETAILS = ["barcode", "sku", "category", "brand", "supplier", "unit", "location", "url"] as const;

/** What an item is sold for, was bought for, and how many there are. */
export interface Goods {
  sell?: number;
  buy?: number;
  /** Its own rate, or the store's. */
  vat?: number;
  /** With this many or fewer left, it is time to order more. */
  low?: number;
  /** How many ever came in, and how many of them are left. */
  received: number;
  stock: number;
}

export type Level = "ok" | "low" | "out";
/** Whether something has to be ordered. Without a number to warn at, only when nothing is left. */
export const levelOf = ({ stock, low }: Pick<Goods, "stock" | "low">): Level => (stock <= 0 ? "out" : low !== undefined && stock <= low ? "low" : "ok");

export const numberIn = (x: unknown): number | undefined => (x !== null && x !== "" && typeof x !== "boolean" && !Array.isArray(x) && Number.isFinite(Number(x)) ? Number(x) : undefined);
export const textIn = (x: unknown): string | undefined => (typeof x === "string" || typeof x === "number" ? String(x).trim() || undefined : undefined);

/** A note that was never counted has none, or as many left as somebody wrote down as its stock. */
export const receivedOf = (props: Props, sold = 0): number => tidy(numberIn(props.received) ?? (numberIn(props.stock) ?? 0) + sold);

export const goodsIn = (props: Props, sold: number, vat?: number): Goods => {
  const received = receivedOf(props, sold);
  return { sell: numberIn(props.sellPrice), buy: numberIn(props.buyPrice), vat: numberIn(props.vat) ?? vat, low: numberIn(props.minStock), received, stock: tidy(received - sold) };
};

export const barcodeOf = (props: Props): string | null => (typeof props.barcode === "number" ? toGtin(props.barcode) : null) ?? toCode(props.barcode);

/** What an item or an order is known by, here and on other devices. */
export function idOf(props: Props | undefined | null): string | null {
  if (props?.type === ORDER) return typeof props.orderId === "string" && props.orderId ? props.orderId : null;
  if (props?.type !== ITEM) return null;
  const code = barcodeOf(props);
  if (code) return code;
  if (typeof props.itemId === "string" && props.itemId) return props.itemId;
  return `t:${fold(String(props.title ?? ""))}|${fold(textIn(props.brand) ?? "")}`;
}

export const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The properties every item has, whatever its template says. `photo` is already a link or an address. */
export const itemProps = (item: ItemData, photo: string | undefined): Props => ({
  type: ITEM,
  title: item.title ?? t("Unnamed item"),
  ...Object.fromEntries(DETAILS.map((k) => [k, item[k]])),
  photo,
  added: today(),
});

/** Reads a note back. */
export const readItem = (props: Props, name: string): ItemData => ({
  title: textIn(props.title) ?? name,
  ...Object.fromEntries(DETAILS.map((k) => [k, textIn(props[k])])),
  barcode: barcodeOf(props) ?? textIn(props.barcode),
});
