import { EventRef, Modal, Notice, Platform, setIcon, Setting, TFile } from "obsidian";
import { toCode } from "./codes";
import { Doc, find, toDoc } from "./find";
import { idOf, ITEM, textIn } from "./item";
import { drawPhoto, inStock, levelText, lookOf } from "./look";
import type { Store } from "./store";
import type StorePlugin from "./main";
import { cents, clock, Line, Method, METHOD, METHODS, numberOf, Order, settle, stateOf, sumsOf } from "./order";
import { isMeasured, money, parseCount, parseMoney, showCount, tidy, typedCount, typedPrice } from "./money";
import { sumRows } from "./vat";
import { locale, small, t } from "./words";

interface DraftLine extends Omit<Line, "price"> {
  /** As it was typed. */
  text: string;
}
/** An order until it is saved. */
interface Draft {
  lines: DraftLine[];
  given: Partial<Record<Method, string>>;
  customer: string;
}
const blank = (): Draft => ({ lines: [], given: {}, customer: "" });
const MOST = 6;

/** Takes an order: what is sold, for how much, and how it is paid. Also changes one that was saved. */
export class OrderModal extends Modal {
  private draft: Draft;
  private before: Order | null = null;
  private file: TFile | null = null;
  /** What there is to sell. null when it has to be read again, for example as another device sent something. */
  private docs: Doc[] | null = null;
  private events: EventRef[] = [];
  private waiting = 0;
  private said!: HTMLElement;
  private input!: HTMLInputElement;
  private hits!: HTMLElement;
  private list!: HTMLElement;
  private sums!: HTMLElement;
  private due!: HTMLElement;
  private pay = new Map<Method, HTMLInputElement>();
  private go!: HTMLButtonElement;
  private customer!: HTMLInputElement;

  /** `file` is an order to change, or something to sell. */
  constructor(private plugin: StorePlugin, private store: Store, file?: TFile) {
    super(plugin.app);
    const order = file && store.orders().find((o) => o.file === file)?.order;
    if (file && order) {
      this.file = file;
      this.before = order;
      const given = Object.entries(order.payments).map(([m, n]) => [m, this.typed(m === "cash" ? cents((n ?? 0) + (order.change ?? 0)) : (n ?? 0))]);
      if (!order.payments.cash && order.change) given.push(["cash", this.typed(order.change)]);
      this.draft = { lines: order.lines.map(({ price, ...l }) => ({ ...l, text: this.typed(price) })), given: Object.fromEntries(given) as Draft["given"], customer: order.customer ?? "" };
    } else {
      this.draft = this.restore();
      if (file) this.add(file);
    }
  }

  private typed = (n: number): string => typedPrice(n, locale());
  private get currency(): string | undefined {
    return this.before ? this.before.currency : this.store.currency;
  }
  private get included(): boolean {
    return this.before ? this.before.included : this.store.vatIncluded;
  }
  /** Whether something without a rate is missing one. */
  private taxed = false;
  private money = (n: number): string => money(n, this.currency, locale());

  // An order that wasn't finished is still there when the window opens again.
  private get key(): string {
    return `stinv-order/${this.store.id}`;
  }
  private restore(): Draft {
    const x = this.app.loadLocalStorage(this.key) as Partial<Draft> | null;
    return x && Array.isArray(x.lines) ? { ...blank(), ...x } : blank();
  }
  private keep(): void {
    if (this.before) return;
    const { lines, given, customer } = this.draft;
    this.app.saveLocalStorage(this.key, lines.length || customer || Object.values(given).some(Boolean) ? this.draft : null);
  }

  onOpen(): void {
    this.modalEl.addClass("stinv-order");
    const { metadataCache } = this.app;
    const again = () => {
      this.docs = null;
      window.clearTimeout(this.waiting);
      this.waiting = window.setTimeout(() => this.search(), 300);
    };
    this.events = [metadataCache.on("changed", again), metadataCache.on("deleted", again)];
    this.drawAll();
  }
  onClose(): void {
    this.events.forEach((e) => this.app.metadataCache.offref(e));
    window.clearTimeout(this.waiting);
    this.keep();
    this.contentEl.empty();
  }

  private drawAll(): void {
    const { contentEl: el, plugin, before } = this;
    el.empty();
    this.setTitle(before ? t`Order ${numberOf(before)}` : t("New order"));
    const others = plugin.stores;
    if (!before && others.length > 1) {
      new Setting(el).setName(t("Sell from")).setClass("stinv-store-pick").addDropdown((d) => {
        for (const l of others) d.addOption(l.id, l.name);
        d.setValue(this.store.id).onChange((id) => {
          this.keep();
          plugin.choose(id);
          this.store = plugin.storeById(id) ?? this.store;
          this.draft = this.restore();
          this.drawAll();
        });
      });
    }
    this.taxed = before ? !!before.taxed || before.lines.some((l) => l.vat !== undefined) : this.store.usesVat;
    this.said = el.createDiv("stinv-order-said");
    this.docs = null;

    const form = el.createDiv("stinv-order-find");
    this.input = form.createEl("input", { type: "search", placeholder: t("Name, barcode, stock code…"), attr: { "aria-label": t("Find something to sell") } });
    this.input.enterKeyHint = "search";
    const scan = form.createEl("button", { cls: "mod-cta", type: "button", attr: { "aria-label": t("Scan") } });
    setIcon(scan.createSpan(), "scan-barcode");
    scan.createSpan({ text: t("Scan") });
    scan.addEventListener("click", () => plugin.openScanner({ add: (code) => this.addCode(code) }));
    this.hits = el.createDiv("stinv-order-hits");
    this.input.addEventListener("input", () => this.search());
    this.input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const code = toCode(this.input.value);
      // A barcode scanner on a cable types the number and presses Enter.
      if (code && this.store.byCode(code)) {
        this.addCode(code);
        this.input.value = "";
        this.search();
      } else this.hits.querySelector("button")?.click();
    });

    this.list = el.createDiv("stinv-order-lines");
    this.sums = el.createDiv("stinv-order-sums");
    this.drawPayment(el.createDiv("stinv-order-pay"));
    const customer = new Setting(el).setName(t("Customer")).addText((field) => {
      this.customer = field.inputEl;
      field.setPlaceholder(t("Optional")).setValue(this.draft.customer).onChange((v) => {
        this.draft.customer = v;
        this.keep();
      });
    });
    customer.settingEl.addClass("stinv-order-customer");

    const foot = el.createDiv("stinv-order-foot");
    if (before) {
      const cancel = foot.createEl("button", { type: "button", text: before.cancelled ? t("Bring it back") : t("Cancel this order") });
      let sure = false;
      cancel.addEventListener("click", () => {
        if (!before.cancelled && !sure) {
          sure = true;
          cancel.setText(t("Cancel it, and put everything back in stock"));
          cancel.addClass("mod-warning");
          return;
        }
        void this.finish({ ...before, cancelled: !before.cancelled });
      });
    } else {
      const clear = foot.createEl("button", { type: "button", text: t("Start over") });
      clear.addEventListener("click", () => {
        this.draft = blank();
        this.keep();
        this.drawAll();
      });
    }
    this.go = foot.createEl("button", { cls: "mod-cta", type: "button" });
    this.go.addEventListener("click", () => void this.save());
    this.drawLines();
    if (!Platform.isMobile && !before) this.input.focus();
  }

  // What is sold

  private search(): void {
    const { hits, input } = this;
    hits.empty();
    const query = input.value.trim();
    if (!query) return;
    const found = find((this.docs ??= this.store.entries().map(toDoc)), query);
    for (const { doc } of found.slice(0, MOST)) {
      const file = this.app.vault.getFileByPath(doc.entry.path);
      if (!file) continue;
      const look = lookOf(this.store, file);
      const b = hits.createEl("button", { cls: "stinv-search-hit", type: "button" });
      drawPhoto(b, look.title, look.photo);
      const text = b.createDiv("stinv-search-text");
      text.createDiv({ cls: "stinv-search-title", text: look.title });
      text.createDiv({ cls: "stinv-search-meta", text: [look.about, look.price, look.level === "out" ? levelText("out") : inStock(look)].filter(Boolean).join(" · ") });
      b.addEventListener("click", () => {
        this.add(file);
        input.value = "";
        this.search();
        this.drawLines();
        if (!Platform.isMobile) input.focus();
      });
    }
    if (!found.length) hits.createEl("p", { cls: "stinv-empty", text: t`Nothing like that in ${this.store.name}.` });
    else if (found.length > MOST) hits.createEl("p", { cls: "stinv-empty", text: t`And ${found.length - MOST} more. Type more to find the right one.` });
  }

  private add(file: TFile): DraftLine | null {
    const props = this.store.props(file);
    const item = idOf(props);
    if (!props || !item || props.type !== ITEM) return null;
    let line = this.draft.lines.find((l) => l.item === item);
    if (line) line.quantity++;
    else {
      const { sell, buy, vat } = this.store.goodsOf(props);
      const unit = textIn(props.unit);
      line = { item, title: this.store.title(file), quantity: 1, ...(unit ? { unit } : {}), text: sell === undefined ? "" : this.typed(sell), ...(buy !== undefined ? { buy } : {}), ...(vat !== undefined ? { vat } : {}) };
      this.draft.lines.push(line);
    }
    this.keep();
    return line;
  }

  private addCode(code: string): { title: string; said: string; ok: boolean } {
    const file = this.store.byCode(code);
    const line = file && this.add(file);
    if (!line) return { title: code, said: t`Not in ${this.store.name}`, ok: false };
    this.drawLines();
    const left = this.left(line);
    return { title: line.title, said: [line.quantity !== 1 ? t`${showCount(line.quantity, line.unit, locale())} in this order` : t("In this order"), line.text ? this.show(line.text) : t("no price yet"), left < 0 ? t("more than there are") : ""].filter(Boolean).join(" · "), ok: true };
  }
  private show(typed: string): string {
    const price = parseMoney(typed)?.price;
    return price === undefined ? typed : this.money(price);
  }

  /** How many stay in stock after this. What an order that is changed had already doesn't count twice. */
  private left(line: DraftLine): number {
    const file = this.store.notes().get(line.item) ?? this.store.byCode(line.item);
    const props = file && this.store.props(file);
    if (!props) return Infinity;
    const had = this.before && !this.before.cancelled ? this.before.lines.filter((l) => l.item === line.item).reduce((n, l) => n + l.quantity, 0) : 0;
    return tidy(this.store.goodsOf(props).stock + had - line.quantity);
  }

  private drawLines(): void {
    const { list, draft } = this;
    list.empty();
    if (!draft.lines.length) list.createEl("p", { cls: "stinv-empty", text: t("Scan or find what you sell.") });
    for (const line of draft.lines) {
      const row = list.createDiv("stinv-order-line");
      const name = row.createDiv("stinv-order-name");
      name.createDiv({ cls: "stinv-search-title", text: line.title });
      if (line.returned) name.createDiv({ cls: "stinv-search-meta", text: t`${showCount(line.returned, line.unit, locale())} returned` });
      const left = name.createDiv("stinv-search-meta");
      if (this.taxed && this.rateOf(line) === undefined) name.createDiv({ cls: "stinv-search-meta is-wrong", text: t("No VAT rate") });
      const steps = row.createDiv("stinv-order-steps");
      const step = (icon: string, label: string, by: number) => {
        const b = steps.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.addEventListener("click", () => set(line.quantity + by));
        return b;
      };
      const less = step("minus", t`One ${line.title} less`, -1);
      const box = steps.createEl("input", { type: "text", attr: { "aria-label": t`How many of ${line.title}` } });
      box.inputMode = "decimal";
      box.addEventListener("change", () => {
        const n = parseCount(box.value, locale());
        // Half a bottle is a typing mistake, half a kilo isn't.
        if (n === null || n < 0 || (!Number.isInteger(n) && !isMeasured(line.unit))) {
          new Notice(t`“${box.value}” isn't a number that fits`);
          return fill();
        }
        set(n);
      });
      box.addEventListener("focus", () => box.select());
      box.toggleClass("is-measured", isMeasured(line.unit));
      if (line.unit) steps.createSpan({ cls: "stinv-order-unit", text: line.unit });
      step("plus", t`One more ${line.title}`, 1);
      const price = row.createEl("input", { type: "text", cls: "stinv-order-price", placeholder: t("Price"), value: line.text, attr: { "aria-label": t`Price of one ${line.title}` } });
      price.inputMode = "decimal";
      const sum = row.createDiv("stinv-order-sum");
      const fill = () => {
        box.value = typedCount(line.quantity, locale());
        less.setAttribute("aria-label", line.quantity > 1 ? t`One ${line.title} less` : t`Take ${line.title} out`);
        setIcon(less, line.quantity > 1 ? "minus" : "trash-2");
        const n = this.left(line);
        const count = (n: number) => showCount(n, line.unit, locale());
        left.setText(n === Infinity ? t("Not in the store any more") : n < 0 ? t`${count(tidy(line.quantity + n))} in stock, so ${count(-n)} too many` : t`${count(n)} left after this`);
        left.toggleClass("is-wrong", n < 0);
        const one = parseMoney(line.text)?.price;
        sum.setText(one === undefined ? "–" : this.money(cents(one * line.quantity)));
        this.count();
      };
      const set = (n: number) => {
        line.quantity = tidy(Math.min(1e6, n));
        const gone = line.quantity <= 0;
        if (gone) draft.lines.remove(line);
        this.keep();
        if (gone) this.drawLines();
        else fill();
      };
      price.addEventListener("input", () => {
        line.text = price.value;
        this.keep();
        fill();
      });
      fill();
    }
    this.count();
  }

  // The money

  private get lines(): Line[] {
    return this.draft.lines.map(({ text, vat: _, ...l }) => {
      const vat = this.rateOf({ ...l, text, vat: _ });
      return { ...l, price: parseMoney(text)?.price ?? 0, ...(vat !== undefined ? { vat } : {}) };
    });
  }
  /** Until it is sold, what the store says now counts. After that an order keeps the rate it had. */
  private rateOf(line: DraftLine): number | undefined {
    const file = this.before ? null : (this.store.notes().get(line.item) ?? this.store.byCode(line.item));
    const props = file && this.store.props(file);
    return props ? this.store.rateOf(props).vat : line.vat;
  }
  private given(): Partial<Record<Method, number>> {
    return Object.fromEntries(METHODS.flatMap((m) => (parseMoney(this.draft.given[m])?.price ? [[m, parseMoney(this.draft.given[m])?.price]] : [])));
  }

  private drawPayment(el: HTMLElement): void {
    const { draft } = this;
    this.pay.clear();
    el.createDiv({ cls: "stinv-order-head", text: t("Paid with") });
    const grid = el.createDiv("stinv-order-methods");
    for (const m of METHODS) {
      const cell = grid.createDiv("stinv-order-method");
      const all = cell.createEl("button", { text: t(METHOD[m]), type: "button", attr: { "aria-label": t`Pay the rest: ${t(METHOD[m])}` } });
      const input = cell.createEl("input", { type: "text", placeholder: "0", value: draft.given[m] ?? "", attr: { "aria-label": t`Paid: ${t(METHOD[m])}` } });
      input.inputMode = "decimal";
      this.pay.set(m, input);
      const set = (text: string) => {
        draft.given[m] = text;
        this.keep();
        this.count();
      };
      input.addEventListener("input", () => set(input.value));
      all.addEventListener("click", () => {
        const others = this.given();
        delete others[m];
        const rest = sumsOf({ lines: this.lines, included: this.included, payments: others, refunds: this.before?.refunds }).due;
        input.value = rest ? this.typed(rest) : "";
        set(input.value);
      });
    }
    el.createDiv({ cls: "stinv-hub-hint", text: t("Tap a name to put the rest there. For a split payment, type the first part and then tap the other one.") });
    this.due = el.createDiv("stinv-order-due");
  }

  /** Everything that follows from the lines and the payment. */
  private count(): void {
    const { sums, due, go, draft, before } = this;
    if (!go) return;
    const given = this.given();
    const s = sumsOf({ lines: this.lines, included: this.included, payments: given, refunds: this.before?.refunds, taxed: this.taxed });
    sums.empty();
    for (const { text, amount, kind } of sumRows(s, this.included)) {
      const r = sums.createDiv(kind ? `is-${kind}` : "");
      r.createSpan({ text });
      r.createSpan({ text: this.money(amount) });
    }

    let text = "";
    let wrong = false;
    try {
      const { change } = settle(cents(s.total + s.refunded), given);
      if (change) text = t`Give back ${this.money(change)}`;
      else if (s.due && s.paid) text = t`${this.money(s.due)} still to pay`;
    } catch (e) {
      [text, wrong] = [(e as Error).message, true];
    }
    due.setText(text);
    due.toggleClass("is-wrong", wrong);
    go.disabled = !draft.lines.length || wrong;
    go.setText(before ? t("Save") : !draft.lines.length || !s.due ? t("Sell") : s.paid ? t("Sell, rest unpaid") : t("Sell, not paid yet"));
  }

  private async save(): Promise<void> {
    const { draft, before, store } = this;
    const open = draft.lines.find((l) => !parseMoney(l.text));
    if (open) return void new Notice(open.text.trim() ? t`The price of ${open.title} isn't a number.` : t`Give ${open.title} a price first. It can be 0.`);
    for (const m of METHODS) if (draft.given[m]?.trim() && !parseMoney(draft.given[m])) return void new Notice(t`What was paid with ${small(t(METHOD[m]))} isn't a number.`);
    const { lines } = this;
    const now = new Date();
    const { total, refunded } = sumsOf({ lines, included: this.included, payments: {}, refunds: before?.refunds });
    let paid: Pick<Order, "payments" | "change">;
    try {
      paid = settle(cents(total + refunded), this.given());
    } catch (e) {
      return void new Notice((e as Error).message);
    }
    const start: Omit<Order, "lines" | "payments"> = before ?? { id: crypto.randomUUID(), at: now.getTime(), date: clock(now), currency: store.currency, included: store.vatIncluded, ...(this.taxed ? { taxed: true } : {}), seller: this.plugin.deviceName };
    const { change: _, customer: _c, ...rest } = start;
    await this.finish({ ...rest, lines, ...paid, ...(draft.customer.trim() ? { customer: draft.customer.trim() } : {}) } as Order);
  }

  private async finish(order: Order): Promise<void> {
    this.go.disabled = true;
    try {
      const file = await this.store.saveOrder(order, this.file ?? undefined);
      if (this.before) return this.close();
      this.draft = blank();
      this.keep();
      this.drawAll();
      // Ready for the next customer.
      const { said } = this;
      setIcon(said.createSpan(), "check");
      const { total } = sumsOf(order);
      said.createSpan({ text: [t`Sold for ${this.money(total)}`, order.change ? t`give back ${this.money(order.change)}` : "", stateOf(order) === "unpaid" ? t("not fully paid yet") : ""].filter(Boolean).join(" · ") });
      said.createEl("button", { text: t("Show"), type: "button" }).addEventListener("click", () => {
        this.close();
        void this.plugin.openItem(file);
      });
      this.contentEl.scrollTop = 0;
    } catch (e) {
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
      this.go.disabled = false;
    }
  }
}
