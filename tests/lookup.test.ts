import { afterEach, describe, expect, it, vi } from "vitest";
import { lookUp, parseAnswer } from "../src/lookup";

afterEach(() => vi.unstubAllGlobals());
const answers = (status: number, body: unknown) => {
  const mock = vi.fn(async (_url: string) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", mock);
  return mock;
};

describe("UPCitemdb", () => {
  const CODE = "0036000291452";
  it("gives a name, brand, category and photo", async () => {
    const mock = answers(200, { code: "OK", items: [{ title: " Facial  Tissues ", brand: "Kleenex", category: "Health & Beauty > Personal Care > Tissues", images: ["http://a.com/1.jpg", "nonsense"] }] });
    expect(await lookUp(CODE)).toEqual({ title: "Facial Tissues", barcode: CODE, brand: "Kleenex", category: "Tissues", photos: ["https://a.com/1.jpg"] });
    expect(mock.mock.calls[0][0]).toBe(`https://api.upcitemdb.com/prod/trial/lookup?upc=${CODE}`);
  });
  it("says so when it doesn't know a code, and when it can't answer", async () => {
    answers(200, { code: "OK", items: [] });
    expect(await lookUp(CODE)).toBeNull();
    answers(400, { code: "INVALID_UPC" });
    expect(await lookUp(CODE)).toBeNull();
    answers(429, "");
    await expect(lookUp(CODE)).rejects.toThrow(/later/);
  });
  it("never asks about a shop's own codes", async () => {
    const mock = answers(200, {});
    expect(await lookUp("TSHIRT-M")).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });
  it("copes with odd answers", () => {
    for (const x of [null, {}, { items: null }, { items: [null] }, { items: [{ title: 5 }] }, { items: [{ title: "x", images: "no" }] }]) expect(() => parseAnswer(x as never, CODE)).not.toThrow();
  });
});
