import { normalizePath } from "obsidian";
import { fold } from "./codes";
import { codeOfCurrency, parseCount } from "./money";
import { parseRate } from "./order";
import { type CategoryRate, readRates } from "./vat";
import { inLanguage, t } from "./words";

/** How a store sells. The same on every device, so whoever changed it last decides. */
export interface Terms {
  currency?: string;
  /** In percent, for items that have no rate of their own and none from their category. */
  vat?: number;
  /** For each category that has one. Undefined if nobody ever chose any, also on older devices. */
  rates?: CategoryRate[];
  /** Prices don't have the VAT in them. */
  vatOnTop?: boolean;
  /** With this many or fewer left, an item is low, unless it says its own number. */
  low?: number;
  /** When any of these changed. */
  changed?: number;
}

/** The language that its folders are called in. They keep it, also if the user goes on in the other one. */
export type FolderNames = "en" | "tr";

/** One store. Each has its own items, orders, photos, templates and sync. */
export interface StoreConfig extends Terms {
  /** The same on every device that has this store. */
  id: string;
  name: string;
  folder: string;
  names: FolderNames;
  /** Whether other devices get it. */
  sync: boolean;
  /** Name of the template that new items get. */
  template: string;
}

/** What another device says about its stores. */
export interface Offer extends Terms {
  id: string;
  name: string;
  sync: boolean;
}

/** The first store, which every device has. */
export const MAIN = "main";

/** From storage or another device, so checked. */
export function readTerms(x: Partial<Terms> | null | undefined): Terms {
  const [currency, vat, low] = [codeOfCurrency(x?.currency), parseRate(x?.vat), parseCount(x?.low, "en")];
  const rates = readRates(x?.rates);
  return {
    ...(currency ? { currency } : {}), ...(vat !== undefined ? { vat } : {}), ...(rates ? { rates } : {}), ...(x?.vatOnTop === true ? { vatOnTop: true } : {}), ...(low !== null && low >= 0 ? { low } : {}),
    // Far beyond any clock, nobody could change it any more.
    ...(typeof x?.changed === "number" && x.changed > 0 && x.changed < 1e15 ? { changed: x.changed } : {}),
  };
}
const sameTerms = (a: Terms, b: Terms): boolean => a.currency === b.currency && a.vat === b.vat && !!a.vatOnTop === !!b.vatOnTop && a.low === b.low && JSON.stringify(readRates(a.rates)) === JSON.stringify(readRates(b.rates));

export function withTerms(config: StoreConfig, terms: Terms): StoreConfig {
  const { currency: _c, vat: _v, rates: _r, vatOnTop: _o, low: _l, changed: _w, ...rest } = config;
  return { ...rest, ...readTerms(terms) };
}
/** As it was changed here. */
export const changeTerms = (config: StoreConfig, terms: Terms): StoreConfig =>
  sameTerms(config, terms) ? config : withTerms(config, { ...terms, changed: Math.max(Date.now(), (config.changed ?? 0) + 1) });
/** As another device has it, if that is later. Null if nothing changes. A device that knows no rates for categories never takes them away. */
export function followTerms(config: StoreConfig, offer: Offer): StoreConfig | null {
  if (!config.sync || !offer.sync) return null;
  if ((offer.changed ?? 0) > (config.changed ?? 0)) return withTerms(config, { ...offer, rates: offer.rates ?? config.rates });
  return offer.rates && !config.rates ? { ...config, rates: offer.rates } : null;
}
/**
 * For a store that was just made with a guessed currency. It gives way to any that somebody chose, and of several
 * guesses the first one stays, so that a phone that is added later doesn't bring another currency along.
 */
const guessed = (now: number): number => Math.max(1, Math.round((4e12 - now) / 1000));

const isId = (x: unknown): x is string => typeof x === "string" && /^[\p{L}\p{N}-]{1,60}$/u.test(x) && x !== "constructor" && x !== "prototype";
const cleanName = (x: unknown): string => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, 60) : "");
const namesNow = (): FolderNames => (t("Items") === "Items" ? "en" : "tr");

/** The first store of a new vault. */
export function firstStore(currency: string): StoreConfig {
  return { id: MAIN, name: t("Store"), folder: t("Store"), names: namesNow(), sync: true, template: t("Item"), currency, changed: guessed(Date.now()) };
}

export function readStores(saved: unknown, first: () => StoreConfig): StoreConfig[] {
  const read = (x: Partial<StoreConfig> | null): StoreConfig[] => {
    const folder = typeof x?.folder === "string" && x.folder.trim() ? normalizePath(x.folder.trim()) : "";
    const name = cleanName(x?.name) || (folder.split("/").pop() ?? "");
    const names: FolderNames = x?.names === "tr" ? "tr" : "en";
    return isId(x?.id) && folder ? [{ id: x.id, name, folder, names, sync: x.sync !== false, template: cleanName(x.template) || inLanguage(names, () => t("Item")), ...readTerms(x) }] : [];
  };
  const all = (Array.isArray(saved) ? (saved as Partial<StoreConfig>[]) : []).flatMap(read);
  const list = all.filter((l, i) => all.findIndex((o) => o.id === l.id) === i);
  if (!list.some((l) => l.id === MAIN)) list.unshift(first());
  return list;
}

export function readOffers(x: unknown): Offer[] {
  return (Array.isArray(x) ? (x as Partial<Offer>[]) : []).slice(0, 100).flatMap((o) => (isId(o?.id) && cleanName(o.name) ? [{ id: o.id, name: cleanName(o.name), sync: o.sync !== false, ...readTerms(o) }] : []));
}

/** The folder a store gets if nothing else is chosen. */
export const folderFor = (name: string): string => cleanName(name).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");

/** Checks what was typed. Returns the folder, or throws what is wrong with it. */
export function checkFolder(typed: string, others: StoreConfig[]): string {
  const folder = normalizePath(typed.trim());
  if (!folder || folder === "/" || folder.split("/").some((p) => !p || p.startsWith("."))) throw new Error(t("Choose a folder that isn't hidden."));
  const at = (f: string) => `${f.toLowerCase()}/`;
  const clash = others.find((o) => at(o.folder).startsWith(at(folder)) || at(folder).startsWith(at(o.folder)));
  if (clash) throw new Error(at(folder) === at(clash.folder) ? t`“${clash.name}” uses that folder already.` : t`Stores can't be inside each other, and “${clash.name}” is in ${clash.folder}.`);
  return folder;
}

export function newStore(all: StoreConfig[], name: string, folder = folderFor(name), more: Partial<StoreConfig> = {}): StoreConfig {
  const clean = checkName(name, all);
  // Made from the name, so that two devices where "Depot" was added have the same store.
  const base = fold(clean).replace(/ /g, "-").slice(0, 50) || "store";
  let id = more.id ?? base;
  for (let n = 2; all.some((l) => l.id === id) || !isId(id); n++) id = `${isId(base) ? base : "store"}-${n}`;
  return { sync: true, names: namesNow(), template: t("Item"), ...more, id, name: clean, folder: checkFolder(folder, all) };
}

export function checkName(name: string, others: StoreConfig[]): string {
  const clean = cleanName(name);
  if (!clean) throw new Error(t("Give it a name first."));
  if (others.some((o) => fold(o.name) === fold(clean))) throw new Error(t`There is a store called “${clean}” already.`);
  return clean;
}

