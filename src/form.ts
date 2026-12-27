import { AbstractInputSuggest, App, Menu, Modal, Notice, Platform, setIcon, TFile } from "obsidian";
import { fold, httpsUrl, toCode } from "./codes";
import { shrink } from "./decode";
import { DuplicateModal } from "./find-modal";
import type { Goods, ItemData } from "./item";
import { drawPhoto } from "./look";
import { lookUp } from "./lookup";
import type StorePlugin from "./main";
import { parseCount, parseMoney, typedCount, typedPrice } from "./money";
import { parseRate } from "./order";
import type { GoodsChange, Picture, Store } from "./store";
import { storePicker } from "./store-modal";
import type { Peer } from "./sync";
import { rateFor, rateText } from "./vat";
import { locale, t } from "./words";

/** Offers what other items have, so that "Drinks" doesn't get a second spelling. */
class Suggest extends AbstractInputSuggest<string> {
  constructor(app: App, private input: HTMLInputElement, private values: () => string[]) {
    super(app, input);
  }
  getSuggestions(query: string): string[] {
    const want = fold(query);
    return this.values().filter((v) => fold(v).includes(want) && v !== query).slice(0, 8);
  }
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
  selectSuggestion(value: string): void {
    this.setValue(value);
    this.input.dispatchEvent(new Event("input"));
    this.close();
  }
}

type Typed = "stock" | "low" | "sell" | "buy" | "vat";

/** For adding an item, or changing what its note says. */
export class FormModal extends Modal {
  private item: ItemData;
  /** undefined keeps the photo as it is, null removes it. */
  private picture: Picture | null | undefined;
  private shown: string | null;
  private photoBox!: HTMLElement;
  private inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  private hint: HTMLElement | null = null;
  private rateHint: HTMLElement | null = null;
  private goods: Partial<Record<Typed, string>> = {};
  /** The barcode that was looked up last. */
  private asked = "";
  /** The other device that scans the barcode right now. */
  private scanning: { name: string; stop: () => void } | null = null;
  private saved = false;
  readonly file: TFile | null;

  /** `then` is what comes after it: the scanner, when there is a whole box to add. */
  constructor(private plugin: StorePlugin, from: TFile | ItemData, private then?: () => void) {
    super(plugin.app);
    this.file = from instanceof TFile ? from : null;
    this.item = from instanceof TFile ? plugin.storeOf(from).read(from) : { ...from };
    this.shown = from instanceof TFile ? plugin.storeOf(from).photoSrc(from) : (from.photos?.[0] ?? null);
  }

  private get store(): Store {
    return this.file ? this.plugin.storeOf(this.file) : this.plugin.store;
  }

  onOpen(): void {
    this.modalEl.addClass("stinv-form");
    this.setTitle(this.file ? t("Edit the item") : t("Add an item"));
    this.drawForm();
    if (!this.file && this.item.barcode && !this.item.title) void this.ask();
  }

  onClose(): void {
    this.stopScanning();
    this.release();
    this.contentEl.empty();
    this.then?.();
  }

  /** Frees the preview of a chosen photo. */
  private release(): void {
    if (this.shown?.startsWith("blob:")) URL.revokeObjectURL(this.shown);
  }

  private drawForm(): void {
    const { contentEl: el, item, file, store } = this;
    const language = locale();
    el.empty();
    el.lang = language;
    this.inputs.clear();
    if (!file) storePicker(el, this.plugin, () => this.drawForm(), t("Add to"));

    const top = el.createDiv("stinv-form-top");
    this.photoBox = top.createDiv("stinv-form-photo");
    const names = top.createDiv("stinv-form-fields");
    const field = (parent: HTMLElement, key: string, name: string, value: string, set: (v: string) => void, more: { cls?: string; mode?: string; hint?: string; long?: boolean; values?: () => string[] } = {}) => {
      const box = parent.createEl("label", { cls: `stinv-field ${more.cls ?? ""}` });
      box.createSpan({ cls: "stinv-field-name", text: name });
      const input = more.long ? box.createEl("textarea", { attr: { rows: "3" } }) : box.createEl("input", { type: "text" });
      input.value = value;
      input.placeholder = more.hint ?? "";
      if (more.mode) input.inputMode = more.mode;
      input.addEventListener("input", () => set(input.value.trim()));
      input.addEventListener("keydown", (e: Event) => {
        if (more.long || (e as KeyboardEvent).key !== "Enter" || (e as KeyboardEvent).isComposing) return;
        e.preventDefault();
        void this.save();
      });
      if (more.values && input instanceof HTMLInputElement) new Suggest(this.app, input, more.values);
      this.inputs.set(key, input);
      return box;
    };
    const text = (parent: HTMLElement, key: Exclude<keyof ItemData, "photos">, name: string, more: Parameters<typeof field>[5] = {}) =>
      field(parent, key, name, item[key] ?? "", (v) => (item[key] = v || undefined), more);
    const used = (key: string, ideas: string[] = []) => () => [...new Set([...store.valuesOf(key), ...ideas])];

    text(names, "title", t("Name"), { hint: t("Such as Olive oil 1 L") });
    const code = text(names, "barcode", t("Barcode"), { hint: t("Leave it empty if it has none") });
    this.drawScan(code);
    this.hint = code.createDiv("stinv-field-hint");
    if (this.scanning) this.hint.setText(t`Scan it on ${this.scanning.name}…`);
    if (this.plugin.settings.lookUp) this.inputs.get("barcode")?.addEventListener("change", () => void this.ask());
    this.drawPhotoBox();

    const now: Partial<Goods> = file ? store.goodsOf(store.props(file) ?? {}) : { stock: Math.max(1, item.barcode ? this.plugin.sync.waiting(item.barcode, store.id) : 0), low: store.low };
    const counted = (n: number | undefined) => (n === undefined ? "" : typedCount(n, language));
    const priced = (n: number | undefined) => (n === undefined ? "" : typedPrice(n, language));
    const own = parseRate(file ? store.props(file)?.vat : undefined);
    const start: Record<Typed, string> = { stock: counted(now.stock), low: counted(now.low), sell: priced(now.sell), buy: priced(now.buy), vat: counted(own) };
    const typed = (key: Typed, name: string, hint = "") => {
      this.goods[key] ??= start[key];
      return field(grid, `goods-${key}`, name, this.goods[key] ?? "", (v) => (this.goods[key] = v), { mode: "decimal", hint });
    };
    const money = (name: string) => (store.currency ? `${name} (${store.currency})` : name);

    let grid = el.createDiv("stinv-form-fields is-grid");
    typed("sell", money(t("Sell price")));
    typed("buy", money(t("Buy price")), t("For the profit"));
    this.rateHint = typed("vat", t("VAT %")).createDiv("stinv-field-hint");
    typed("stock", t("In stock"), "0");
    typed("low", t("Low stock at"), t("No warning"));
    text(grid, "unit", t("Unit"), { hint: t("pcs"), values: used("unit", [t("pcs"), "kg", "g", "l", "m", t("box"), t("pack")]) });
    grid = el.createDiv("stinv-form-fields is-grid");
    text(grid, "category", t("Category"), { values: used("category") });
    text(grid, "brand", t("Brand"), { values: used("brand") });
    text(grid, "supplier", t("Supplier"), { values: used("supplier") });
    text(grid, "location", t("Location"), { hint: t("Such as Shelf 3"), values: used("location") });
    text(grid, "sku", t("Stock code"), { hint: t("Your own code") });
    text(grid, "url", t("Link"), { mode: "url" });
    for (const key of ["goods-vat", "category"]) this.inputs.get(key)?.addEventListener("input", () => this.showRate());
    this.showRate();
    if (!file) text(el, "description", t("Description"), { long: true });

    const foot = el.createDiv("stinv-form-foot");
    const go = foot.createEl("button", { cls: "mod-cta", text: file ? t("Save") : t("Add the item") });
    go.addEventListener("click", () => void this.save(go));
    // Obsidian itself moves to the first button right after this.
    if (!Platform.isMobile && !item.title) window.setTimeout(() => this.inputs.get("title")?.focus());
  }

  /** The button next to the barcode. */
  private drawScan(field: HTMLElement): void {
    const row = field.createDiv("stinv-field-scan");
    const input = this.inputs.get("barcode");
    if (input) row.append(input);
    const button = row.createEl("button", { type: "button", attr: { "aria-label": t("Scan a barcode") } });
    setIcon(button.createSpan(), "scan-barcode");
    button.createSpan({ cls: "stinv-field-scan-text", text: t("Scan") });
    button.addEventListener("click", () => {
      const peers = this.plugin.sync.others();
      if (!peers.length) return this.scanHere();
      const menu = new Menu();
      menu.addItem((m) => m.setTitle(t("Scan here")).setIcon("scan-barcode").onClick(() => this.scanHere()));
      for (const peer of peers) menu.addItem((m) => m.setTitle(t`Scan with ${peer.name}`).setIcon("smartphone").onClick(() => this.scanOn(peer)));
      const { left, bottom } = button.getBoundingClientRect();
      menu.showAtPosition({ x: left, y: bottom });
    });
  }

  private scanHere(): void {
    this.stopScanning();
    this.plugin.openScanner(undefined, { title: t("Scan a barcode"), done: (code) => code && this.scanned(code) });
  }

  /** Opens the scanner of another device, which sends the number back to this form. */
  private scanOn(peer: Peer): void {
    const { name } = peer;
    if (!peer.reads) return void new Notice(t`Update Store Inventory on ${name} to scan with it.`);
    this.stopScanning();
    const stop = this.plugin.sync.readOn(peer, (code) => {
      this.scanning = null;
      if (code) this.scanned(code);
      else this.hint?.setText(t`Nothing was scanned on ${name}.`);
    });
    this.scanning = { name, stop };
    this.hint?.setText(t`Scan it on ${name}…`);
  }

  private stopScanning(): void {
    this.scanning?.stop();
    this.scanning = null;
    this.hint?.setText("");
  }

  /** As if it was typed, so that its name is looked up too. */
  private scanned(code: string): void {
    const input = this.inputs.get("barcode");
    if (!input) return;
    this.hint?.setText("");
    input.value = code;
    for (const type of ["input", "change"]) input.dispatchEvent(new Event(type));
  }

  /** Says which rate counts, also while the category is being typed. */
  private showRate(): void {
    const { store, item, rateHint } = this;
    const own = parseRate(this.goods.vat);
    const rate = rateFor(store.terms, item.category, own);
    const without = rateFor(store.terms, item.category).vat;
    const input = this.inputs.get("goods-vat");
    if (input) input.placeholder = without === undefined ? "–" : typedCount(without, locale());
    const open = rate.vat === undefined && store.usesVat;
    rateHint?.setText(rate.vat !== undefined || open ? rateText(rate, item.category) : "");
    rateHint?.toggleClass("is-wrong", open);
  }

  private drawPhotoBox(): void {
    const box = this.photoBox;
    box.empty();
    const pick = (camera: boolean) => {
      const input = createEl("input", { type: "file" });
      input.accept = "image/*";
      if (camera) input.setAttribute("capture", "environment");
      input.addEventListener("change", () => void this.take(input.files?.[0]));
      input.click();
    };
    if (this.shown) drawPhoto(box, this.item.title ?? "", this.shown);
    const buttons = box.createDiv("stinv-form-photo-buttons");
    const button = (text: string, run: () => void) => buttons.createEl("button", { text, type: "button" }).addEventListener("click", run);
    if (Platform.isMobile) button(t("Take a photo"), () => pick(true));
    button(this.shown ? t("Another photo") : t("Choose a photo"), () => pick(false));
    if (this.shown) button(t("Remove photo"), () => this.setPicture(null, null));
  }

  private setPicture(picture: Picture | null, shown: string | null): void {
    this.release();
    this.picture = picture;
    this.shown = shown;
    this.drawPhotoBox();
  }

  private async take(file?: File): Promise<void> {
    if (!file) return;
    try {
      const small = await shrink(file, 1000);
      this.setPicture(await small.arrayBuffer(), URL.createObjectURL(small));
    } catch {
      new Notice(t("That picture can't be read. Try a JPEG or PNG."));
    }
  }

  /** Fills in the name behind a barcode, if the user wants that. What was typed stays. */
  private async ask(): Promise<void> {
    const code = toCode(this.item.barcode);
    if (!this.plugin.settings.lookUp || !code || code === this.asked || this.file) return;
    this.asked = code;
    this.hint?.setText(t("Looking it up…"));
    let said = "";
    try {
      const found = await lookUp(code);
      if (this.item.barcode !== code && toCode(this.item.barcode) !== code) return;
      if (found) {
        for (const key of ["title", "brand", "category"] as const) {
          const input = this.inputs.get(key);
          if (this.item[key] || !found[key] || !input) continue;
          input.value = this.item[key] = found[key];
        }
        this.showRate();
        const url = httpsUrl(found.photos?.[0]);
        if (url && !this.shown) {
          this.item.photos = found.photos;
          this.shown = url;
          this.drawPhotoBox();
        }
        said = t("Found by UPCitemdb. Check it before you add it.");
      } else said = t("UPCitemdb doesn't know it. Type its name.");
    } catch (e) {
      said = t`Couldn't look it up: ${(e as Error).message}`;
    }
    this.hint?.setText(said);
  }

  /** What was changed about its stock and prices. Throws if something isn't a number. */
  private readGoods(): GoodsChange {
    const { store, file } = this;
    const now: Partial<Goods> = file ? store.goodsOf(store.props(file) ?? {}) : {};
    const own = parseRate(file ? store.props(file)?.vat : undefined);
    const out: GoodsChange = {};
    const read = (key: Typed, parse: (s: string) => number | null | undefined, wrong: (s: string) => string, before: unknown) => {
      const typed = this.goods[key]?.trim() ?? "";
      const n = typed ? parse(typed) : null;
      if (typed && (n === null || n === undefined)) throw new Error(wrong(typed));
      if ((n ?? undefined) !== (before ?? undefined)) out[key] = n ?? null;
    };
    read("sell", (s) => parseMoney(s)?.price, (s) => t`“${s}” isn't a price`, now.sell);
    read("buy", (s) => parseMoney(s)?.price, (s) => t`“${s}” isn't a price`, now.buy);
    read("vat", parseRate, () => t("VAT is a percentage from 0 to 100."), own);
    read("stock", (s) => parseCount(s, locale()), (s) => t`“${s}” isn't a number`, now.stock);
    read("low", (s) => parseCount(s, locale()), (s) => t`“${s}” isn't a number`, now.low);
    if (out.stock === null) out.stock = 0;
    // Left empty, it shouldn't get the store's own number after all.
    if (!file && !this.goods.low?.trim()) out.low = null;
    return out;
  }

  private async save(button?: HTMLButtonElement): Promise<void> {
    const { file, store, item } = this;
    if (this.saved) return;
    if (!item.title) {
      this.inputs.get("title")?.focus();
      return void new Notice(t("Give it a name first."));
    }
    const code = item.barcode ? toCode(item.barcode) : null;
    if (item.barcode && !code) return void new Notice(t("That isn't a complete barcode. Check the digits, or leave it empty."));
    if (item.url && !httpsUrl(item.url)) return void new Notice(t("The link has to start with https://"));
    this.saved = true;
    if (button) button.disabled = true;
    try {
      const goods = this.readGoods();
      const data = { ...item, barcode: code ?? undefined };
      if (file) {
        const same = code && store.byCode(code);
        if (same && same !== file) throw new Error(t`${store.title(same)} has that barcode already`);
        await store.edit(file, data, this.picture, goods);
        return this.close();
      }
      if (this.picture === null) delete data.photos;
      const { state, file: made } = await store.add(data, { image: this.picture ?? undefined, goods });
      if (state === "exists") {
        this.saved = false;
        if (made) new DuplicateModal(this.plugin, made).open();
        return;
      }
      const again = !!this.then;
      this.close();
      if (made) await this.plugin.added(made, code ?? undefined, again);
    } catch (e) {
      this.saved = false;
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
    } finally {
      if (button) button.disabled = false;
    }
  }
}
