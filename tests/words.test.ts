import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { columnLabel, columnsOf, Entry, FORMATS, LEVELS, OPS } from "../src/export";
import { TARGETS } from "../src/import";
import { METHOD, PERIODS, STATES } from "../src/order";
import { readSettings } from "../src/settings-data";
import { itemsBase, ordersBase } from "../src/store";
import { starter, STARTERS } from "../src/template";
import { TR } from "../src/tr";
import { capital, inEnglish, LANGUAGES, locale, small, speak, t } from "../src/words";
import { interfaceIn } from "./obsidian";

afterEach(() => {
  speak("");
  interfaceIn.language = "en";
});

/** Everything that goes through t, as it stands in tr.ts. */
function said(code: string): string[] {
  const out = [...code.matchAll(/\bt\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  const read = (from: number): [string, number] => {
    let [text, n, i] = ["", 0, from];
    while (code[i] !== "`") {
      if (code.startsWith("${", i)) {
        text += `{${n++}}`;
        let depth = 1;
        for (i += 2; depth; i++) {
          if (code[i] === "`") i = read(i + 1)[1];
          else if (code[i] === '"') while (code[++i] !== '"') if (code[i] === "\\") i++;
          if (code[i] === "{") depth++;
          if (code[i] === "}") depth--;
        }
      } else text += code[i++];
    }
    return [text, i];
  };
  for (const m of code.matchAll(/(?<![\w$.])t`/g)) out.push(read(m.index + 2)[0]);
  return out;
}

describe("the choice of a language", () => {
  it("is Obsidian's own, unless another one is chosen", () => {
    expect(Object.values(LANGUAGES)).toEqual(["Same as Obsidian", "English", "Türkçe"]);
    expect(readSettings(null).language).toBe("");
    expect([t("Save"), locale()]).toEqual(["Save", "en"]);
    interfaceIn.language = "tr";
    expect([t("Save"), locale()]).toEqual(["Kaydet", "tr"]);
    speak("en");
    expect([t("Save"), locale()]).toEqual(["Save", "en"]);
    interfaceIn.language = "en";
    speak("tr");
    expect([t("Save"), locale()]).toEqual(["Kaydet", "tr"]);
    // Any other language gets English, but its own dates and numbers.
    speak("");
    interfaceIn.language = "de";
    expect([t("Save"), locale()]).toEqual(["Save", "de"]);
  });
  it("is kept, and checked", () => {
    expect(readSettings({ language: "tr" })).toMatchObject({ language: "tr", currency: "TRY", stores: [{ name: "Mağaza", names: "tr" }] });
    expect(readSettings({ language: "toString" }).language).toBe("");
    interfaceIn.language = "tr";
    expect(readSettings(null).stores[0]).toMatchObject({ name: "Mağaza", folder: "Mağaza", names: "tr" });
    expect(readSettings({ language: "en" }).stores[0]).toMatchObject({ name: "Store", names: "en" });
  });
});

describe("Turkish", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !/^(tr|words)\.ts$/.test(f));
  const code = files.map((f) => readFileSync(`src/${f}`, "utf8"));
  /** What only shows up through a name, such as t(METHOD[m]). */
  const lists = [
    ...Object.values(OPS), ...Object.values(FORMATS).flatMap((f) => [f.name, f.about]), ...Object.values(LEVELS), ...Object.values(TARGETS), ...Object.values(METHOD), ...Object.values(PERIODS), ...STATES, ...STARTERS,
    LANGUAGES[""], ...["shelf", "column", "row", "box", "room"].flatMap((l) => [l, l[0].toUpperCase() + l.slice(1)]),
    // Folders, views and columns.
    "Items", "Orders", "Photos", "Templates", "Exports", "By category", "Table", "Not paid", "Order", "Sold||items", "VAT", "Status", "Sold on", "Name", "In stock", "Bank transfer", "Date", "Customer", "Total", "Card",
    "Stock code", "Ever received", "Type", "Sold as", "Item ID", "Link", "Note name", "Text", "Low stock at", "VAT %",
  ];
  const all = new Set([...code.flatMap(said), ...lists]);

  it("has everything the plugin says, and nothing else", () => {
    expect(all.size).toBeGreaterThan(400);
    expect([...all].filter((s) => !(s in TR))).toEqual([]);
    expect(Object.keys(TR).filter((s) => !all.has(s))).toEqual([]);
  });
  it("is never left out where something is shown", () => {
    // Texts that go to the screen without t.
    const bare = code.flatMap((c, i) => [...c.matchAll(/\b(?:setName|setDesc|setButtonText|setTooltip|setPlaceholder|setTitle|setText|new Notice)\((["`])([^"`]*[A-Za-z]{3}[^"`]*)\1/g)].map((m) => `${files[i]}: ${m[2].replace(/\$\{[^}]*\}/g, "")}`)).filter((s) => /: .*[A-Za-z]{3}/.test(s));
    // Tables of names, which go through t later.
    const tables = /^(export|find|import)\.ts$/;
    const props = code.flatMap((c, i) => tables.test(files[i]) ? [] : [...c.matchAll(/\b(?:text|title|placeholder|"aria-label"): (["`])([^"`]*[A-Za-z]{3}[^"`]*)\1/g)].map((m) => `${files[i]}: ${m[2].replace(/\$\{[^}]*\}/g, "")}`)).filter((s) => /: .*[A-Za-z]{3}/.test(s));
    expect([...bare, ...props]).toEqual([]);
  });
  it("only asks for values that are there", () => {
    const holes = (s: string) => s.match(/\{\d+\}/g) ?? [];
    expect(Object.entries(TR).filter(([en, tr]) => !tr || holes(tr).some((h) => !holes(en).includes(h)))).toEqual([]);
  });
  it("says every property and view", () => {
    speak("tr");
    const e: Entry = { path: "", name: "", props: Object.fromEntries(["title", "barcode", "sku", "category", "brand", "supplier", "unit", "location", "stock", "minStock", "sellPrice", "buyPrice", "vat", "photo", "url", "added", "received", "soldAs", "itemId", "type"].map((k) => [k, 1])) };
    const labels = columnsOf([e]).map((c) => [columnLabel(c), inEnglish(columnLabel(c))]);
    expect(labels.filter(([tr, en]) => tr === en)).toEqual([]);
    for (const text of [itemsBase("X"), ordersBase("X")]) {
      const names = [...text.matchAll(/(?:displayName|name): "([^"]+)"/g)].map((m) => m[1]);
      expect(names.length).toBeGreaterThan(5);
      expect(names.filter((n) => inEnglish(n) === n)).toEqual([]);
    }
    expect(starter("Item")).toContain("## Notlar\n");
  });
  it("puts values in, also ones that look like a place for one", () => {
    speak("tr");
    expect(t`${"{1}"}: now ${5} in stock`).toBe("{1}: stokta 5");
    expect([t("constructor"), t("my own property")]).toEqual(["constructor", "my own property"]);
    expect([small("Işık"), capital("iptal"), capital("")]).toEqual(["ışık", "İptal", ""]);
    speak("en");
    expect([t("Sold||items"), small("Item"), capital("item")]).toEqual(["Sold", "item", "Item"]);
  });
});
