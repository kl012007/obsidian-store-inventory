import { describe, expect, it } from "vitest";
import { codeIn, fold, fromUpcE, httpsUrl, toCode, toGtin } from "../src/codes";

describe("barcodes", () => {
  it.each([
    ["8690504000006", "8690504000006"],
    ["869 0504 000006", "8690504000006"],
    [8690504000006, "8690504000006"],
    ["036000291452", "0036000291452"], // American, with 12 digits
    [36000291452, "0036000291452"], // the same after a spreadsheet took the zero
    ["96385074", "96385074"], // a small package
    ["08690504000006", "8690504000006"], // a carton with just the one
    ["18690504000003", "18690504000003"],
  ])("reads %s", (raw, code) => expect(toGtin(raw)).toBe(code));
  it.each(["8690504000007", "869050400000", "", undefined, "TSHIRT-M", "1234"])("doesn't take %s for one", (raw) => expect(toGtin(raw)).toBeNull());

  it("takes a shop's own codes, but not a barcode with a mistake in it", () => {
    expect([toCode("TSHIRT-M"), toCode(" 10042 "), toCode(10042), toCode("8690504000006")]).toEqual(["TSHIRT-M", "10042", "10042", "8690504000006"]);
    expect([toCode("8690504000007"), toCode("ş"), toCode(""), toCode(null), toCode({}), toCode("x".repeat(60))]).toEqual([null, null, null, null, null, null]);
  });
  it("writes out the short American form", () => {
    expect(fromUpcE("04252614")).toBe("0042100005264");
    expect(fromUpcE("04252615")).toBeNull();
    expect(fromUpcE("96385074")).toBeNull();
  });
  it("finds the code in what a camera read", () => {
    expect(codeIn("https://id.gs1.org/01/08690504000006/10/ABC")).toBe("8690504000006");
    expect(codeIn("TSHIRT-M")).toBe("TSHIRT-M");
    for (const other of ["https://example.com/", "WIFI:S:shop;P:secret;;", "BEGIN:VCARD\nN:x", "tel:123456"]) expect(codeIn(other), other).toBeNull();
  });
});

describe("Turkish text", () => {
  it("is compared without minding i, ı, İ and accents", () => {
    expect(fold("IŞIK, ılık İĞDIR")).toBe("isik ilik igdir");
    expect(fold("ŞIRINGA")).toBe(fold("şırınga"));
    expect(fold("SÜT %3,5")).toBe("sut 3 5");
  });
});

it("only takes web addresses that are safe to load", () => {
  expect(httpsUrl("http://a.com/x.jpg")).toBe("https://a.com/x.jpg");
  expect(httpsUrl("//a.com/x.jpg")).toBe("https://a.com/x.jpg");
  for (const bad of ["javascript:alert(1)", "a.jpg", "https://a b", null]) expect(httpsUrl(bad)).toBeUndefined();
});
