import type { ItemData } from "./item";
import { httpsUrl, toGtin } from "./codes";
import { getJson, HttpError } from "./http";

/** What UPCitemdb answers. See www.upcitemdb.com/wp/docs/main/development/responses */
interface Answer {
  items?: { title?: string; brand?: string; category?: string; images?: string[] }[];
}

const clean = (s: unknown): string | undefined => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() || undefined : undefined);

export function parseAnswer(x: Answer | null, code: string): ItemData | null {
  const item = x?.items?.[0];
  const title = clean(item?.title);
  if (!item || !title) return null;
  const photos = (Array.isArray(item.images) ? item.images : []).flatMap((u) => httpsUrl(u) ?? []);
  return {
    title: title.slice(0, 200), barcode: code, brand: clean(item.brand),
    // As in "Food, Beverages & Tobacco > Beverages > Soda".
    category: clean(item.category?.split(">").pop()),
    ...(photos.length ? { photos } : {}),
  };
}

/** Asks UPCitemdb what product has a barcode. Null if it doesn't know. Its free plan answers about 100 times a day. */
export async function lookUp(code: string): Promise<ItemData | null> {
  const known = toGtin(code);
  if (!known) return null; // a code of the store's own
  try {
    return parseAnswer(await getJson<Answer>({ url: `https://api.upcitemdb.com/prod/trial/lookup?upc=${known}` }), known);
  } catch (e) {
    // How it says that there is no such code.
    if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return null;
    throw e;
  }
}
