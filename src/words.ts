import { getLanguage } from "obsidian";
import { TR } from "./tr";

export const LANGUAGES = { "": "Same as Obsidian", en: "English", tr: "Türkçe" } as const;
export type Language = keyof typeof LANGUAGES;

let chosen: Language = "";
export const speak = (language: unknown): void => {
  chosen = language === "en" || language === "tr" ? language : "";
};

/** Also for dates and amounts. */
export const locale = (): string => chosen || getLanguage();
const isTurkish = (): boolean => /^tr\b/.test(locale());

/**
 * What stands in the code is the English, and `tr.ts` has the Turkish by it. A value is {0}, {1} and so on there.
 * `t("Save")`, or t`Copy ${n}`.
 */
export function t(text: string | TemplateStringsArray, ...values: unknown[]): string {
  const english = typeof text === "string" ? text : text.reduce((all, part, i) => `${all}{${i - 1}}${part}`);
  // After "||" stands which of two meanings it is.
  const said = isTurkish() && Object.prototype.hasOwnProperty.call(TR, english) ? TR[english] : english.replace(/\|\|.*$/, "");
  return typeof text === "string" ? said : said.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)] ?? ""));
}

/** In the middle of a sentence. */
export const small = (word: string): string => word.toLocaleLowerCase(isTurkish() ? "tr" : "en");

export const capital = (word: string): string => word.slice(0, 1).toLocaleUpperCase(isTurkish() ? "tr" : "en") + word.slice(1);

/** To know what was made in another language than the one it is in now. */
export function inLanguage<T>(language: Language, run: () => T): T {
  const before = chosen;
  chosen = language;
  try {
    return run();
  } finally {
    chosen = before;
  }
}

/** The English of a word, whatever language it is in. */
export const inEnglish = (word: string): string => {
  const [, name, copy = ""] = word.match(/^(.*?)( \d+)?$/) ?? ["", word];
  const said = Object.keys(TR).find((k) => TR[k] === name);
  return said === undefined ? word : said.replace(/\|\|.*$/, "") + copy;
};
