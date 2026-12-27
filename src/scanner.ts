import { EventRef, Modal, Notice, Platform, Setting, setIcon } from "obsidian";
import { codeIn, toCode } from "./codes";
import { decodePhoto, grab, LiveReader } from "./decode";
import { LabelEditor } from "./label-editor";
import type StorePlugin from "./main";
import { DuplicateModal } from "./find-modal";
import type { AddResult } from "./store";
import { showCount } from "./money";
import { textIn } from "./item";
import { locale, t } from "./words";

const stateText = (state: AddResult["state"]): string => ({
  added: t("Added"),
  exists: t("In your store already"),
  missing: t("New: not in your store yet"),
  failed: t("Couldn't look it up"),
})[state];

/** Someone who wants to know what is scanned, instead of adding it to the store. */
export interface Selling {
  add(code: string): { title: string; said: string; ok: boolean };
}

/** Someone who wants the number of one barcode, such as a form. Nothing is added or counted. */
export interface Reading {
  title: string;
  /** Called once: with the code, or with null when the scanner was closed without one. */
  done(code: string | null): void;
}

/**
 * Scans barcodes with live video, or with photos where video isn't allowed.
 * Obsidian for Android has no camera permission, so live video doesn't work
 * there. A photo does, because the phone's own camera app takes it.
 */
export class ScanModal extends Modal {
  private stream: MediaStream | null = null;
  private done = false;
  /** What was scanned, if it was for a form. */
  private code: string | null = null;
  private last = { code: "", at: 0 };
  private hint!: HTMLElement;
  private results!: HTMLElement;
  private frame!: HTMLElement;
  private labels: LabelEditor | null = null;
  private changes: EventRef | null = null;

  constructor(private plugin: StorePlugin, private selling?: Selling, private reading?: Reading) {
    super(plugin.app);
  }

  onOpen(): void {
    const { settings } = this.plugin;
    this.modalEl.addClass("stinv-scan");
    this.setTitle(this.reading ? this.reading.title : this.selling ? t("Scan what you sell") : t("Scan a barcode"));

    const into = this.contentEl.createDiv();
    this.frame = this.contentEl.createDiv("stinv-scan-frame");
    const video = this.frame.createEl("video");
    this.frame.createDiv("stinv-scan-line");
    this.hint = this.contentEl.createEl("p", { cls: "stinv-scan-hint", text: t("Starting the camera…") });

    const photo = this.contentEl.createEl("input", { type: "file" });
    photo.accept = "image/*";
    if (Platform.isMobile) photo.setAttribute("capture", "environment");
    photo.hide();
    photo.addEventListener("change", () => {
      const file = photo.files?.[0];
      photo.value = ""; // so the same picture can be chosen again
      if (file) void this.readPhoto(file);
    });
    const button = this.contentEl.createEl("button", { cls: "stinv-scan-photo" });
    setIcon(button.createSpan(), "camera");
    button.createSpan({ text: Platform.isMobile ? t("Take a photo of the barcode") : t("Choose a photo") });
    button.addEventListener("click", () => photo.click());

    if (!this.reading) {
      const none = this.contentEl.createEl("button", { cls: "stinv-scan-photo" });
      setIcon(none.createSpan(), this.selling ? "check" : "pencil");
      none.createSpan({ text: this.selling ? t("Done") : t("It has no barcode") });
      none.addEventListener("click", () => {
        this.close();
        if (!this.selling) this.plugin.openForm({});
      });
    }

    this.results = this.contentEl.createDiv("stinv-scan-results");

    const adds = !this.selling && !this.reading;
    if (adds) this.adding(into);
    new Setting(this.contentEl).setName(t("Only barcodes")).setDesc(t("Ignore QR codes.")).addToggle((t) =>
      t.setValue(settings.onlyBarcodes).onChange((v) => void this.plugin.save({ onlyBarcodes: v }))
    );
    if (adds) {
      new Setting(this.contentEl).setName(t("Keep scanning")).setDesc(t("Stay open to count several things.")).addToggle((t) =>
        t.setValue(settings.keepScanning).onChange((v) => void this.plugin.save({ keepScanning: v }))
      );
    }
    let typed = "";
    const submit = () => {
      const code = toCode(typed);
      if (code) void this.found(code);
      else this.say(t("That isn't a complete code. Check the digits."));
    };
    new Setting(this.contentEl)
      .addText((field) => {
        field.setPlaceholder(t("Or type the number")).onChange((v) => (typed = v));
        field.inputEl.addEventListener("keydown", (e) => {
          if (e.key !== "Enter") return;
          // Or the same key press also reaches the first button of the window that opens next.
          e.preventDefault();
          submit();
        });
      })
      .addButton((b) => b.setButtonText(this.reading ? t("Use") : t("Add")).onClick(submit));

    void this.start(video, button);
  }

  /** Where scans go, and what is written on them. */
  private adding(into: HTMLElement): void {
    const { sync } = this.plugin;
    const labels = this.contentEl.createDiv("stinv-scan-labels");
    labels.createDiv({ cls: "stinv-scan-state", text: t("Write on every scan") });
    this.labels = new LabelEditor(labels, { get: () => sync.labelsOf(sync.me).list, set: (list) => sync.setLabels(sync.me, list) });
    const targets = this.contentEl.createDiv();
    const choose = () => {
      this.pickStore(into);
      targets.empty();
      if (sync.away) targets.createDiv({ cls: "stinv-scan-away", text: t`Not connected to ${sync.away}. Until it is, what you scan is added here.` });
      for (const peer of sync.ready) {
        new Setting(targets).setName(t`Send to ${peer.name}`).setDesc(t("What you scan is added there instead of here.")).addToggle((t) =>
          t.setValue(sync.target === peer).onChange((v) => sync.sendScansTo(v ? peer : null))
        );
      }
    };
    choose();
    let shown: string | null = null;
    this.changes = sync.on("change", () => {
      this.labels?.update();
      const now = JSON.stringify([sync.ready.map((p) => [p.link, p.name, sync.target === p, p.stores]), this.plugin.stores.map((l) => l.name), this.plugin.store.id, sync.labelsOf(sync.me).into]);
      if (now !== shown) choose();
      shown = now;
    });
  }

  /** Where the scans go: one of the stores here, or of the device this one scans for. */
  private pickStore(el: HTMLElement): void {
    const { plugin } = this;
    const { sync } = plugin;
    const { target } = sync;
    el.empty();
    const list = target ? target.stores : plugin.stores;
    // Also with a single one there, so that it is clear where a scan goes.
    if (!list.length || (list.length < 2 && plugin.stores.length < 2)) return;
    new Setting(el).setName(target ? t`Add to, on ${target.name}` : t("Add to")).setClass("stinv-store-pick").addDropdown((d) => {
      for (const l of list) d.addOption(l.id, l.name);
      d.setValue(target ? sync.storeFor(sync.me, list) : plugin.store.id).onChange((id) => (target ? sync.setStoreFor(sync.me, id) : plugin.choose(id)));
    });
  }

  onClose(): void {
    this.done = true;
    if (this.changes) this.plugin.sync.offref(this.changes);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.contentEl.empty();
    this.reading?.done(this.code);
  }

  private say(text: string): void {
    this.hint.setText(text);
  }

  private async start(video: HTMLVideoElement, button: HTMLElement): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (this.done) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      video.muted = true;
      video.setAttribute("playsinline", "");
      video.srcObject = stream;
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (this.done) return;
        this.stream = null;
        this.frame.hide();
        button.addClass("mod-cta");
        this.say(t("The camera stopped, maybe because another app uses it. Open the scanner again, or use a photo."));
      });
      await video.play();
    } catch {
      this.stream?.getTracks().forEach((t) => t.stop());
      if (this.done) return;
      this.frame.hide();
      button.addClass("mod-cta");
      this.say(Platform.isAndroidApp ? t("Obsidian on Android can't show live video, so take a photo of the barcode.") : t("No camera available. Use a photo or type the number."));
      return;
    }
    this.say(t("Point the camera at the barcode."));
    const ctx = createEl("canvas").getContext("2d", { willReadFrequently: true });
    const reader = new LiveReader();
    while (!this.done && this.stream && ctx) {
      if (video.videoWidth) {
        const codes = await reader.read(grab(ctx, video, video.videoWidth, video.videoHeight, 1280), this.plugin.settings.onlyBarcodes).catch((e) => {
          console.error("Store Inventory: the barcode reader failed", e);
          return [];
        });
        if (codes.length && !this.done) this.read(codes);
      }
      await new Promise((r) => window.setTimeout(r, 120));
    }
  }

  private async readPhoto(file: File): Promise<void> {
    this.say(t("Reading the photo…"));
    const codes = await decodePhoto(file, this.plugin.settings.onlyBarcodes).catch(() => []);
    if (this.done) return;
    this.last = { code: "", at: 0 };
    if (codes.length) this.read(codes);
    else this.say(t("No barcode found in that photo. Fill most of the picture with it, hold steady and try again."));
  }

  private read(codes: string[]): void {
    const known = codes.map(codeIn).find((c) => c);
    const code = known ?? codes[0];
    // The camera sees the same thing many times a second.
    const repeat = code === this.last.code && Date.now() - this.last.at < 4000;
    this.last = { code, at: Date.now() };
    if (repeat) return;
    if (known) void this.found(known);
    else this.say(t("There is no product code in that one."));
  }

  private async found(code: string, another?: true): Promise<void> {
    if (this.done) return;
    navigator.vibrate?.(40);
    if (this.reading) {
      this.code = code;
      return this.close();
    }
    this.frame.addClass("is-hit");
    window.setTimeout(() => this.frame.removeClass("is-hit"), 500);
    if (this.selling) {
      const { title, said, ok } = this.selling.add(code);
      const row = createDiv(`stinv-scan-result is-${ok ? "added" : "missing"}`);
      this.results.prepend(row);
      row.createDiv({ cls: "stinv-scan-title", text: title });
      row.createDiv({ cls: "stinv-scan-state", text: said });
      return this.say(ok ? t("Got it. Next one…") : t("Scan another one."));
    }
    const keep = this.plugin.settings.keepScanning;
    const { target } = this.plugin.sync;
    this.say(keep || target ? t("Got it. Next one…") : t("Got it."));

    const row = createDiv("stinv-scan-result is-busy");
    this.results.prepend(row);
    const title = row.createDiv({ cls: "stinv-scan-title", text: code });
    const state = row.createDiv({ cls: "stinv-scan-state", text: target ? t`Sent to ${target.name}…` : t("Checking…") });
    const result = await this.plugin.sync.scan(code, another);
    row.removeClass("is-busy");
    row.addClass(`is-${result.state}`);
    const where = !target && result.file && this.plugin.stores.length > 1 ? ` · ${this.plugin.storeOf(result.file).name}` : "";
    const now = (n: number) => t`Now ${showCount(n, result.file ? textIn(this.plugin.storeOf(result.file).props(result.file)?.unit) : undefined, locale())} in stock`;
    const counted = result.stock !== undefined;
    const said = result.message ?? (result.stock !== undefined ? now(result.stock) : stateText(result.state)) + where;
    title.setText(result.title ?? code);
    state.setText(said);
    const { file } = result;
    if (this.done && !file) new Notice(`${result.title ?? code}: ${said}`);
    // Nothing is known about it yet, so its name and price are asked for right away. Then it goes on with the next one.
    if (result.state === "missing" && !target) return this.name(code, keep);
    if (file) {
      row.addClass("is-link");
      row.addEventListener("click", () => {
        this.close();
        void this.plugin.openItem(file);
      });
      if (!keep && !this.done) {
        this.close();
        if (result.state === "exists" && !counted) return new DuplicateModal(this.plugin, file).open();
        if (counted) new Notice(`${result.title ?? code}: ${said}`);
        void this.plugin.openItem(file);
      }
    }
    if (result.state === "exists") {
      if (counted && !file) return;
      const more = row.createEl("button", { text: counted ? t("Don't count this one") : t("Add 1 to stock") });
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        more.remove();
        if (!counted) return void this.found(code, true);
        if (file) void this.plugin.storeOf(file).addMore(file, -1).then((n) => state.setText(now(n)));
      });
    } else if (result.state === "missing" && this.plugin.storeById(this.plugin.sync.labelsOf(this.plugin.sync.me).into ?? "main")?.syncs) {
      // Added here, it reaches the other device too.
      row.createEl("button", { text: t("Add it here") }).addEventListener("click", () => {
        this.plugin.choose(this.plugin.sync.labelsOf(this.plugin.sync.me).into ?? "main");
        this.name(code, keep);
      });
    } else if (result.state === "failed") {
      row.createEl("button", { text: t("Add it yourself") }).addEventListener("click", () => this.name(code, keep));
    }
  }

  private name(code: string, more: boolean): void {
    this.close();
    this.plugin.openForm({ barcode: code }, more ? () => this.plugin.openScanner() : undefined);
  }
}
