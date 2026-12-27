import { MarkdownRenderChild, Notice, setIcon, TFile } from "obsidian";
import { levelOf, textIn } from "./item";
import { drawPhoto, levelText, lookOf, placeOf } from "./look";
import type StorePlugin from "./main";
import { money, parseCount, parseMoney, showCount, typedCount, typedPrice } from "./money";
import { cents, parseRate, sumsOf } from "./order";
import type { GoodsChange } from "./store";
import type { Props } from "./sync-core";
import { locale, t } from "./words";

/** The block at the top of an item's note: its photo and details, and fields that change its stock and prices. */
export class ItemCard extends MarkdownRenderChild {
  private drawn = "";

  constructor(el: HTMLElement, private file: TFile, private plugin: StorePlugin) {
    super(el);
  }

  onload(): void {
    const { metadataCache, vault } = this.plugin.app;
    this.registerEvent(metadataCache.on("changed", (f) => f === this.file && this.draw()));
    this.registerEvent(this.plugin.sync.on("language", () => {
      this.drawn = "";
      this.draw();
    }));
    // A photo may have arrived. Links to it work a moment later.
    this.registerEvent(vault.on("create", () => void window.setTimeout(() => this.draw(), 400)));
    this.draw();
  }

  private draw(): void {
    const store = this.plugin.storeOf(this.file);
    const p = store.props(this.file) ?? {};
    const i = lookOf(store, this.file);
    const now = JSON.stringify([p, i.photo, i.stock, store.terms]);
    if (now === this.drawn) return;
    this.drawn = now;

    const el = this.containerEl;
    el.empty();
    const card = el.createDiv(`stinv-card is-${i.level}`);
    card.lang = locale();
    drawPhoto(card, i.title, i.photo);
    const main = card.createDiv("stinv-card-main");
    const edit = main.createEl("button", { cls: "clickable-icon stinv-card-edit", attr: { "aria-label": t("Edit the item") } });
    setIcon(edit, "pencil");
    edit.addEventListener("click", () => this.plugin.openForm(this.file));
    main.createDiv({ cls: "stinv-card-title", text: i.title });
    if (i.about) main.createDiv({ cls: "stinv-card-about", text: i.about });
    const facts = [textIn(p.barcode), p.sku ? t`Stock code ${textIn(p.sku) ?? ""}` : "", placeOf(p), textIn(p.supplier)];
    main.createDiv({ cls: "stinv-card-facts", text: facts.filter(Boolean).join(" · ") });
    this.goods(card.createDiv("stinv-goods-wide"), p);
  }

  /** How many there are and what one costs. */
  private goods(main: HTMLElement, p: Props): void {
    const store = this.plugin.storeOf(this.file);
    const g = store.goodsOf(p);
    const unit = textIn(p.unit);
    const language = locale();
    const box = main.createDiv("stinv-goods");
    const cell = (name: string, cls = "") => {
      const c = box.createDiv(`stinv-goods-cell ${cls}`);
      c.createDiv({ cls: "stinv-stat-text", text: name });
      return c.createDiv("stinv-goods-value");
    };
    const save = (change: GoodsChange) => void store.saveGoods(this.file, change).catch((e) => new Notice(t`Couldn't save it: ${(e as Error).message}`));
    const field = (parent: HTMLElement, name: string, value: string, placeholder: string, changed: (typed: string) => void) => {
      const input = parent.createEl("input", { type: "text", value, placeholder, attr: { "aria-label": name } });
      input.inputMode = "decimal";
      input.addEventListener("change", () => changed(input.value.trim()));
      input.addEventListener("keydown", (e) => e.key === "Enter" && input.blur());
      return input;
    };
    const again = () => {
      this.drawn = "";
      this.draw();
    };
    const number = (typed: string, then: (n: number | null) => void) => {
      const n = typed ? parseCount(typed, language) : null;
      if (typed && n === null) {
        new Notice(t`“${typed}” isn't a number`);
        return again();
      }
      then(n);
    };

    const stock = cell(unit ? t`In stock (${unit})` : t("In stock"), "is-stock");
    const step = (icon: string, label: string, by: number) => {
      const b = stock.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", () => save({ stock: g.stock + by }));
    };
    step("minus", t("One less in stock"), -1);
    field(stock, t("In stock"), typedCount(g.stock, language), "0", (typed) => number(typed, (n) => (n === null ? again() : save({ stock: n }))));
    step("plus", t("One more in stock"), 1);
    const level = levelOf(g);
    if (level !== "ok") stock.createSpan({ cls: `stinv-tag is-${level}`, text: levelText(level) });

    field(cell(t("Low stock at")), t("Low stock at"), g.low === undefined ? "" : typedCount(g.low, language), "–", (typed) => number(typed, (n) => save({ low: n })));

    const amount = (name: string, now: number | undefined, key: "sell" | "buy") => {
      const value = cell(name);
      field(value, name, now === undefined ? "" : typedPrice(now, language), "–", (typed) => {
        const read = parseMoney(typed);
        if (typed && !read) {
          new Notice(t`“${typed}” isn't a price`);
          return again();
        }
        save({ [key]: read ? read.price : null });
      });
      if (store.currency) value.createSpan({ cls: "stinv-card-facts", text: store.currency });
    };
    amount(t("Sell price"), g.sell, "sell");
    amount(t("Buy price"), g.buy, "buy");
    if (store.vat !== undefined || p.vat !== undefined) {
      field(cell(t("VAT %")), t("VAT in percent"), typedCount(g.vat ?? 0, language), "0", (typed) => {
        const rate = parseRate(typed);
        if (typed && rate === undefined) {
          new Notice(t("VAT is a percentage from 0 to 100."));
          return again();
        }
        // The store's own rate isn't written down, so that it can still change.
        save({ vat: rate === undefined || rate === store.vat ? null : rate });
      });
    }
    const sold = store.soldOf(p);
    const foot = main.createDiv("stinv-goods-foot");
    const sell = foot.createEl("button", { cls: "stinv-goods-sell mod-cta" });
    setIcon(sell.createSpan(), "shopping-cart");
    sell.createSpan({ text: t("Sell") });
    sell.addEventListener("click", () => this.plugin.openOrder(this.file));
    const profit = g.sell && g.buy !== undefined ? sumsOf({ lines: [{ item: "", title: "", quantity: 1, price: g.sell, buy: g.buy, vat: g.vat }], included: store.vatIncluded, payments: {} }).profit : undefined;
    foot.createDiv({ cls: "stinv-card-facts", text: [
      sold ? t`${showCount(sold, unit, language)} sold` : t("None sold yet"),
      profit !== undefined ? t`${money(cents(profit), store.currency, language)} profit on each` : "",
    ].filter(Boolean).join(" · ") });
  }
}
