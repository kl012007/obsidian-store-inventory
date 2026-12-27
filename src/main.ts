import { FuzzySuggestModal, MarkdownView, Notice, PaneType, Platform, Plugin, TFile, TFolder } from "obsidian";
import { ItemCard } from "./card";
import { ExportModal, SavedExportModal } from "./export-modal";
import { FindModal } from "./find-modal";
import { FormModal } from "./form";
import { HUB, HubView } from "./hub";
import { ImportModal } from "./import-modal";
import { idOf, ITEM, ItemData } from "./item";
import { checkFolder, StoreConfig, MAIN, Offer } from "./stores";
import { GRID, Store } from "./store";
import { StoreModal, SwitchModal } from "./store-modal";
import { OrderModal } from "./order-modal";
import { OrderCard, ORDERS, OrdersView } from "./orders";
import { Reading, ScanModal, Selling } from "./scanner";
import { StoreSettingTab } from "./settings";
import { Settings, readSettings } from "./settings-data";
import { ORDER } from "./order";
import { BLOCK } from "./template";
import { GridView } from "./grid";
import { Sync } from "./sync";
import { type Language, speak, t } from "./words";

export default class StorePlugin extends Plugin {
  private ribbon?: HTMLElement;
  /** Tells this one from the one that was here before an update. */
  readonly born = crypto.randomUUID();
  settings!: Settings;
  /** Everything in one store stays out of the others. The first is always there. */
  stores: Store[] = [];
  /** The one of the first store, which also takes care of scanning. */
  sync!: Sync;
  /** By store id, the first store's included. */
  private syncs = new Map<string, Sync>();
  private scanner: ScanModal | null = null;
  private order: OrderModal | null = null;
  private form: FormModal | null = null;

  async onload(): Promise<void> {
    this.settings = readSettings(await this.loadData());
    speak(this.settings.language);
    this.arrange();

    const bases = this.registerBasesView(GRID, {
      name: t("Items"),
      icon: "store",
      factory: (controller, el) => new GridView(controller, el, this),
      options: () => [{ type: "slider", key: "size", displayName: t("Size"), default: 170, min: 120, max: 300, step: 10 }],
    });
    if (!bases) new Notice(t("Store Inventory needs the Bases core plugin. Turn it on in Settings → Core plugins, then reload."));

    this.registerView(HUB, (leaf) => new HubView(leaf, this));
    this.registerView(ORDERS, (leaf) => new OrdersView(leaf, this));

    this.registerMarkdownCodeBlockProcessor(BLOCK, (_, el, ctx) => {
      const file = this.app.vault.getFileByPath(ctx.sourcePath);
      el.dataset.stinv = this.born;
      if (file) ctx.addChild(this.storeOf(file).props(file)?.type === ORDER ? new OrderCard(el, file, this) : new ItemCard(el, file, this));
    });

    this.ribbon = this.addRibbonIcon("store", t("Open your store"), () => void this.openStore());
    this.addCommands();
    this.tidy();
    this.register(() => document.body.removeClass("stinv-tidy-pages"));
    this.addSettingTab(new StoreSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      this.syncs.forEach((s) => s.attach());
      void this.renew();
      const { vault, metadataCache } = this.app;
      this.registerEvent(metadataCache.on("changed", (file) => {
        const store = this.owner(file);
        if (!store) return;
        store.changed();
        this.syncs.get(store.id)?.itemChanged(file);
      }));
      this.registerEvent(metadataCache.on("deleted", (file, before) => {
        const store = this.owner(file);
        if (!store) return;
        store.changed();
        const id = idOf(before?.frontmatter);
        if (id && !store.notes().has(id)) this.syncs.get(store.id)?.itemDeleted(id);
      }));
      this.registerEvent(vault.on("rename", (file, before) => {
        if (file instanceof TFolder) void this.follow(before, file.path);
        for (const store of this.stores) {
          store.changed();
          if (!(file instanceof TFile)) continue;
          const sync = this.syncs.get(store.id);
          if (store.owns(file)) sync?.itemChanged(file);
          else sync?.itemLeft(file);
        }
      }));
      // Whatever is looked at decides where the commands work.
      this.registerEvent(this.app.workspace.on("file-open", (file) => {
        const store = file && this.stores.find((l) => l.contains(file));
        if (store) this.choose(store.id);
      }));
    });
    // "lan-link:ready" is LAN Link's own event, so it isn't in Obsidian's types.
    this.registerEvent((this.app.workspace.on as (name: string, cb: () => void) => ReturnType<typeof this.app.workspace.on>)("lan-link:ready", () => this.syncs.forEach((s) => s.attach())));
  }

  onunload(): void {
    this.scanner?.close();
    this.order?.close();
    for (const sync of this.syncs.values()) {
      sync.flush();
      sync.detach();
    }
    for (const l of this.stores) l.stop();
  }

  /** Under the same ids, so that hotkeys stay when the names change. */
  private addCommands(): void {
    this.addCommand({ id: "open", name: t("Open your store"), callback: () => void this.openStore() });
    this.addCommand({
      id: "switch",
      name: t("Open another store"),
      checkCallback: (checking) => {
        if (this.stores.length < 2) return false;
        if (!checking) new SwitchModal(this).open();
        return true;
      },
    });
    this.addCommand({ id: "new-store", name: t("New store"), callback: () => this.newStore() });
    this.addCommand({ id: "find", name: t("Search your store"), callback: () => this.openFind() });
    this.addCommand({ id: "duplicates", name: t("Show duplicates"), callback: () => this.openFind(true) });
    this.addCommand({ id: "scan", name: t("Scan a barcode"), callback: () => this.openScanner() });
    this.addCommand({ id: "add", name: t("Add an item"), callback: () => this.openForm({}) });
    this.addCommand({ id: "scan-remote", name: t("Open the scanner on connected devices"), callback: () => this.sync.askForScanner() });
    this.addCommand({ id: "hub", name: t("Open scan hub"), callback: () => void this.openHub() });
    this.addCommand({ id: "order", name: t("New order"), callback: () => this.openOrder() });
    this.addCommand({ id: "orders", name: t("Open orders"), callback: () => void this.openOrders() });
    this.addCommand({ id: "import", name: t("Import a list"), callback: () => this.openImport() });
    this.addCommand({ id: "export", name: t("Export the items"), callback: () => this.openExport() });
    this.addCommand({
      id: "export-saved",
      name: t("Run a saved export"),
      checkCallback: (checking) => {
        if (!this.settings.exports.length) return false;
        if (!checking) new SavedExportModal(this).open();
        return true;
      },
    });
    this.addCommand({ id: "sync", name: t("Sync now"), callback: () => this.syncNow() });
    this.addNoteCommand("edit", t("Edit this item"), (file) => this.openForm(file));
    this.addNoteCommand("sell", t("Sell this item"), (file) => this.openOrder(file));
    this.addNoteCommand("template", t("Add a template to this item"), (file) =>
      new TemplateModal(this, (name) => void this.storeOf(file).useTemplate(file, name), this.storeOf(file)).open()
    );
  }

  /** What stayed open while the plugin was updated still belongs to the old one, and would show old stock. */
  private async renew(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType("bases")) {
      const old = leaf.view.containerEl.querySelector<HTMLElement>(".stinv-grid[data-stinv]");
      if (!old || old.dataset.stinv === this.born) continue;
      const state = leaf.getViewState();
      await leaf.setViewState({ type: "empty" });
      await leaf.setViewState(state);
    }
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      const old = view.containerEl.querySelector<HTMLElement>(".markdown-reading-view [data-stinv]");
      if (old && old.dataset.stinv !== this.born && view instanceof MarkdownView) view.previewMode.rerender(true);
    }
  }

  async speak(language: Language): Promise<void> {
    await this.save({ language });
    speak(language);
    this.ribbon?.setAttribute("aria-label", t("Open your store"));
    this.addCommands();
    this.sync.trigger("language");
    for (const type of [HUB, ORDERS]) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) {
        await leaf.setViewState({ type: "empty" });
        await leaf.setViewState({ type });
      }
    }
  }

  async save(change: Partial<Settings>): Promise<void> {
    Object.assign(this.settings, change);
    if (change.stores) this.arrange(true);
    this.tidy();
    await this.saveData(this.settings);
  }

  /** Makes the stores as the settings say. The ones that stay keep their state. */
  private arrange(running = false): void {
    const before = this.stores;
    this.stores = this.settings.stores.map((l) => {
      const { id } = l;
      // Work that is still going on when it is removed ends where it began.
      let last = l;
      const config = () => (last = this.settings.stores.find((x) => x.id === id) ?? last);
      return before.find((x) => x.id === id) ?? new Store(this.app, () => this.settings, config, id);
    });
    for (const store of this.stores) {
      store.changed();
      if (this.syncs.has(store.id)) continue;
      const sync = new Sync(this.app, this, store);
      this.syncs.set(store.id, sync);
      if (running) sync.attach();
    }
    for (const [id, sync] of this.syncs) {
      if (this.storeById(id)) continue;
      sync.forget();
      this.syncs.delete(id);
    }
    this.sync = this.syncs.get(MAIN) as Sync;
    if (running) this.sync.storesChanged();
  }

  /** Changes a store. If it gets another folder, everything in it moves along. Returns how many notes moved. */
  async change(next: StoreConfig): Promise<number> {
    const store = this.storeById(next.id);
    const { stores } = this.settings;
    const old = store?.folder ?? next.folder;
    const save = () => this.save({ stores: stores.map((l) => (l.id === next.id ? next : l)) });
    if (!store || old === next.folder) {
      await save();
      return 0;
    }
    checkFolder(next.folder, stores.filter((l) => l.id !== next.id));
    // Other devices must not take a half moved store for one that lost its notes.
    const sync = this.syncs.get(next.id);
    sync?.flush();
    sync?.detach();
    try {
      await save();
      return await store.moveFrom(old);
    } finally {
      store.changed();
      sync?.attach();
    }
  }

  /** Moves notes that no store has into this one. */
  async gather(store: Store, folder: string): Promise<void> {
    const sync = this.syncs.get(store.id);
    sync?.flush();
    sync?.detach();
    try {
      const n = await store.moveFrom(folder);
      new Notice(t`Moved ${n} note${n === 1 ? "" : "s"} to ${store.name}`);
    } catch (e) {
      console.error("Store Inventory: could not move everything", folder, e);
      new Notice(t`Couldn't move everything: ${(e as Error).message}`);
    } finally {
      store.changed();
      sync?.attach();
    }
  }

  /** Goes back to a folder with notes, for a store that has none. */
  async useFolder(store: Store, folder: string): Promise<void> {
    const config = this.settings.stores.find((l) => l.id === store.id);
    try {
      if (config) await this.change({ ...config, folder });
      new Notice(t`“${store.name}” is in ${folder} now`);
    } catch (e) {
      new Notice((e as Error).message);
    }
    await this.openStore(store);
  }

  /** Its folder, or one around it, was renamed in Obsidian. */
  private async follow(before: string, now: string): Promise<void> {
    for (const store of this.stores) {
      const old = store.folder;
      if (old !== before && !old.startsWith(`${before}/`)) continue;
      const folder = now + old.slice(before.length);
      await this.save({ stores: this.settings.stores.map((l) => (l.id === store.id ? { ...l, folder } : l)) });
      const files = this.app.vault.getFiles().filter((f) => store.contains(f));
      await store.settle(old, new Map(files.map((f) => [old + f.path.slice(folder.length), f.path])));
      store.changed();
      for (const f of files) if (store.owns(f)) this.syncs.get(store.id)?.itemChanged(f);
    }
  }

  /** Folders that look like a store but belong to none, because one was moved or removed. */
  strays(): { folder: string; count: number }[] {
    const all = new Map<string, number>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (this.stores.some((l) => l.contains(file))) continue;
      const [, folder] = file.path.match(/^(.+)\/[^/]+\/[^/]+$/) ?? [];
      if (folder && this.app.metadataCache.getFileCache(file)?.frontmatter?.type === ITEM) all.set(folder, (all.get(folder) ?? 0) + 1);
    }
    return [...all].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count);
  }

  /** The store in use: what was looked at or chosen last on this device. */
  get store(): Store {
    return this.storeById(this.app.loadLocalStorage("stinv-store") as string) ?? this.stores[0];
  }
  choose(id: string): void {
    if (id === this.store.id || !this.storeById(id)) return;
    this.app.saveLocalStorage("stinv-store", id);
    this.sync.trigger("change");
  }
  storeById(id: string): Store | undefined {
    return this.stores.find((l) => l.id === id);
  }
  private owner(file: TFile): Store | undefined {
    return this.stores.find((l) => l.owns(file));
  }
  storeOf(file: TFile): Store {
    return this.owner(file) ?? this.store;
  }

  /** Opens the window with its name, folder and what it is for. */
  changeStore(store: Store): void {
    const config = this.settings.stores.find((l) => l.id === store.id);
    if (config) new StoreModal(this, config).open();
  }

  newStore(): void {
    new StoreModal(this, null, () => void this.openStore()).open();
  }

  syncNow(): void {
    if (this.sync.ready.length) for (const sync of this.syncs.values()) sync.ready.length && sync.syncNow();
    else this.sync.syncNow(); // says what is missing
  }

  private tidy(): void {
    document.body.toggleClass("stinv-tidy-pages", this.settings.tidyPages);
  }

  private addNoteCommand(id: string, name: string, run: (file: TFile) => void): void {
    this.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const store = file && this.owner(file);
        if (!store || store.props(file)?.type !== ITEM) return false;
        if (!checking) run(file);
        return true;
      },
    });
  }

  async openStore(store = this.store): Promise<void> {
    this.choose(store.id);
    await store.setUp();
    const file = this.app.vault.getFileByPath(store.basePath);
    if (!file) return;
    const open = this.app.workspace.getLeavesOfType("bases").find((l) => l.getViewState().state?.file === file.path); // also tabs that aren't loaded yet
    if (open) await this.app.workspace.revealLeaf(open);
    else await this.app.workspace.getLeaf(this.app.workspace.getActiveFile() ? "tab" : false).openFile(file);
  }

  async openItem(file: TFile, where: PaneType | boolean = false): Promise<void> {
    // Reading view shows the card; editing is one tap away.
    const { workspace } = this.app;
    const leaf = workspace.getLeaf(where);
    await leaf.openFile(file, { active: true, state: { mode: "preview" } });
    // From the hub it opens in another tab, which may be hidden.
    await workspace.revealLeaf(leaf);
  }

  /** Only one at a time: the camera can't be shared. */
  openScanner(selling?: Selling, reading?: Reading): void {
    this.scanner?.close();
    this.scanner = new ScanModal(this, selling, reading);
    this.scanner.open();
  }
  closeScanner(): void {
    this.scanner?.close();
  }

  /** What this device is called on its orders. LAN Link knows the name that the user gave it. */
  get deviceName(): string {
    const link = (this.app as unknown as { plugins: { plugins: Record<string, { deviceName?: unknown } | undefined> } }).plugins.plugins["lan-link"];
    if (typeof link?.deviceName === "string" && link.deviceName) return link.deviceName;
    return Platform.isTablet ? t("Tablet") : Platform.isMobile ? t("Phone") : t("Computer");
  }

  /** A new order with this in it, or one to change. */
  openOrder(file?: TFile, store = file ? this.storeOf(file) : this.store): void {
    this.choose(store.id);
    this.order?.close();
    this.order = new OrderModal(this, store, file);
    this.order.open();
  }

  /** Asked for by another device. It may have a store that isn't here yet. */
  takeOrders(offer: Offer, from: string): void {
    const store = this.storeById(offer.id);
    if (store) return this.openOrder(undefined, store);
    new Notice(t`Add “${offer.name}” to take orders for ${from}`);
    new StoreModal(this, null, () => {
      const added = this.storeById(offer.id);
      if (added) this.openOrder(undefined, added);
    }, offer).open();
  }

  openOrders(): Promise<void> {
    return this.openTab(ORDERS);
  }

  openFind(duplicates = false): void {
    new FindModal(this, duplicates).open();
  }

  /** `shown` is what the tiles show, if it was opened from there. */
  openExport(shown?: TFile[]): void {
    new ExportModal(this, shown).open();
  }

  openImport(): void {
    new ImportModal(this).open();
  }

  /** `then` comes after it, such as the next scan. */
  openForm(from: TFile | ItemData, then?: () => void): void {
    this.form = new FormModal(this, from, then);
    this.form.open();
  }
  get adding(): boolean {
    return !!this.form?.contentEl.isConnected;
  }

  get hubOpen(): boolean {
    return this.app.workspace.getLeavesOfType(HUB).length > 0;
  }

  openHub(): Promise<void> {
    return this.openTab(HUB);
  }
  private async openTab(type: string): Promise<void> {
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf(workspace.getActiveFile() ? "tab" : false);
    if (leaf.view.getViewType() !== type) await leaf.setViewState({ type, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** Shows what was just added. For a scan that a hub was waiting for, the hub stays in view, and with more to come the scanner does. */
  async added(file: TFile, code?: string, more = false): Promise<void> {
    if (code) this.sync.solve(code, file);
    if (more) new Notice(t`Added ${this.storeOf(file).title(file)}`);
    else if (!code || !this.hubOpen) await this.openItem(file);
  }
}

class TemplateModal extends FuzzySuggestModal<string> {
  constructor(plugin: StorePlugin, private done: (name: string) => void, private store: Store) {
    super(plugin.app);
    this.setPlaceholder(t("Adds the template's missing sections. Nothing you wrote is changed."));
  }
  getItems(): string[] {
    return this.store.templateNames();
  }
  getItemText(name: string): string {
    return name;
  }
  onChooseItem(name: string): void {
    this.done(name);
  }
}
