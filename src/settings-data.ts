import { readPlans, SavedPlan } from "./export";
import { codeOfCurrency } from "./money";
import { firstStore, readStores, StoreConfig } from "./stores";
import { inLanguage, type Language, LANGUAGES, locale } from "./words";

export interface Settings {
  /** Empty means the one that Obsidian is in. */
  language: Language;
  /** The first one is always there. */
  stores: StoreConfig[];
  /** Whether an online source is asked for the name behind a barcode that isn't known yet. */
  lookUp: boolean;
  /** Hides the properties in reading view, where the card shows them. */
  tidyPages: boolean;
  /** Whether photos from the web are copied into the vault. */
  savePhotos: boolean;
  onlyBarcodes: boolean;
  keepScanning: boolean;
  /** Whether scanning something that is there adds one to its stock. Otherwise the user is asked. */
  countScans: boolean;
  /** Code of the currency that a new store starts with. */
  currency: string;
  autoSync: boolean;
  syncDeletions: boolean;
  /** Exports that can be run again. */
  exports: SavedPlan[];
}

const DEFAULTS: Omit<Settings, "stores"> = {
  language: "",
  lookUp: false,
  tidyPages: true,
  savePhotos: true,
  onlyBarcodes: true,
  keepScanning: false,
  countScans: true,
  currency: "",
  autoSync: true,
  syncDeletions: false,
  exports: [],
};

/** From the region that the device is set to. */
function homeCurrency(): string {
  const region = navigator.language?.split("-")[1] ?? "";
  const known: Record<string, string> = { TR: "TRY", US: "USD", GB: "GBP", JP: "JPY", CH: "CHF", CA: "CAD", AU: "AUD", AZ: "AZN", RU: "RUB" };
  return known[region] ?? (/^(DE|FR|IT|ES|NL|BE|AT|IE|PT|GR|FI|LU|SK|SI|EE|LV|LT|HR|CY|MT)$/.test(region) ? "EUR" : "USD");
}

export function readSettings(saved: unknown): Settings {
  const now = (saved ?? {}) as Partial<Settings>;
  const s = { ...DEFAULTS, ...now };
  if (!Object.keys(LANGUAGES).includes(s.language)) s.language = "";
  // A new store is called and kept in the language that is chosen.
  return inLanguage(s.language, () => {
    s.currency = codeOfCurrency(s.currency) ?? (/^tr\b/.test(locale()) ? "TRY" : homeCurrency());
    return { ...s, stores: readStores(now.stores, () => firstStore(s.currency)), exports: readPlans(s.exports) };
  });
}
