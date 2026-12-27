import { Component, Notice, setIcon } from "obsidian";
import { canLabel, Label, step } from "./labels";
import { t } from "./words";

const IDEAS = ["shelf", "column", "row", "box", "room"];

interface Source {
  get(): Label[];
  set(list: Label[]): void;
}

/** Small steppers for labels: one tap goes to the next column. */
export class LabelEditor extends Component {
  private drawn = "";
  private el: HTMLElement;

  constructor(parent: HTMLElement, private source: Source) {
    super();
    this.el = parent.createDiv("stinv-labels");
    // Changes from the other device wait while someone types here.
    this.el.addEventListener("focusout", () => window.setTimeout(() => this.update(), 0));
    this.update();
  }

  update(): void {
    const list = this.source.get();
    const now = JSON.stringify(list);
    const typing = this.el.contains(this.el.ownerDocument.activeElement) && this.el.ownerDocument.activeElement?.tagName === "INPUT";
    if (typing || (now === this.drawn && this.el.hasChildNodes())) return;
    this.drawn = now;
    this.el.empty();
    list.forEach((l, i) => this.row(list, l, i));
    this.adder(list);
  }

  private change(list: Label[]): void {
    this.source.set(list);
    this.update();
  }

  private row(list: Label[], l: Label, i: number): void {
    const row = this.el.createDiv("stinv-label");
    row.createSpan({ cls: "stinv-label-name", text: t(l.name) });
    const put = (value: string) => {
      // From the current list, as another label may have changed meanwhile.
      const now = this.source.get();
      this.change(now.map((x) => (x.name === l.name ? { ...x, value } : x)));
    };
    const button = (icon: string, label: string, run: () => void) => {
      const b = row.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", run);
    };
    button("minus", t`Previous ${t(l.name)}`, () => put(step(input.value.trim(), -1)));
    const input = row.createEl("input", { type: "text", value: l.value, attr: { "aria-label": t(l.name) } });
    // While typing, as a scan can come before the field is left. It isn't drawn again, which would take away the button being pressed.
    input.addEventListener("input", () => {
      this.source.set(this.source.get().map((x) => (x.name === l.name ? { ...x, value: input.value.trim() } : x)));
      this.drawn = JSON.stringify(this.source.get());
    });
    input.addEventListener("keydown", (e) => e.key === "Enter" && input.blur());
    button("plus", t`Next ${t(l.name)}`, () => put(step(input.value.trim(), 1)));
    button("x", t`Remove ${t(l.name)}`, () => this.change(list.filter((_, n) => n !== i)));
  }

  private adder(list: Label[]): void {
    const add = (name: string) => {
      if (!name) return;
      if (!canLabel(name)) return void new Notice(t`“${name}” can't be used as a label. Try another word.`);
      const now = this.source.get();
      if (!now.some((l) => l.name.toLowerCase() === name.toLowerCase())) this.change([...now, { name, value: "1" }]);
    };
    const box = this.el.createDiv("stinv-label-add");
    for (const idea of IDEAS.filter((n) => !list.some((l) => l.name === n)).slice(0, list.length ? 2 : 3)) {
      box.createEl("button", { text: `+ ${t(idea)}`, type: "button" }).addEventListener("click", () => add(idea));
    }
    const other = box.createDiv("stinv-label-other");
    const input = other.createEl("input", { type: "text", placeholder: t("Other label…") });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      input.blur();
      add(input.value.trim());
    });
    const ok = other.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": t("Add this label") } });
    setIcon(ok, "plus");
    ok.addEventListener("click", () => add(input.value.trim()));
  }
}
