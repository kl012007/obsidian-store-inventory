import { ItemView, MarkdownRenderChild, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type { Store } from "./store";
import type StorePlugin from "./main";
import { cents, inPeriod, keptOf, METHOD, METHODS, numberOf, Order, OrderState, Period, PERIODS, Report, reportOf, shownIn, stateOf, sumsOf } from "./order";
import { SalesCharts } from "./charts";
import { ReturnModal } from "./return-modal";
import { orderHas, ordersFile } from "./order-file";
import { day, money, showCount } from "./money";
import { safeName } from "./sync-core";
import { today } from "./item";
import { percent, sumRows } from "./vat";
import { locale, small, t } from "./words";

export const ORDERS = "stinv-orders";
const MOST = 200;

const when = (o: Order): string => `${day(o.date.slice(0, 10), locale())}, ${o.date.slice(11)}`;
const paidWith = (o: Order): string => METHODS.filter((m) => keptOf(o, m)).map((m) => `${t(METHOD[m])} ${money(keptOf(o, m), o.currency, locale())}`).join(" + ");
const tagOf = (o: Order, state: OrderState): string => ({ paid: o.lines.some((l) => l.returned) ? t("Partly returned") : "", unpaid: t("Not fully paid"), returned: t("Returned"), cancelled: t("Cancelled") })[state];

/** The block in the note of an order: what was sold, for how much and how it was paid. */
export class OrderCard extends MarkdownRenderChild {
  private drawn = "";
  constructor(el: HTMLElement, private file: TFile, private plugin: StorePlugin) {
    super(el);
  }

  onload(): void {
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (f) => f === this.file && this.draw()));
    this.registerEvent(this.plugin.sync.on("language", () => this.draw()));
    this.draw();
  }

  private draw(): void {
    const store = this.plugin.storeOf(this.file);
    const order = store.orders().find((o) => o.file === this.file)?.order;
    const now = JSON.stringify(order ?? null);
    if (now === this.drawn) return;
    this.drawn = now;
    const el = this.containerEl;
    el.empty();
    if (!order) return void el.createDiv({ cls: "stinv-card-facts", text: t("This order can't be read. Its property “data” was changed.") });
    const amount = (n: number) => money(n, order.currency, locale());
    const s = sumsOf(order);
    const state = stateOf(order);
    const card = el.createDiv(`stinv-card stinv-receipt is-${state}`);
    const head = card.createDiv("stinv-receipt-head");
    const name = head.createDiv();
    name.createDiv({ cls: "stinv-card-title", text: t`Order ${numberOf(order)}` });
    name.createDiv({ cls: "stinv-card-facts", text: [when(order), order.customer, order.seller ? t`sold on ${order.seller}` : ""].filter(Boolean).join(" · ") });
    const tag = tagOf(order, state);
    if (tag) head.createSpan({ cls: "stinv-tag is-double", text: tag });
    if (!order.cancelled && order.lines.length) {
      const back = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Take something back") } });
      setIcon(back, "undo-2");
      back.addEventListener("click", () => new ReturnModal(this.plugin.app, store, this.file, order).open());
    }
    const edit = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Change this order") } });
    setIcon(edit, "pencil");
    edit.addEventListener("click", () => this.plugin.openOrder(this.file));
    const lines = card.createDiv("stinv-receipt-lines");
    for (const l of order.lines) {
      const row = lines.createDiv();
      const title = row.createDiv();
      const item = store.notes().get(l.item) ?? store.byCode(l.item);
      if (item) title.createEl("a", { text: l.title, href: item.path }).addEventListener("click", (e) => {
        e.preventDefault();
        void this.plugin.openItem(item);
      });
      else title.createSpan({ text: l.title });
      const facts = [l.returned ? t`${showCount(l.returned, l.unit, locale())} returned` : "", l.quantity && l.quantity !== 1 ? `${showCount(l.quantity, l.unit, locale())} × ${amount(l.price)}` : "", s.rates.length > 1 && l.vat !== undefined ? `${t("VAT")} ${percent(l.vat)}` : ""].filter(Boolean);
      if (facts.length) title.createDiv({ cls: "stinv-card-facts", text: facts.join(" · ") });
      if (s.rates.length && l.vat === undefined) title.createDiv({ cls: "stinv-card-facts is-wrong", text: t("No VAT rate") });
      row.createDiv({ text: amount(cents(l.price * l.quantity)) });
    }
    const sums = card.createDiv("stinv-order-sums");
    const row = (text: string, n: number, cls = "") => {
      const r = sums.createDiv(cls);
      r.createSpan({ text });
      r.createSpan({ text: amount(n) });
    };
    for (const { text, amount: n, kind } of sumRows(s, order.included)) row(text, n, kind ? `is-${kind}` : "");
    for (const m of METHODS) if (order.payments[m]) row(t(METHOD[m]), order.payments[m] as number);
    if (order.change) row(t("Given back"), order.change);
    for (const r of order.refunds ?? []) if (r.amount) row(t`Refunded on ${day(r.date.slice(0, 10), locale())} (${small(t(METHOD[r.method]))})`, -r.amount);
    if (s.due) row(t("Still to pay"), s.due, "is-wrong");
  }
}

/** Every order of a store, with what they add up to. Those taken on other devices appear by themselves. */
export class OrdersView extends ItemView {
  private period: Period = "today";
  private query = "";
  private queued = 0;
  private stats!: HTMLElement;
  private charts!: SalesCharts;
  private list!: HTMLElement;
  private top!: HTMLElement;
  private drawnTop = "";

  constructor(leaf: WorkspaceLeaf, private plugin: StorePlugin) {
    super(leaf);
  }
  getViewType(): string {
    return ORDERS;
  }
  getDisplayText(): string {
    return t("Orders");
  }
  getIcon(): string {
    return "receipt";
  }

  private get store(): Store {
    return this.plugin.store;
  }

  async onOpen(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    el.addClass("stinv-hub", "stinv-orders");
    this.top = el.createDiv();
    this.stats = el.createDiv("stinv-orders-stats");
    this.charts = new SalesCharts(el.createDiv(), (id) => {
      const item = this.store.notes().get(id) ?? this.store.byCode(id);
      return item ? () => void this.plugin.openItem(item, "tab") : null;
    });
    this.list = el.createDiv("stinv-orders-list");
    this.registerEvent(this.app.metadataCache.on("changed", () => this.later()));
    this.registerEvent(this.app.metadataCache.on("deleted", () => this.later()));
    this.registerEvent(this.plugin.sync.on("change", () => this.later()));
    // "Today" ends at midnight.
    this.registerInterval(window.setInterval(() => this.draw(), 60_000));
    this.draw();
  }
  async onClose(): Promise<void> {
    window.clearTimeout(this.queued);
    this.charts.stop();
  }

  private later(): void {
    window.clearTimeout(this.queued);
    this.queued = window.setTimeout(() => this.contentEl.isConnected && this.draw(), 150);
  }

  private chosen(store: Store): { file: TFile; order: Order }[] {
    return store.orders().filter(({ order }) => inPeriod(order.date, this.period) && orderHas(order, this.query));
  }

  private draw(): void {
    const { store, plugin } = this;
    const others = plugin.sync.ready.some((p) => p.id !== plugin.sync.me);
    // The search field keeps what is typed in it, unless something around it changed.
    const now = JSON.stringify([store.id, this.period, others, plugin.stores.map((l) => [l.id, l.name])]);
    if (now !== this.drawnTop) this.drawTop(store, others);
    this.drawnTop = now;
    this.stats.empty();
    this.list.empty();
    const orders = this.chosen(store);
    this.drawStats(orders.map((o) => o.order), store);
    this.charts.update(orders.map((o) => o.order), this.period);
    let last = "";
    for (const { file, order } of orders.slice(0, MOST)) {
      const date = order.date.slice(0, 10);
      if (date !== last) this.list.createDiv({ cls: "stinv-orders-day", text: date === today() ? t("Today") : day(date, locale()) });
      last = date;
      this.row(file, order);
    }
    if (orders.length > MOST) this.list.createEl("p", { cls: "stinv-empty", text: t`And ${orders.length - MOST} older ones.` });
    if (!orders.length) this.list.createEl("p", { cls: "stinv-empty", text: store.orders().length ? t("No orders like that.") : t("No orders yet. Take the first one here, or on a phone that has this store.") });
  }

  private drawTop(store: Store, others: boolean): void {
    const { top, plugin } = this;
    top.empty();
    const head = top.createDiv("stinv-hub-head");
    const pills = head.createDiv("stinv-pills");
    if (plugin.stores.length > 1) {
      const pick = head.createEl("select", { cls: "dropdown", attr: { "aria-label": t("Store") } });
      for (const l of plugin.stores) pick.createEl("option", { value: l.id, text: l.name });
      pick.value = store.id;
      pick.addEventListener("change", () => plugin.choose(pick.value));
      head.prepend(pick);
    }
    for (const [id, text] of Object.entries(PERIODS)) {
      const b = pills.createEl("button", { cls: "stinv-pill", text: t(text), attr: { "aria-pressed": String(id === this.period) } });
      b.addEventListener("click", () => {
        this.period = id as Period;
        this.draw();
      });
    }
    const buttons = head.createDiv("stinv-hub-buttons");
    const button = (text: string, run: () => void, cls = "") => buttons.createEl("button", { text, cls }).addEventListener("click", run);
    button(t("New order"), () => plugin.openOrder(undefined, this.store), "mod-cta");
    if (others) button(t("Take orders on other devices"), () => plugin.sync.askForOrders(this.store));
    button(t("Export"), () => void this.export());
    const find = top.createEl("input", { type: "search", placeholder: t("Item, customer, device or number…"), value: this.query, attr: { "aria-label": t("Find an order") } });
    find.addClass("stinv-orders-find");
    find.addEventListener("input", () => {
      this.query = find.value;
      this.later();
    });
  }

  private drawStats(orders: Order[], store: Store): void {
    const reports = reportOf(orders);
    const language = locale();
    const sum = (k: Exclude<keyof Report, "currency" | "rates">) => reports.filter((r) => r[k] || reports.length === 1).map((r) => money(r[k], r.currency || undefined, language)).join(" + ") || money(0, store.currency, language);
    const count = (k: "orders" | "count") => String(reports.reduce((n, r) => n + r[k], 0));
    const some = (k: Exclude<keyof Report, "currency" | "rates">) => reports.some((r) => r[k]);
    const stat = (value: string, text: string, cls = "") => {
      const box = this.stats.createDiv(`stinv-stat ${cls}`);
      box.createDiv({ cls: "stinv-stat-n", text: value });
      box.createDiv({ cls: "stinv-stat-text", text });
    };
    stat(sum("total"), t("sold"), "is-main");
    stat(count("orders"), count("orders") === "1" ? t("order") : t("orders"));
    stat(count("count"), count("count") === "1" ? t("item") : t("items"));
    for (const m of METHODS) if (some(m) || m === "cash" || m === "card") stat(sum(m), small(t(METHOD[m])));
    if (some("refunded")) stat(sum("refunded"), t("refunded"));
    if (some("due")) stat(sum("due"), t("not paid yet"), "is-wrong");
    if (some("vat")) stat(sum("vat"), t("VAT"));
    const unknown = reports.reduce((n, r) => n + r.unknown, 0);
    if (orders.length > unknown && some("profit")) stat(sum("profit"), unknown ? t`profit, without ${unknown} order${unknown > 1 ? "s" : ""} with no buy price` : t("profit after VAT"));
    for (const { rates, currency } of reports) {
      if (!rates.some((r) => r.rate === undefined) && rates.length < 2) continue;
      const line = this.stats.createDiv("stinv-orders-rates");
      for (const r of rates) {
        const missing = r.rate === undefined;
        line.createSpan({ cls: missing ? "is-wrong" : "", text: missing ? `${t("Sold with no VAT rate")}: ${money(r.total, currency || undefined, language)}` : `${t("VAT")} ${percent(r.rate ?? 0)}: ${money(r.vat, currency || undefined, language)}` });
      }
    }
  }

  private row(file: TFile, order: Order): void {
    const s = sumsOf(order);
    const state = stateOf(order);
    const row = this.list.createEl("button", { cls: `stinv-orders-row is-${state}` });
    row.createDiv({ cls: "stinv-orders-time", text: order.date.slice(11) });
    const text = row.createDiv("stinv-search-text");
    text.createDiv({ cls: "stinv-search-title", text: shownIn(order).map((l) => (l.quantity !== 1 ? `${showCount(l.quantity, l.unit, locale())} × ${l.title}` : l.title)).join(", ") });
    text.createDiv({ cls: "stinv-search-meta", text: [paidWith(order), order.customer, order.seller, numberOf(order)].filter(Boolean).join(" · ") });
    const tag = tagOf(order, state);
    if (tag) text.createDiv("stinv-search-tags").createSpan({ cls: "stinv-tag is-double", text: state === "unpaid" ? t`${money(s.due, order.currency, locale())} not paid yet` : tag });
    row.createDiv({ cls: "stinv-orders-total", text: money(s.total, order.currency, locale()) });
    row.addEventListener("click", () => void this.plugin.openItem(file, "tab"));
  }

  private async export(): Promise<void> {
    const { store } = this;
    const orders = this.chosen(store).map((o) => o.order);
    if (!orders.length) return void new Notice(t("There are no orders to export."));
    const file = await store.saveExport(safeName(t`${store.name} orders ${today()}`), "xlsx", ordersFile(orders));
    new Notice(t`Saved ${orders.length} order${orders.length > 1 ? "s" : ""} in ${file.path}`);
  }
}
