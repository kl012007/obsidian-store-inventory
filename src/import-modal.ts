import { Modal, Notice, setIcon, Setting, TFile } from "obsidian";
import { fold } from "./codes";
import { columnsOf, columnLabel, NOTE, TEXT } from "./export";
import { Clash, ImportSheet, Incoming, openFile, Opened, TARGETS, toItem, toItems } from "./import";
import { textIn } from "./item";
import { showCount } from "./money";
import type { BringResult } from "./store";
import { storePicker } from "./store-modal";
import type StorePlugin from "./main";
import { locale, small, t } from "./words";

const KEEP = "keep:";
const count = (n: number): string => t`${n} item${n === 1 ? "" : "s"}`;

/** Brings in a list from a file: a spreadsheet, another program's, a database, or notes from another vault. */
export class ImportModal extends Modal {
  private opened: Opened | null = null;
  private name = "";
  private how: Clash = "fill";
  private lookUp = true;
  private stopped = false;
  private running = false;
  /** Whose list of columns is open. */
  private unfolded = new Set<ImportSheet>();

  constructor(private plugin: StorePlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass("stinv-export");
    this.setTitle(t("Import"));
    this.start();
  }

  onClose(): void {
    this.stopped = true;
    this.contentEl.empty();
  }

  // Choosing a file

  private start(): void {
    const el = this.contentEl;
    el.empty();
    storePicker(el, this.plugin, () => {}, t("Import into"));
    el.createEl("p", { text: t("Bring in a list of your items. Nothing is changed until you have seen what is in it.") });
    const input = el.createEl("input", { type: "file" });
    input.hide();
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) void file.arrayBuffer().then((data) => this.load(file.name, new Uint8Array(data)));
    });
    const button = el.createEl("button", { cls: "mod-cta stinv-import-choose" });
    setIcon(button.createSpan(), "folder-open");
    button.createSpan({ text: t("Choose a file") });
    button.addEventListener("click", () => input.click());
    el.createDiv({ cls: "stinv-export-about", text: t("Excel (.xlsx), CSV, SQLite, JSON, or a zip with notes. Everything that is exported here can be read again, except web pages and Markdown tables.") });
    el.createDiv("stinv-export-head").createSpan({ text: t("Or paste a list") });
    const paste = el.createEl("textarea", { cls: "stinv-import-paste", placeholder: t("One barcode or name on each line, or cells copied from a spreadsheet") });
    const foot = el.createDiv("stinv-export-foot");
    foot.createDiv("stinv-total");
    foot.createEl("button", { text: t("Next") }).addEventListener("click", () => {
      if (paste.value.trim()) this.load(t("Pasted.txt"), new TextEncoder().encode(paste.value));
      else new Notice(t("Choose a file or paste a list first."));
    });
  }

  private load(name: string, data: Uint8Array): void {
    try {
      const known = columnsOf(this.plugin.store.entries()).filter((c) => c !== NOTE && c !== TEXT);
      this.opened = openFile(name, data, known);
      if (!this.opened.sheets.length) throw new Error(t("There is nothing in this file that can be used."));
      this.name = name;
      this.draw();
    } catch (e) {
      console.error("Store Inventory: could not open", name, e);
      new Notice((e as Error).message || t("This file can't be read."));
    }
  }

  // What is in it

  private items(): { items: Incoming[]; bad: number } {
    const all = (this.opened?.sheets ?? []).filter((s) => s.on).map((s) => toItems(s, this.opened?.pictures));
    return { items: all.flatMap((a) => a.items), bad: all.reduce((n, a) => n + a.bad, 0) };
  }

  private draw(): void {
    const { opened } = this;
    if (!opened) return;
    const el = this.contentEl;
    const scroll = Math.max(this.modalEl.scrollTop, el.scrollTop);
    el.empty();
    el.createEl("p", { text: this.name });

    storePicker(el, this.plugin, () => this.draw(), t("Import into"));
    for (const sheet of opened.sheets) this.sheet(el, sheet, opened.sheets.length > 1);

    const { items, bad } = this.items();
    const { store } = this.plugin;
    const here = items.filter((i) => store.findIncoming(i)).length;
    const codes = items.filter((i) => i.props.barcode).length;
    const twice = codes - new Set(items.map((i) => i.props.barcode).filter(Boolean)).size;
    if (here || twice) {
      new Setting(el).setName(here ? t`${here} ${here === 1 ? "is" : "are"} in your store already` : t`${twice} ${twice === 1 ? "barcode is" : "barcodes are"} in the file more than once`).setDesc(t("What you wrote in a note stays in every case.")).addDropdown((d) =>
        d.addOptions({ fill: t("Fill in what's missing"), update: t("Let the file win"), skip: t("Leave them alone"), count: t("Add to the stock") }).setValue(this.how).onChange((v) => (this.how = v as Clash))
      );
    }
    if (codes && this.plugin.settings.lookUp) {
      new Setting(el)
        .setName(t("Look up photos and missing details"))
        .setDesc(t`For the ${count(codes)} with a barcode. The file's own details count first. This can take a few seconds for each.`)
        .addToggle((t) => t.setValue(this.lookUp).onChange((v) => (this.lookUp = v)));
    }
    if (bad) el.createEl("p", { cls: "stinv-import-warning", text: t`${bad} ${bad === 1 ? "barcode was" : "barcodes were"} shortened by a spreadsheet, such as 8.69E+12, and can't be read. Those are imported by name only.` });

    const foot = el.createDiv("stinv-export-foot");
    foot.createDiv({ cls: "stinv-total", text: count(items.length) });
    foot.createEl("button", { text: t("Back") }).addEventListener("click", () => this.start());
    const go = foot.createEl("button", { cls: "mod-cta", text: t("Import") });
    go.disabled = !items.length;
    go.addEventListener("click", () => void this.run(items));
    this.modalEl.scrollTop = el.scrollTop = scroll;
  }

  private sheet(el: HTMLElement, sheet: ImportSheet, several: boolean): void {
    if (several) {
      new Setting(el).setName(sheet.name || t("Table")).setDesc(t`${sheet.rows.length} row${sheet.rows.length === 1 ? "" : "s"}`).setClass("stinv-import-sheet").addToggle((t) =>
        t.setValue(sheet.on).onChange((v) => {
          sheet.on = v;
          this.draw();
        })
      );
      if (!sheet.on) return;
    }
    const { items } = toItems(sheet, this.opened?.pictures);
    const list = el.createDiv("stinv-import-preview");
    for (const { props, picture } of items.slice(0, 3)) {
      const row = list.createDiv();
      row.createDiv({ text: String(props.title ?? props.barcode) });
      const facts = [textIn(props.brand), textIn(props.category), props.title ? textIn(props.barcode) : "", typeof props.received === "number" ? t`${showCount(props.received, textIn(props.unit), locale())} in stock` : "", picture ? t("with photo") : ""];
      row.createDiv({ cls: "stinv-export-about", text: facts.filter(Boolean).join(" · ") });
    }
    if (items.length > 3) list.createDiv({ cls: "stinv-export-about", text: t`And ${items.length - 3} more` });
    if (!items.length) list.createDiv({ cls: "stinv-import-warning", text: t("Choose which column has the name or the barcode.") });

    const more = el.createEl("details", { cls: "stinv-import-columns" });
    more.open = !items.length || this.unfolded.has(sheet);
    more.addEventListener("toggle", () => (more.open ? this.unfolded.add(sheet) : this.unfolded.delete(sheet)));
    const used = sheet.fields.filter(Boolean).length;
    more.createEl("summary", { text: t`Columns: ${used} of ${sheet.columns.length} used` });
    sheet.columns.forEach((name, i) => {
      const sample = sheet.rows.find((r) => r[i] !== null && r[i] !== undefined && r[i] !== "")?.[i];
      const own = sheet.fields[i].startsWith(KEEP) ? sheet.fields[i] : `${KEEP}${this.propName(name)}`;
      const row = new Setting(more).setName(name).addDropdown((d) => {
        d.addOption("", t("Leave out"));
        d.addOption(own, t`Keep as “${columnLabel(own.slice(KEEP.length))}”`);
        d.addOptions(Object.fromEntries(Object.entries(TARGETS).map(([k, name]) => [k, t(name)]))).setValue(sheet.fields[i]).onChange((v) => {
          sheet.fields[i] = v;
          this.draw();
        });
      });
      const text = sample instanceof Uint8Array ? t("(picture)") : typeof sample === "object" ? JSON.stringify(sample) : String(sample ?? "");
      if (text) row.setDesc(text.length > 60 ? `${text.slice(0, 60)}…` : text);
    });
  }

  /** A name that properties can have. */
  private propName(column: string): string {
    return column.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40) || t("other");
  }

  // Bringing it in

  private async run(items: Incoming[]): Promise<void> {
    // Opening something else meanwhile must not change where the rest goes.
    const { store } = this.plugin;
    if (this.running) return;
    this.running = true;
    const el = this.contentEl;
    el.empty();
    this.setTitle(t("Importing…"));
    const bar = el.createEl("progress", { cls: "stinv-import-bar" });
    bar.max = items.length;
    const line = el.createDiv({ cls: "stinv-export-about" });
    const foot = el.createDiv("stinv-export-foot");
    const total = foot.createDiv({ cls: "stinv-total" });
    foot.createEl("button", { text: t("Stop") }).addEventListener("click", () => (this.stopped = true));
    this.stopped = false;

    const done: { item: Incoming; result: BringResult }[] = [];
    // The same thing twice in a file goes to one worker, so that the first one is there when the second comes.
    const groups = new Map<string, Incoming[]>();
    for (const i of items) {
      const key = textIn(i.props.barcode) ?? fold(`${String(i.props.title)} ${textIn(i.props.sku) ?? ""} ${textIn(i.props.brand) ?? ""}`);
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const queue = [...groups.values()];
    const worker = async () => {
      for (let group = queue.shift(); group && !this.stopped; group = queue.shift()) {
        for (const [n, item] of group.entries()) {
          if (this.stopped) break;
          line.setText(String(item.props.title ?? item.props.barcode));
          const result = await store.bring(item, n && this.how !== "count" ? "fill" : this.how, this.lookUp).catch((e): BringResult => {
            console.error("Store Inventory: could not import", item.props.title ?? item.props.barcode, e);
            return { state: "failed", title: String(item.props.title ?? item.props.barcode) };
          });
          done.push({ item, result });
          bar.value = done.length;
          total.setText(t`${done.length} of ${items.length}`);
          // Leaves the phone some time to draw.
          if (done.length % 10 === 0) await new Promise((r) => window.setTimeout(r, 0));
        }
      }
    };
    await Promise.all([1, 2, 3, 4].map(worker));
    this.running = false;
    this.result(items, done);
  }

  private result(items: Incoming[], done: { item: Incoming; result: BringResult }[]): void {
    const of = (state: BringResult["state"]) => done.filter((d) => d.result.state === state);
    const added = of("added");
    const files = added.flatMap((d) => (d.result.file ? [d.result.file] : []));
    const lines = [
      t`Added ${added.length}`,
      of("changed").length && t`Completed ${of("changed").length} that you had already`,
      of("same").length && t`Left ${of("same").length} as they were`,
      done.length < items.length && t`Stopped before ${items.length - done.length} more`,
    ].filter(Boolean) as string[];
    // Closed while it was still going.
    if (!this.contentEl.isConnected) return void new Notice(t`Import: ${small(lines.join(", "))}.`);
    const el = this.contentEl;
    el.empty();
    this.setTitle(t("Imported"));
    for (const l of lines) el.createDiv({ text: l });
    const missing = [...of("missing"), ...of("failed")];
    if (missing.length) {
      el.createDiv("stinv-export-head").createSpan({ text: t`${missing.length} didn't work` });
      const list = el.createDiv("stinv-export-rows stinv-import-missing");
      for (const { item, result } of missing.slice(0, 200)) {
        const row = list.createDiv();
        row.createSpan({ text: result.title });
        row.createSpan({ cls: "stinv-export-about", text: result.state === "missing" ? t("It has no name") : t("Couldn't look it up") });
        const b = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Add it yourself") } });
        setIcon(b, "pencil");
        b.addEventListener("click", () => this.plugin.openForm(toItem(item)));
      }
    }
    const foot = el.createDiv("stinv-export-foot");
    foot.createDiv("stinv-total");
    if (missing.length) foot.createEl("button", { text: t("Try those again") }).addEventListener("click", () => {
      this.stopped = false;
      this.setTitle(t("Importing…"));
      void this.run(missing.map((m) => m.item));
    });
    if (files.length) {
      const undo = foot.createEl("button", { text: t("Undo") });
      undo.setAttribute("aria-label", t("Moves the added notes to the trash"));
      undo.addEventListener("click", () => void this.undo(files, undo));
    }
    foot.createEl("button", { cls: "mod-cta", text: t("Open store") }).addEventListener("click", () => {
      this.close();
      void this.plugin.openStore();
    });
  }

  /** Takes back what was added. What was only completed stays. */
  private async undo(files: TFile[], button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    let n = 0;
    for (const f of files) {
      if (this.app.vault.getFileByPath(f.path) !== f) continue;
      await this.app.fileManager.trashFile(f);
      n++;
    }
    new Notice(t`Moved ${n} note${n === 1 ? "" : "s"} to the trash`);
    this.close();
  }
}
