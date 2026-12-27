import { BasesView, FileView, Keymap, Menu, Platform, QueryController, setIcon, TFile } from "obsidian";
import { Level } from "./item";
import { drawPhoto, inStock, levelText, Look, lookOf } from "./look";
import type StorePlugin from "./main";
import { showCount } from "./money";
import { GRID, Store } from "./store";
import { locale, t } from "./words";

/** The items as tiles. It is a Bases view, so filters, sorting and grouping are Obsidian's own. */
export class GridView extends BasesView {
  type = GRID;
  private root: HTMLElement;
  private drawn = "";
  private timer = 0;
  private store: Store;
  /** Only those that run low, or that ran out. */
  private level: Level = "ok";

  constructor(controller: QueryController, parent: HTMLElement, private plugin: StorePlugin) {
    super(controller);
    this.store = plugin.store;
    this.root = parent.createDiv("stinv-grid");
    this.root.dataset.stinv = plugin.born;
    const again = () => this.data && this.root.isConnected && this.onDataUpdated();
    this.registerEvent(plugin.sync.on("change", () => this.names !== this.drawnNames && again()));
    this.registerEvent(plugin.sync.on("language", () => {
      this.drawn = "";
      again();
    }));
    // A photo can arrive from another device after its note did.
    this.registerEvent(this.app.vault.on("create", () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(again, 400);
    }));
  }

  onunload(): void {
    window.clearTimeout(this.timer);
    this.root.remove();
  }

  private drawnNames = "";
  private get names(): string {
    return JSON.stringify(this.plugin.stores.map((l) => [l.name, l.terms]));
  }

  /** The store that this belongs to, by the file it is in, or else by what it shows. */
  private own(): Store {
    let base: TFile | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof FileView && leaf.view.containerEl.contains(this.root)) base = leaf.view.file;
    });
    const first = this.data.groupedData.flatMap((g) => g.entries)[0]?.file;
    const { stores, store } = this.plugin;
    return stores.find((l) => base && l.contains(base)) ?? stores.find((l) => first && l.contains(first)) ?? store;
  }

  onDataUpdated(): void {
    this.store = this.own();
    this.drawnNames = this.names;
    const size = Number(this.config.get("size")) || 170;
    const groups = this.data.groupedData.map((g) => ({
      name: g.hasKey() ? String(g.key) : "",
      items: g.entries.map((e) => lookOf(this.plugin.storeOf(e.file), e.file)),
    }));
    const now = JSON.stringify([this.names, this.store.id, this.store.folder, this.level, size, groups.map((g) => [g.name, g.items.map((b) => ({ ...b, file: b.file.path }))])]);
    if (now === this.drawn) return; // Typing in a note updates the data without changing what is shown.
    this.drawn = now;

    const top = this.root.scrollTop;
    this.root.empty();
    this.root.setCssProps({ "--stinv-size": `${size}px` });
    this.root.lang = locale();
    const all = groups.flatMap((g) => g.items);
    if (this.level !== "ok" && !all.some((i) => i.level === this.level)) this.level = "ok";
    this.header(all);
    if (!all.length) this.empty();
    else this.levels(all);
    const several = groups.length > 1 || !!groups[0]?.name;
    for (const { name, items } of groups) {
      const shown = this.level === "ok" ? items : items.filter((i) => i.level === this.level);
      if (!shown.length) continue;
      if (several) {
        const h = this.root.createDiv("stinv-grid-group");
        h.createSpan({ text: !name || name === "null" ? t("Everything else") : name });
        h.createSpan({ cls: "stinv-count", text: String(shown.length) });
      }
      const row = this.root.createDiv("stinv-tiles");
      for (const i of shown) this.tile(row, i);
    }
    this.root.scrollTop = top;
  }

  private header(all: Look[]): void {
    const head = this.root.createDiv("stinv-head");
    const total = head.createDiv("stinv-total");
    const { stores } = this.plugin;
    if (stores.length > 1) {
      const name = total.createEl("button", { cls: "clickable-icon stinv-switch", attr: { "aria-label": t("Open another store") } });
      name.createSpan({ text: this.store.name });
      setIcon(name.createSpan(), "chevrons-up-down");
      name.addEventListener("click", (e) => {
        const menu = new Menu();
        for (const l of stores) menu.addItem((m) => m.setTitle(l.name).setChecked(l === this.store).onClick(() => void this.plugin.openStore(l)));
        menu.addSeparator();
        menu.addItem((m) => m.setTitle(t("New store")).setIcon("plus").onClick(() => this.plugin.newStore()));
        menu.showAtMouseEvent(e);
      });
    } else total.createSpan({ cls: "stinv-name", text: this.store.name });
    if (all.length) total.createSpan({ text: t`${all.length} item${all.length === 1 ? "" : "s"}` });

    const button = (icon: string, label: string, run: (e: MouseEvent) => void, cls = "", text = "") => {
      const b = head.createEl("button", { cls: text ? cls : `clickable-icon ${cls}`, attr: { "aria-label": label } });
      setIcon(b.createSpan(), icon);
      if (text) b.createSpan({ cls: "stinv-head-text", text });
      b.addEventListener("click", (e) => {
        this.plugin.choose(this.store.id);
        run(e);
      });
    };
    button("ellipsis", t("More"), (e) => {
      const menu = new Menu();
      const item = (title: string, icon: string, run: () => void) => menu.addItem((m) => m.setTitle(title).setIcon(icon).onClick(run));
      item(t("Import a list"), "download", () => this.plugin.openImport());
      item(t("Export the items"), "upload", () => this.plugin.openExport(all.map((i) => i.file)));
      item(t("Show duplicates"), "copy", () => this.plugin.openFind(true));
      item(t("Scan hub"), "radio-tower", () => void this.plugin.openHub());
      item(t("Store settings"), "settings", () => this.plugin.changeStore(this.store));
      menu.showAtMouseEvent(e);
    });
    button("search", t("Search your store"), () => this.plugin.openFind());
    button("receipt", t("Orders"), () => void this.plugin.openOrders());
    button("plus", t("Add an item"), () => this.plugin.openForm({}));
    const wide = !Platform.isPhone;
    button("shopping-cart", t("New order"), () => this.plugin.openOrder(), "stinv-order-new", wide ? t("New order") : "");
    button("scan-barcode", t("Scan a barcode"), () => this.plugin.openScanner(), "mod-cta stinv-main", wide ? t("Scan") : "");
  }

  /** Shows what has to be ordered with one tap. */
  private levels(all: Look[]): void {
    const box = this.root.createDiv("stinv-pills stinv-levels");
    const pill = (level: Level, text: string, n: number) => {
      if (level !== "ok" && !n) return;
      const b = box.createEl("button", { cls: `stinv-pill is-${level}`, type: "button", attr: { "aria-pressed": String(this.level === level) } });
      b.createSpan({ text });
      b.createSpan({ cls: "stinv-pill-n", text: String(n) });
      b.addEventListener("click", () => {
        this.level = level;
        this.onDataUpdated();
      });
    };
    const count = (level: Level) => all.filter((i) => i.level === level).length;
    pill("ok", t("All"), all.length);
    pill("low", t("Low stock"), count("low"));
    pill("out", t("Out of stock"), count("out"));
    if (box.childElementCount < 2) box.remove();
  }

  private empty(): void {
    const here = (run: () => void) => () => {
      this.plugin.choose(this.store.id);
      run();
    };
    const box = this.root.createDiv("stinv-welcome");
    const [stray] = this.plugin.strays();
    if (stray && !this.store.entries().length) {
      const { folder, count } = stray;
      box.createDiv({ cls: "stinv-welcome-title", text: t`${count} item${count === 1 ? " is" : "s are"} in another folder` });
      box.createEl("p", { text: t`They are safe in “${folder}”, but this store looks in “${this.store.folder}”.` });
      const back = box.createEl("button", { cls: "mod-cta", text: t("Show them again") });
      back.addEventListener("click", () => {
        back.disabled = true;
        void this.plugin.useFolder(this.store, folder);
      });
      return;
    }
    if (this.store.entries().length) return void box.createEl("p", { text: t("Nothing fits.") });
    setIcon(box.createDiv("stinv-welcome-icon"), "package-open");
    box.createDiv({ cls: "stinv-welcome-title", text: t("Nothing in your store yet") });
    box.createEl("p", { text: t("Scan the barcode of what you sell. Something new asks for its name and price, and every scan after that counts one more.") });
    const buttons = box.createDiv("stinv-hub-buttons");
    const button = (text: string, run: () => void, cls = "") => buttons.createEl("button", { cls, text }).addEventListener("click", here(run));
    button(t("Scan a barcode"), () => this.plugin.openScanner(), "mod-cta");
    button(t("Add an item"), () => this.plugin.openForm({}));
    button(t("Import a list"), () => this.plugin.openImport());
  }

  private tile(row: HTMLElement, i: Look): void {
    const el = row.createEl("a", { cls: `stinv-tile is-${i.level}`, href: i.file.path, attr: { "aria-label": [i.title, i.about, levelText(i.level)].filter(Boolean).join("\n") } });
    const photo = drawPhoto(el, i.title, i.photo);
    if (i.level !== "ok") photo.createSpan({ cls: "stinv-flag", text: levelText(i.level) });
    const text = el.createDiv("stinv-tile-text");
    text.createDiv({ cls: "stinv-tile-title", text: i.title });
    text.createDiv({ cls: "stinv-tile-about", text: i.about });
    const foot = text.createDiv("stinv-tile-foot");
    foot.createSpan({ cls: "stinv-tile-price", text: i.price ?? "–" });
    foot.createSpan({ cls: "stinv-tile-stock", text: i.unit ? showCount(i.stock, i.unit, locale()) : inStock(i) });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      void this.plugin.openItem(i.file, Keymap.isModEvent(e));
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const menu = new Menu();
      const store = this.plugin.storeOf(i.file);
      menu.addItem((m) => m.setTitle(t("Sell")).setIcon("shopping-cart").setSection("stinv").onClick(() => this.plugin.openOrder(i.file)));
      menu.addItem((m) => m.setTitle(t("Add 1 to stock")).setIcon("plus").setSection("stinv").onClick(() => void store.addMore(i.file)));
      menu.addItem((m) => m.setTitle(t("Edit the item")).setIcon("pencil").setSection("stinv").onClick(() => this.plugin.openForm(i.file)));
      this.app.workspace.trigger("file-menu", menu, i.file, GRID);
      menu.showAtMouseEvent(e);
    });
  }
}
