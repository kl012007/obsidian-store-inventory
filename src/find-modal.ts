import { Keymap, Modal, Notice, setIcon, Setting, TFile } from "obsidian";
import { fold, toCode, toGtin } from "./codes";
import type { Entry } from "./export";
import { Doc, Duplicate, duplicates, find, toDoc } from "./find";
import { barcodeOf, Level, levelOf, textIn } from "./item";
import { drawPhoto, inStock, levelText, lookOf, placeOf } from "./look";
import type StorePlugin from "./main";
import { showCount } from "./money";
import type { Store } from "./store";
import { storePicker } from "./store-modal";
import { locale, t } from "./words";

const MOST = 80;
/** Searches everything you have, while you type. */
export class FindModal extends Modal {
  private docs: Doc[] = [];
  private doubles: Duplicate[] = [];
  private level: Level = "ok";
  private only: boolean;
  private input!: HTMLInputElement;
  private pills!: HTMLElement;
  private list!: HTMLElement;
  private foot!: HTMLElement;
  private active = 0;
  private store!: Store;

  /** `only` starts with just the duplicates. */
  constructor(private plugin: StorePlugin, only = false) {
    super(plugin.app);
    this.only = only;
  }

  onOpen(): void {
    this.modalEl.addClass("stinv-find");
    const { store } = this.plugin;
    this.store = store;
    this.setTitle(t("Search your store"));
    storePicker(this.contentEl, this.plugin, () => {
      const query = this.input.value;
      this.contentEl.empty();
      this.onOpen();
      this.input.value = query;
      this.show();
    });
    const entries = store.entries();
    this.docs = entries.map(toDoc);
    this.doubles = duplicates(entries);

    this.input = this.contentEl.createEl("input", { type: "search", placeholder: t("Name, barcode, brand, shelf…"), cls: "stinv-find-input" });
    this.input.enterKeyHint = "search";
    this.pills = this.contentEl.createDiv("stinv-pills");
    this.list = this.contentEl.createDiv("stinv-search-list");
    this.foot = this.contentEl.createDiv("stinv-search-foot");
    this.input.addEventListener("input", () => this.show());
    this.input.addEventListener("keydown", (e) => {
      const rows = this.list.findAll(".stinv-search-hit");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.mark(rows, this.active + (e.key === "ArrowDown" ? 1 : -1));
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        if (Keymap.isModEvent(e)) rows[this.active]?.dispatchEvent(new MouseEvent("click", { ctrlKey: true, metaKey: true }));
        else rows[this.active]?.click();
      }
    });
    this.drawPills();
    this.show();
    this.input.focus();
    // What is written in the notes comes a moment later.
    void (async () => {
      for (const [n, doc] of this.docs.entries()) {
        const { text } = await store.textOf(doc.entry.path);
        doc.entry.text = text;
        doc.text = fold(text);
        if (n % 200 === 199) await new Promise((r) => window.setTimeout(r, 0));
        if (!this.contentEl.isConnected || this.store !== store) return;
      }
      if (this.input.value.trim()) this.show();
    })();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private drawPills(): void {
    this.pills.empty();
    const pill = (text: string, on: boolean, press: () => void) => {
      const b = this.pills.createEl("button", { cls: "stinv-pill", type: "button", text, attr: { "aria-pressed": String(on) } });
      b.addEventListener("click", () => {
        press();
        this.drawPills();
        this.show();
      });
    };
    pill(t("All"), this.level === "ok" && !this.only, () => ([this.level, this.only] = ["ok", false]));
    for (const l of ["low", "out"] as const) {
      const n = this.docs.filter((d) => this.levelOf(d.entry) === l).length;
      if (n) pill(`${levelText(l)} ${n}`, this.level === l, () => (this.level = this.level === l ? "ok" : l));
    }
    pill(t`Duplicates ${this.doubles.length}`, this.only, () => (this.only = !this.only));
  }

  private levelOf(entry: Entry): Level {
    return levelOf(this.store.goodsOf(entry.props));
  }

  private show(): void {
    const query = this.input.value.trim();
    const { list, foot } = this;
    list.empty();
    foot.empty();
    const found = find(this.level === "ok" ? this.docs : this.docs.filter((d) => this.levelOf(d.entry) === this.level), query);
    if (this.only) {
      const fits = new Set(found.map((m) => m.doc.entry));
      const groups = this.doubles.filter((g) => g.entries.some((e) => fits.has(e)));
      for (const g of groups.slice(0, MOST)) {
        const head = list.createDiv("stinv-find-why");
        setIcon(head.createSpan(), "copy");
        head.createSpan({ text: g.why });
        for (const e of g.entries) this.row(e);
      }
      if (!groups.length) list.createEl("p", { cls: "stinv-empty", text: this.doubles.length ? t("No duplicates like that.") : t("Everything is there only once.") });
    } else {
      for (const { doc, snippet } of found.slice(0, MOST)) this.row(doc.entry, snippet);
      if (found.length > MOST) list.createEl("p", { cls: "stinv-empty", text: t`And ${found.length - MOST} more. Type more to find the right one.` });
      if (!found.length) list.createEl("p", { cls: "stinv-empty", text: query ? t("Nothing like that in your store.") : t("Nothing in your store yet.") });
    }
    this.mark(list.findAll(".stinv-search-hit"), 0);
    if (query && !this.only) {
      const code = toGtin(query);
      if (code && found.length) return;
      foot.createEl("button", { text: code ? t("Add an item with this barcode") : t`Add “${query.length > 24 ? `${query.slice(0, 24)}…` : query}” as an item` }).addEventListener("click", () => {
        this.close();
        this.plugin.openForm(code ? { barcode: code } : { title: query });
      });
    }
  }

  private mark(rows: HTMLElement[], n: number): void {
    this.active = Math.max(0, Math.min(rows.length - 1, n));
    rows.forEach((r, i) => r.toggleClass("is-active", i === this.active));
    if (n) rows[this.active]?.scrollIntoView({ block: "nearest" });
  }

  private row(entry: Entry, snippet?: string): void {
    const file = this.app.vault.getFileByPath(entry.path);
    if (!file) return;
    const look = lookOf(this.store, file);
    const row = this.list.createEl("button", { cls: "stinv-search-hit" });
    drawPhoto(row, look.title, look.photo);
    const text = row.createDiv("stinv-search-text");
    text.createDiv({ cls: "stinv-search-title", text: look.title });
    text.createDiv({ cls: "stinv-search-meta", text: [look.about, look.price].filter(Boolean).join(" · ") });
    if (snippet) text.createDiv({ cls: "stinv-search-meta stinv-find-snippet", text: snippet });
    const tags = text.createDiv("stinv-search-tags");
    if (this.doubles.some((d) => d.entries.includes(entry))) tags.createSpan({ cls: "stinv-tag is-double", text: t("Duplicate") });
    tags.createSpan({ cls: `stinv-tag is-${look.level}`, text: look.level === "out" ? levelText("out") : [levelText(look.level), inStock(look)].filter(Boolean).join(": ") });
    for (const tag of [placeOf(entry.props), barcodeOf(entry.props), textIn(entry.props.sku)]) if (tag) tags.createSpan({ cls: "stinv-tag", text: tag });
    row.addEventListener("click", (e) => {
      this.close();
      void this.plugin.openItem(file, Keymap.isModEvent(e));
    });
  }
}

/** Says that something is there already, and lets the user count one more. */
export class DuplicateModal extends Modal {
  constructor(private plugin: StorePlugin, private file: TFile) {
    super(plugin.app);
  }

  onOpen(): void {
    const store = this.plugin.storeOf(this.file);
    const look = lookOf(store, this.file);
    this.modalEl.addClass("stinv-find");
    this.setTitle(this.plugin.stores.length > 1 ? t`Already in ${store.name}` : t("In your store already"));
    const row = this.contentEl.createDiv("stinv-double");
    drawPhoto(row, look.title, look.photo);
    const text = row.createDiv("stinv-search-text");
    text.createDiv({ cls: "stinv-search-title", text: look.title });
    for (const line of [look.about, placeOf(store.props(this.file) ?? {}), [look.price, inStock(look)].filter(Boolean).join(" · ")]) if (line) text.createDiv({ cls: "stinv-search-meta", text: line });
    const foot = new Setting(this.contentEl);
    foot.settingEl.addClass("stinv-export-done");
    foot.addButton((b) =>
      b.setButtonText(t("Add 1 to stock")).onClick(async () => {
        this.close();
        new Notice(t`${look.title}: now ${showCount(await store.addMore(this.file), look.unit, locale())} in stock`);
        await this.plugin.openItem(this.file);
      })
    );
    foot.addButton((b) =>
      b.setButtonText(t("Open it")).setCta().onClick(() => {
        this.close();
        void this.plugin.openItem(this.file);
      })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
