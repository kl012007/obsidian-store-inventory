import { setIcon } from "obsidian";
import { day, money, moneyShort, showCount } from "./money";
import { METHOD, METHODS, Order, Period, reportOf } from "./order";
import { bestSellers, Sales, salesOver, Seller, Slot, Step, ticks } from "./sales";
import { percent } from "./vat";
import { locale, t } from "./words";

const SELLERS = 5;
const HEIGHT = 190;
const [TOP, BOTTOM] = [10, 24];

const titleOf = (step: Step): string => ({ hour: t("Sales by hour"), day: t("Sales by day"), month: t("Sales by month"), year: t("Sales by year") })[step];

/** The whole name of a column, such as "26 Dec 2026". */
function nameOf(key: string, step: Step): string {
  if (step === "hour") return `${key}:00–${key}:59`;
  if (step === "day") return day(key, locale());
  return step === "month" ? new Date(`${key}-01T12:00:00`).toLocaleDateString(locale(), { month: "long", year: "numeric" }) : key;
}

/** What stands under a column. */
function shortNameOf(key: string, step: Step, period: Period): string {
  if (step === "hour") return `${key}:00`;
  if (step === "year") return key;
  if (step === "month") return new Date(`${key}-01T12:00:00`).toLocaleDateString(locale(), { month: "short", ...(key.endsWith("-01") ? { year: "2-digit" } : {}) });
  if (period === "month") return String(Number(key.slice(8)));
  return new Date(`${key}T12:00:00`).toLocaleDateString(locale(), period === "week" ? { weekday: "short" } : { day: "numeric", month: "short" });
}

/** A column with round corners at its end. A loss hangs below the line. */
function column(x: number, width: number, from: number, to: number): string {
  const r = Math.min(4, Math.abs(from - to), width / 2) * (to < from ? 1 : -1);
  const side = Math.abs(r);
  return `M${x} ${from}V${to + r}Q${x} ${to} ${x + side} ${to}H${x + width - side}Q${x + width} ${to} ${x + width} ${to + r}V${from}Z`;
}

/** Pictures of what was sold: over time, which items, and how it was paid. In the colors of Kese, the money plugin. */
export class SalesCharts {
  private drawn = "";
  private last: { orders: Order[]; period: Period } | null = null;
  /** Shown as tables, by currency. */
  private tables = new Set<string>();
  private watch: ResizeObserver;

  /** `open` gives what opens an item, or null if it is gone. */
  constructor(private el: HTMLElement, private open: (item: string) => (() => void) | null) {
    el.addClass("stinv-charts");
    this.watch = new ResizeObserver(() => this.draw());
    this.watch.observe(el);
  }

  stop(): void {
    this.watch.disconnect();
  }

  update(orders: Order[], period: Period): void {
    this.last = { orders, period };
    this.draw();
  }

  private draw(): void {
    if (!this.last) return;
    const { el } = this;
    const { orders, period } = this.last;
    const reports = reportOf(orders).filter((r) => r.total > 0);
    el.toggle(reports.length > 0);
    // Each currency has its own, because their amounts can't share an axis.
    const all = reports.map((report) => {
      const own = orders.filter((o) => (o.currency ?? "") === report.currency);
      return { report, sales: salesOver(own, period), sellers: bestSellers(own).map((s) => ({ ...s, linked: !!this.open(s.item) })) };
    });
    // It is asked to draw every minute, and what is pointed at should stay.
    const now = JSON.stringify([el.clientWidth, locale(), period, [...this.tables], all]);
    if (now === this.drawn || (all.length && !el.clientWidth)) return;
    this.drawn = now;
    el.empty();
    for (const { report, sales, sellers } of all) {
      const suffix = all.length > 1 ? ` · ${report.currency || t("no currency")}` : "";
      this.drawSales(sales, period, report.currency, suffix);
      const parts = [...METHODS.map((m) => ({ cls: `is-${m}`, name: t(METHOD[m]), n: report[m] })), { cls: "is-due", name: t("Not paid"), n: report.due }].filter((p) => p.n > 0);
      // With only one there is nothing to compare. Side by side, unless one of them is alone.
      const [some, split] = [sellers.length > 1, parts.length > 1];
      if (some) this.drawSellers(sellers, report.currency, suffix, split ? "" : "is-wide");
      if (split) this.drawPayments(parts, report.currency, suffix, some ? "" : "is-wide");
    }
  }

  private card(title: string, cls = ""): { card: HTMLElement; head: HTMLElement } {
    const card = this.el.createEl("figure", { cls: `stinv-chart-card ${cls}` });
    const head = card.createEl("figcaption");
    head.createSpan({ cls: "stinv-chart-title", text: title });
    return { card, head };
  }

  private drawSales({ step, slots, now }: Sales, period: Period, currency: string, suffix: string): void {
    const { card, head } = this.card(titleOf(step) + suffix, "is-wide");
    const profit = slots.some((s) => s.profit !== undefined);
    const table = this.tables.has(currency);
    if (profit && !table) {
      const legend = head.createSpan("stinv-chart-legend");
      for (const [cls, text] of [["is-sold", t("Sold||for how much")], ["is-profit", t("Profit")]]) {
        const one = legend.createSpan();
        one.createEl("i", { cls });
        one.createSpan({ text });
      }
    }
    const flip = head.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": t("Show as a table"), "aria-pressed": String(table), "data-currency": currency } });
    setIcon(flip, table ? "chart-no-axes-column" : "table-2");
    flip.addEventListener("click", () => {
      if (!this.tables.delete(currency)) this.tables.add(currency);
      this.draw();
      this.el.querySelector<HTMLElement>(`[data-currency="${currency}"]`)?.focus();
    });
    if (table) this.drawTable(card, slots, step, currency, profit);
    else this.drawColumns(card, slots, step, period, currency, now, profit);
  }

  private drawTable(card: HTMLElement, slots: Slot[], step: Step, currency: string, profit: boolean): void {
    const amount = (n: number) => money(n, currency || undefined, locale());
    const table = card.createDiv("stinv-chart-scroll").createEl("table");
    const top = table.createEl("thead").createEl("tr");
    for (const text of [t("When"), t("Orders"), t("Sold||for how much"), ...(profit ? [t("Profit")] : [])]) top.createEl("th", { text });
    const body = table.createEl("tbody");
    for (const s of slots) {
      if (!s.orders) continue;
      const row = body.createEl("tr");
      row.createEl("th", { text: nameOf(s.key, step), attr: { scope: "row" } });
      for (const text of [String(s.orders), amount(s.total), ...(profit ? [s.profit === undefined ? "–" : amount(s.profit)] : [])]) row.createEl("td", { text });
    }
  }

  private drawColumns(card: HTMLElement, slots: Slot[], step: Step, period: Period, currency: string, now: string, profit: boolean): void {
    const language = locale();
    const amount = (n: number) => money(n, currency || undefined, language);
    const chart = card.createDiv({ cls: "stinv-chart", attr: { tabindex: "0", role: "img" } });
    chart.setAttribute("aria-label", `${titleOf(step)}: ${slots.filter((s) => s.orders).map((s) => `${nameOf(s.key, step)} ${amount(s.total)}`).join(", ")}`);
    const width = chart.clientWidth;
    const values = slots.flatMap((s) => [s.total, s.profit ?? 0]);
    const marks = ticks(Math.min(0, ...values), Math.max(...values));
    const [low, high] = [marks[0], marks[marks.length - 1]];
    const names = marks.map((m) => moneyShort(m, currency || undefined, language));
    const left = Math.max(...names.map((n) => n.length)) * 6.8 + 10;
    const y = (n: number) => TOP + (1 - (n - low) / (high - low)) * (HEIGHT - TOP - BOTTOM);
    const slot = (width - left) / slots.length;
    const middle = (i: number) => left + slot * (i + 0.5);
    const bar = Math.min(18, Math.max(2, slot * (profit ? 0.3 : 0.55)));
    const gap = Math.min(1, slot * 0.05);

    const svg = chart.createSvg("svg", { attr: { width, height: HEIGHT, "aria-hidden": "true" } });
    marks.forEach((m, i) => {
      svg.createSvg("line", { cls: m ? "stinv-chart-grid" : "stinv-chart-base", attr: { x1: left, x2: width, y1: y(m), y2: y(m) } });
      svg.createSvg("text", { cls: "stinv-chart-axis", attr: { x: left - 8, y: y(m) + 3.5, "text-anchor": "end" } }).textContent = names[i];
    });
    const under = slots.map((s) => shortNameOf(s.key, step, period));
    const every = Math.max(1, Math.ceil((Math.max(...under.map((n) => n.length)) * 6.8 + 8) / slot));
    const columns = slots.map((s, i) => {
      const group = svg.createSvg("g", { cls: "stinv-chart-column" });
      if (s.total > 0) group.createSvg("path", { cls: "is-sold", attr: { d: column(profit ? middle(i) - bar - gap : middle(i) - bar / 2, bar, y(0), y(s.total)) } });
      if (s.profit) group.createSvg("path", { cls: "is-profit", attr: { d: column(middle(i) + gap, bar, y(0), y(s.profit)) } });
      if (i % every === 0) svg.createSvg("text", { cls: `stinv-chart-axis${s.key === now ? " is-now" : ""}`, attr: { x: middle(i), y: HEIGHT - 6, "text-anchor": "middle" } }).textContent = under[i];
      return group;
    });

    let tip: HTMLElement | null = null;
    let at = -1;
    const show = (i: number) => {
      if (i === at) return;
      at = i;
      tip?.remove();
      tip = null;
      columns.forEach((c, k) => c.toggleClass("is-dim", i >= 0 && k !== i));
      const s = slots[i];
      if (!s) return;
      tip = chart.createDiv({ cls: "stinv-chart-tip" });
      tip.createEl("small", { text: nameOf(s.key, step) });
      const row = (value: string, text: string, cls = "") => {
        const r = (tip as HTMLElement).createSpan();
        if (cls) r.createEl("i", { cls });
        r.createEl("b", { text: value });
        r.appendText(` ${text}`);
      };
      row(amount(s.total), t("Sold||for how much"), "is-sold");
      if (s.profit !== undefined) row(amount(s.profit), t("Profit"), "is-profit");
      row(String(s.orders), s.orders === 1 ? t("order") : t("orders"));
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.max(half, Math.min(width - half, middle(i)))}px`;
      tip.style.top = `${y(Math.max(s.total, s.profit ?? 0)) - 8}px`;
    };
    const point = (e: PointerEvent) => {
      const x = e.clientX - chart.getBoundingClientRect().left - left;
      show(Math.max(0, Math.min(slots.length - 1, Math.floor(x / slot))));
    };
    chart.addEventListener("pointermove", point);
    chart.addEventListener("pointerdown", point);
    // After a tap it stays, until something else is tapped.
    chart.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && show(-1));
    chart.addEventListener("blur", () => show(-1));
    chart.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return show(-1);
      const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (!by) return;
      e.preventDefault();
      show(Math.max(0, Math.min(slots.length - 1, (at < 0 ? slots.length : at) + by)));
    });
  }

  private drawSellers(sellers: Seller[], currency: string, suffix: string, cls: string): void {
    const { card } = this.card(t("Best sellers") + suffix, cls);
    const amount = (n: number) => money(n, currency || undefined, locale());
    for (const s of sellers.slice(0, SELLERS)) {
      const open = this.open(s.item);
      const row = card.createEl(open ? "button" : "div", { cls: "stinv-seller" });
      if (open) row.addEventListener("click", open);
      const text = row.createDiv("stinv-seller-text");
      text.createSpan({ cls: "stinv-seller-name", text: s.title });
      text.createSpan({ cls: "stinv-seller-total", text: amount(s.total) });
      row.createDiv("stinv-meter").createDiv().style.width = `${sellers[0].total ? (s.total / sellers[0].total) * 100 : 0}%`;
      row.createDiv({ cls: "stinv-card-facts", text: t`${showCount(s.quantity, s.unit, locale())} sold` });
    }
    const rest = sellers.slice(SELLERS);
    if (rest.length) card.createDiv({ cls: "stinv-card-facts", text: t`${rest.length} other item${rest.length > 1 ? "s" : ""}: ${amount(rest.reduce((n, s) => n + s.total, 0))}` });
  }

  /** The parts of one whole. */
  private drawPayments(parts: { cls: string; name: string; n: number }[], currency: string, suffix: string, cls: string): void {
    const whole = parts.reduce((n, p) => n + p.n, 0);
    const { card } = this.card(t("How it was paid") + suffix, cls);
    const bar = card.createDiv({ cls: "stinv-parts", attr: { "aria-hidden": "true" } });
    for (const p of parts) bar.createDiv({ cls: p.cls }).style.flexGrow = String((p.n / whole) * 100);
    const list = card.createDiv("stinv-parts-list");
    for (const p of parts) {
      const row = list.createDiv();
      row.createEl("i", { cls: p.cls });
      row.createSpan({ text: p.name });
      row.createSpan({ cls: "stinv-card-facts", text: percent(Math.round((p.n / whole) * 100)) });
      row.createSpan({ cls: "stinv-seller-total", text: money(p.n, currency || undefined, locale()) });
    }
  }
}
