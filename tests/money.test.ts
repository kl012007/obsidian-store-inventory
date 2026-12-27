import { describe, expect, it } from "vitest";
import { isMeasured, money, parseCount, parseMoney, showCount, typedCount } from "../src/money";

describe("prices", () => {
  it.each([
    ["12,50", 12.5], ["12.50", 12.5], ["1.250,50 TL", 1250.5, "TRY"], ["$1,250.99", 1250.99, "USD"], ["1.250", 1250], ["1,250", 1250], ["0.125", 0.13], ["1.250.000", 1250000], ["₺ 80", 80, "TRY"], ["15 EUR", 15, "EUR"], ["1 250,5 €", 1250.5, "EUR"], ["0", 0], ["12.", 12],
  ])("reads %s", (text, price, currency?: string) => expect(parseMoney(text)).toEqual({ price, ...(currency ? { currency } : {}) }));
  it("reads nothing else", () => {
    for (const x of ["free", "", null, undefined, "-5", -5, NaN, "12 apples", {}, true]) expect(parseMoney(x), String(x)).toBeNull();
    expect(money(12, "???", "en")).toBe("12 ???");
    expect(money(12.5, "EUR", "en")).toBe("€12.50");
    expect(money(1250.5, "TRY", "tr")).toBe("₺1.250,50");
  });
});

describe("how many there are", () => {
  it("is read as people write it in each language", () => {
    expect([parseCount("12", "tr"), parseCount("1,5", "tr"), parseCount("1.500", "tr"), parseCount("0,350", "tr"), parseCount("-3", "tr")]).toEqual([12, 1.5, 1500, 0.35, -3]);
    expect([parseCount("1.5", "en"), parseCount("1,500", "en"), parseCount("1.500", "en")]).toEqual([1.5, 1500, 1.5]);
    for (const x of ["", "a", "1.2.3", "1-2", null]) expect(parseCount(x, "tr"), String(x)).toBeNull();
  });
  it("is shown the same way", () => {
    expect([showCount(1500, undefined, "tr"), showCount(1.5, "kg", "tr"), showCount(1.5, "kg", "en"), typedCount(1500.25, "tr")]).toEqual(["1.500", "1,5 kg", "1.5 kg", "1500,25"]);
    for (const l of ["en", "tr"]) for (const n of [0, 1.234, 1500, 12345.6, -2]) expect(parseCount(typedCount(n, l), l)).toBe(n);
  });
  it("can be a part of one for what is weighed", () => expect([isMeasured("kg"), isMeasured("Kg "), isMeasured("adet"), isMeasured(undefined)]).toEqual([true, true, false, false]));
});
