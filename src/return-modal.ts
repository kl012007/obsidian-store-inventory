import { App, Modal, Notice, setIcon, Setting, TFile } from "obsidian";
import { isMeasured, money, parseCount, showCount, tidy, typedCount } from "./money";
import { clock, METHOD, Method, METHODS, numberOf, Order, refundFor, takeBack, undoReturns } from "./order";
import type { Store } from "./store";
import { locale, t } from "./words";

/** Takes back a part of an order, or all of it: it goes into stock again, and the customer gets the money. */
export class ReturnModal extends Modal {
  /** How many of each line come back. */
  private back: number[];
  private method: Method;

  constructor(app: App, private store: Store, private file: TFile, private order: Order) {
    super(app);
    this.back = order.lines.map(() => 0);
    // Most likely the way that most of it was paid.
    this.method = METHODS.reduce((a, b) => ((order.payments[b] ?? 0) > (order.payments[a] ?? 0) ? b : a));
  }

  onOpen(): void {
    const { contentEl: el, order } = this;
    this.modalEl.addClass("stinv-order");
    this.setTitle(t`Return from order ${numberOf(order)}`);
    el.createDiv({ cls: "stinv-hub-hint", text: t("How many come back? They go back into stock.") });
    const list = el.createDiv("stinv-order-lines");
    const fills: (() => void)[] = [];
    order.lines.forEach((line, i) => {
      if (!line.quantity) return;
      const row = list.createDiv("stinv-order-line stinv-return-line");
      const name = row.createDiv("stinv-order-name");
      name.createDiv({ cls: "stinv-search-title", text: line.title });
      name.createDiv({ cls: "stinv-search-meta", text: t`of ${showCount(line.quantity, line.unit, locale())}, ${money(line.price, order.currency, locale())} each` });
      const steps = row.createDiv("stinv-order-steps");
      const step = (icon: string, label: string, by: number) => {
        const b = steps.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.addEventListener("click", () => set(this.back[i] + by));
        return b;
      };
      const less = step("minus", t`One ${line.title} less comes back`, -1);
      const box = steps.createEl("input", { type: "text", attr: { "aria-label": t`How many of ${line.title} come back` } });
      box.inputMode = "decimal";
      box.toggleClass("is-measured", isMeasured(line.unit));
      box.addEventListener("focus", () => box.select());
      box.addEventListener("change", () => {
        const n = parseCount(box.value, locale());
        if (n === null || n < 0 || n > line.quantity || (!Number.isInteger(n) && !isMeasured(line.unit))) {
          new Notice(t`“${box.value}” isn't a number that fits`);
          return fill();
        }
        set(n);
      });
      const more = step("plus", t`One more ${line.title} comes back`, 1);
      const fill = () => {
        box.value = typedCount(this.back[i], locale());
        less.disabled = this.back[i] <= 0;
        more.disabled = this.back[i] >= line.quantity;
      };
      const set = (n: number) => {
        this.back[i] = tidy(Math.min(line.quantity, Math.max(0, n)));
        fill();
        this.count();
      };
      fills.push(fill);
      fill();
    });

    if (METHODS.some((m) => order.payments[m])) {
      new Setting(el).setName(t("Give the money back as")).addDropdown((d) => {
        for (const m of METHODS) d.addOption(m, t(METHOD[m]));
        d.setValue(this.method).onChange((m) => (this.method = m as Method));
      });
    }
    this.due = el.createDiv("stinv-order-due");

    const foot = el.createDiv("stinv-order-foot");
    if (order.lines.some((l) => l.returned)) foot.createEl("button", { type: "button", text: t("Undo all returns") }).addEventListener("click", () => void this.save(undoReturns(order)));
    if (fills.length) {
      foot.createEl("button", { type: "button", text: t("Everything") }).addEventListener("click", () => {
        this.back = order.lines.map((l) => l.quantity);
        fills.forEach((fill) => fill());
        this.count();
      });
      this.go = foot.createEl("button", { cls: "mod-cta", type: "button", text: t("Take back") });
      this.go.addEventListener("click", () => void this.save(takeBack(order, this.back, this.method, clock(new Date()))));
    }
    this.count();
  }
  onClose(): void {
    this.contentEl.empty();
  }

  private due!: HTMLElement;
  private go: HTMLButtonElement | null = null;

  private count(): void {
    const { order, back } = this;
    const some = back.some((n) => n > 0);
    const amount = refundFor(order, back);
    this.due.setText(!some ? "" : amount ? t`Give back ${money(amount, order.currency, locale())} to the customer` : t("Nothing to give back, it wasn't paid yet"));
    if (this.go) this.go.disabled = !some;
  }

  private async save(order: Order): Promise<void> {
    try {
      // It may have been changed on another device while this was open.
      const now = this.store.orders().find((o) => o.file === this.file)?.order;
      if (JSON.stringify(now) !== JSON.stringify(this.order)) throw new Error(t("The order was changed in the meantime. Open this again."));
      await this.store.saveOrder(order, this.file);
      this.close();
    } catch (e) {
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
    }
  }
}
