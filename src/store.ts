import { App, getFrontMatterInfo, normalizePath, TAbstractFile, TFile, TFolder } from "obsidian";
import { fold } from "./codes";
import { columnLabel, type Entry } from "./export";
import { request } from "./http";
import { bodyFor, changesFor, Clash, Incoming, putUnder, toItem } from "./import";
import { barcodeOf, Goods, goodsIn, idOf, ITEM, ItemData, itemProps, numberIn, readItem, textIn } from "./item";
import { Label, labelProps } from "./labels";
import { lookUp } from "./lookup";
import { tidy } from "./money";
import { Order, ORDER, orderProps, parseRate, readOrder, soldIn, STATES } from "./order";
import type { Settings } from "./settings-data";
import { MAIN, readTerms, StoreConfig, Terms } from "./stores";
import { Index, ItemRecord, Props, safeName, same, stampOf } from "./sync-core";
import { applyTemplate, BLOCK, joinNote, render, splitNote, starter, STARTERS } from "./template";
import { categoryKey, type Rate, rateFor } from "./vat";
import { inEnglish, inLanguage, t } from "./words";

export type AddState = "added" | "exists" | "missing" | "failed";
/** What happened to one item from a file. */
export interface BringResult {
  state: "added" | "changed" | "same" | "missing" | "failed";
  file?: TFile;
  title: string;
}
export interface AddResult {
  state: AddState;
  /** How many there are now, if this one was counted. */
  stock?: number;
  title?: string;
  file?: TFile;
}
/** What a form says about the stock and the prices. null removes a price, so that the store's own counts again. */
export type GoodsChange = { [K in "sell" | "buy" | "vat" | "stock" | "low"]?: number | null };
/** An image, or the web address of one. */
export type Picture = ArrayBuffer | string;

interface Facts {
  id: string | null;
  title: string;
  codes: string[];
}

/** Travels in place of a photo's path, because the other device may use another folder. */
const PHOTO = "stinv-photo:";
type Folder = "Items" | "Orders" | "Photos" | "Templates" | "Exports";

const PRICES = [["sell", "sellPrice"], ["buy", "buyPrice"], ["vat", "vat"], ["low", "minStock"]] as const;

export class Store {
  /** The id of an item or order to its note. Rebuilt when asked for after something changed. */
  private index: Map<string, TFile> | null = null;
  /** The items by name, and by barcode and stock code. */
  private titles = new Map<string, TFile[]>();
  private codes = new Map<string, TFile>();
  /** Obsidian makes new properties when a note changes, so what was worked out from them stays true. */
  private known = new WeakMap<Props, Facts>();
  /** Notes are made one at a time: two devices or scanners can bring the same one at once. */
  private making: Promise<unknown> = Promise.resolve();
  private busy = 0;
  private line: (() => void)[] = [];
  private adding = new Map<string, Promise<AddResult>>();
  /** Notes just written, which Obsidian hasn't read the properties of yet. */
  private recent = new Map<string, { file: TFile; props: Props }>();
  /** Notes that just got another id, which Obsidian still knows by the old one. */
  private renamed = new Map<TFile, { old: string; id: string }>();
  private sold: Map<string, number> | null = null;
  private counting = 0;

  constructor(private app: App, private settings: () => Settings, private config: () => StoreConfig = () => settings().stores[0], readonly id = MAIN) {}

  get name(): string {
    return this.config().name;
  }
  get syncs(): boolean {
    return this.config().sync;
  }
  get terms(): Terms {
    return readTerms(this.config());
  }
  get currency(): string | undefined {
    return this.config().currency;
  }
  /** The rate of an item, and where it comes from. */
  rateOf(props: Props): Rate {
    return rateFor(this.config(), textIn(props.category), parseRate(props.vat));
  }
  /** Whether an item without a rate is missing one. */
  get usesVat(): boolean {
    const { vat, rates } = this.config();
    return vat !== undefined || !!rates?.length || this.entries().some((e) => parseRate(e.props.vat) !== undefined);
  }
  /** Categories that have a rate, but no items. Most likely they were renamed. */
  get lostRates(): string[] {
    const used = new Set(this.valuesOf("category").map(categoryKey));
    return (this.config().rates ?? []).flatMap((r) => (used.has(categoryKey(r.category)) ? [] : [r.category]));
  }
  get vatIncluded(): boolean {
    return this.config().vatOnTop !== true;
  }
  /** The number to warn at that a new item gets. */
  get low(): number | undefined {
    return this.config().low;
  }
  /** The template that new notes get. */
  get template(): string {
    const [names, chosen] = [this.templateNames(), this.config().template];
    return names.includes(chosen) ? chosen : names.includes(this.said("Item")) ? this.said("Item") : names[0];
  }

  /** Folders and files keep the language that the store was made in. */
  private said(name: string): string {
    return inLanguage(this.config().names, () => t(name));
  }
  private dir(name: Folder): string {
    return `${this.folder}/${this.said(name)}`;
  }
  get folder(): string {
    return normalizePath(this.config().folder);
  }
  get basePath(): string {
    return `${this.folder}/${this.folder.split("/").pop()}.base`;
  }
  get ordersPath(): string {
    return `${this.folder}/${this.said("Orders")}.base`;
  }

  changed(): void {
    this.index = null;
    this.sold = null;
    window.clearTimeout(this.counting);
    this.counting = window.setTimeout(() => void this.recount().catch((e) => console.error("Store Inventory: could not count the stock of", this.name, e)), 600);
  }
  stop(): void {
    window.clearTimeout(this.counting);
  }

  /** Every item and order by its id. */
  notes(): Map<string, TFile> {
    if (this.index) return this.index;
    const index = new Map<string, TFile>();
    this.titles.clear();
    this.codes.clear();
    const put = (id: string, file: TFile, facts: Facts) => {
      index.set(id, file);
      if (facts.title) this.titles.set(facts.title, [...(this.titles.get(facts.title) ?? []), file]);
      for (const code of facts.codes) if (!this.codes.has(code)) this.codes.set(code, file);
    };
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!this.owns(file)) continue;
      const props = this.props(file);
      if (!props) continue;
      const facts = this.factsOf(props);
      const known = facts.id;
      const change = this.renamed.get(file);
      if (change && known !== change.old) this.renamed.delete(file);
      const id = change && known === change.old ? change.id : known;
      if (id && !index.has(id)) put(id, file, facts);
    }
    for (const [id, { file, props }] of this.recent) {
      if (this.props(file) || this.app.vault.getFileByPath(file.path) !== file) this.recent.delete(id);
      else if (!index.has(id)) put(id, file, this.factsOf(props));
    }
    return (this.index = index);
  }

  private factsOf(props: Props): Facts {
    let facts = this.known.get(props);
    if (!facts) {
      const item = props.type === ITEM;
      facts = { id: idOf(props), title: item ? fold(String(props.title ?? "")) : "", codes: item ? [barcodeOf(props), textIn(props.sku)].flatMap((c) => c?.toLowerCase() ?? []) : [] };
      this.known.set(props, facts);
    }
    return facts;
  }

  // Selling

  /** Every order here, the latest first. */
  orders(): { file: TFile; order: Order }[] {
    const fresh = new Map([...this.recent.values()].map((r) => [r.file, r.props]));
    return [...this.notes().values()]
      .flatMap((file) => {
        const order = readOrder(this.props(file) ?? fresh.get(file));
        return order ? [{ file, order }] : [];
      })
      .sort((a, b) => b.order.at - a.order.at);
  }

  /** How many of it were sold, also under a code that it had before. */
  soldOf(props: Props): number {
    this.sold ??= soldIn(this.orders().map((o) => o.order));
    const ids = new Set([idOf(props), props.itemId, barcodeOf(props), ...[props.soldAs].flat()]);
    let n = 0;
    for (const id of ids) if (typeof id === "string") n += this.sold.get(id) ?? 0;
    return tidy(n);
  }

  goodsOf(props: Props): Goods {
    return goodsIn(props, this.soldOf(props), this.rateOf(props).vat);
  }

  /** Changes what an item costs or how many there are. */
  async saveGoods(file: TFile, change: GoodsChange): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => this.putGoods(fm, change));
  }
  private putGoods(props: Props, change: GoodsChange): void {
    for (const [k, key] of PRICES) {
      if (change[k] === null) delete props[key];
      else if (change[k] !== undefined) props[key] = change[k];
    }
    if (typeof change.stock === "number") {
      props.received = tidy(change.stock + this.soldOf(props));
      props.stock = tidy(change.stock);
    }
  }

  /** `text` is a note to write in a new one. */
  async saveOrder(order: Order, file?: TFile, text = ""): Promise<TFile> {
    if (file) {
      await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
        const next = orderProps(order, fm);
        for (const k of Object.keys(fm)) if (!(k in next)) delete fm[k];
        Object.assign(fm, next);
      });
      return file;
    }
    const props = orderProps(order);
    const { made, old } = await this.make(() => this.notes().get(order.id), "Orders", String(props.title), joinNote(props, `\`\`\`${BLOCK}\n\`\`\`\n\n${text ? `${text}\n` : ""}`));
    return (made ?? old) as TFile;
  }

  /**
   * Writes on every item how many are left, so that tables can show it. Every device counts by itself, and it isn't
   * synced: what came in and what was sold are, so two devices that sell at once never disagree.
   */
  private async recount(): Promise<void> {
    for (const { path, props } of this.entries()) {
      const { stock } = this.goodsOf(props);
      if (props.stock === stock && props.received !== undefined) continue;
      const file = this.app.vault.getFileByPath(path);
      // Nobody changed this note, so it must not seem newer than on another device.
      if (file) await this.rewrite(file, (p) => {
        const { received, stock } = this.goodsOf(p);
        return { ...p, received, stock };
      });
    }
  }
  private async rewrite(file: TFile, change: (props: Props) => Props): Promise<void> {
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const next = change(props);
      return JSON.stringify(next) === JSON.stringify(props) ? note : joinNote(next, body);
    }, { mtime: file.stat.mtime + 1 });
  }

  /** Also its tables and its templates. */
  contains(file: TAbstractFile): boolean {
    return file.path.startsWith(`${this.folder}/`);
  }

  // Moving to another folder

  /** Brings everything along from the folder this store had before. Returns how many notes moved. Nothing is overwritten. */
  async moveFrom(old: string): Promise<number> {
    const { vault } = this.app;
    const now = this.folder;
    const root = vault.getAbstractFileByPath(old);
    if (old === now) return 0;
    if (!(root instanceof TFolder)) {
      await this.repair(old);
      return 0;
    }
    const inside = (dir: string) => (f: TAbstractFile) => f.path.startsWith(`${dir}/`);
    const files = vault.getAllLoadedFiles().filter((f): f is TFile => f instanceof TFile && inside(old)(f) && !(inside(now)(f) && inside(old)({ path: `${now}/` } as TAbstractFile)));
    const notes = files.filter((f) => idOf(this.props(f)) && !f.path.startsWith(`${old}/${this.said("Templates")}/`)).length;
    const from = new Map(files.map((f) => [f, f.path]));
    if (!vault.getAbstractFileByPath(now) && !inside(old)({ path: now } as TAbstractFile)) {
      if (now.includes("/")) await this.ensureFolder(now.slice(0, now.lastIndexOf("/")));
      await vault.rename(root, now);
    } else {
      const starters = new Set([...inEach(() => [...STARTERS.map(starter), itemsBase(old), itemsBase(now), ordersBase(old), ordersBase(now)]).flat()]);
      const isStarter = async (f: TFile) => ["md", "base"].includes(f.extension) && starters.has(await vault.read(f));
      const tables = async (f: TFile) => (await vault.read(f)).split(`inFolder(${JSON.stringify(old)})`).join(`inFolder(${JSON.stringify(now)})`);
      const sameTables = async (a: TFile, b: TFile) => a.extension === "base" && b.extension === "base" && (await tables(a)) === (await tables(b));
      for (const file of files) {
        // Its main table is called after the folder.
        let to = file.path === `${old}/${old.split("/").pop()}.base` ? this.basePath : `${now}${file.path.slice(old.length)}`;
        const plain = to.slice(0, -file.extension.length - 1);
        const there = vault.getFileByPath(to);
        if (there) {
          // Made by this plugin and never changed: the other one counts.
          if ((await isStarter(file)) || (await sameTables(file, there))) {
            await this.app.fileManager.trashFile(file);
            from.delete(file);
            continue;
          }
          if (await isStarter(there)) await this.app.fileManager.trashFile(there);
          else for (let n = 2; await vault.adapter.exists(to); n++) to = `${plain} ${n}.${file.extension}`;
        }
        await this.ensureFolder(to.slice(0, to.lastIndexOf("/")));
        await vault.rename(file, to);
      }
      await this.dropEmpty(old).catch((e) => console.error("Store Inventory: could not tidy up", old, e));
    }
    await this.settle(old, new Map([...from].map(([f, path]) => [path, f.path])));
    await this.repair(old);
    this.changed();
    return notes;
  }

  /** The tables still look in the folder they were made for, if that was renamed while this plugin wasn't running. */
  private async repair(before: string): Promise<void> {
    const { vault } = this.app;
    const base = vault.getFileByPath(this.basePath) ?? vault.getFileByPath(`${this.folder}/${before.split("/").pop()}.base`);
    const old = base && (await vault.read(base)).match(/inFolder\("([^"]+)"\)/)?.[1];
    if (!old || old === this.folder) return;
    const here = vault.getAllLoadedFiles().filter((f) => f instanceof TFile && this.contains(f));
    await this.settle(old, new Map(vault.getAbstractFileByPath(old) ? [] : here.map((f) => [old + f.path.slice(this.folder.length), f.path])));
  }

  /** Makes the tables and the links fit after files moved here, from old paths to new ones. */
  async settle(old: string, moved: Map<string, string>): Promise<void> {
    const { vault, metadataCache } = this.app;
    const base = vault.getFileByPath(`${this.folder}/${old.split("/").pop()}.base`);
    if (base && base.path !== this.basePath && !vault.getFileByPath(this.basePath)) await vault.rename(base, this.basePath);
    for (const f of vault.getAllLoadedFiles()) {
      if (f instanceof TFile && f.extension === "base" && this.contains(f)) await vault.process(f, (s) => s.split(`inFolder(${JSON.stringify(old)})`).join(`inFolder(${JSON.stringify(this.folder)})`));
    }
    const there = (path: string) => !!(vault.getFileByPath(path) ?? vault.getFileByPath(`${path}.md`));
    const target = (link: string) => {
      const known = moved.get(link) ?? moved.get(`${link}.md`)?.slice(0, -3);
      if (known || !link.startsWith(`${old}/`)) return known;
      // From an earlier move that left the links behind.
      const here = this.folder + link.slice(old.length);
      return !there(link) && there(here) ? here : undefined;
    };
    const linking = vault.getMarkdownFiles().filter((f) => this.contains(f) || Object.keys(metadataCache.resolvedLinks[f.path] ?? {}).some((path) => moved.has(path)));
    for (const f of linking) {
      await vault.process(f, (s) =>
        s.replace(/(\[\[)([^\]|#\n]+)/g, (all, open: string, link: string) => (target(link) ? open + (target(link) as string) : all))
          .replace(/(\]\(<?)([^)>#\s]+)/g, (all, open: string, link: string) => {
            const to = target(safeDecode(link));
            return to ? open + encodeURI(to) : all;
          })
      );
    }
  }

  private async isEmpty(path: string): Promise<boolean> {
    const { files, folders } = await this.app.vault.adapter.list(path);
    if (files.length) return false;
    for (const f of folders) if (!(await this.isEmpty(f))) return false;
    return true;
  }
  /** Moves folders without any file in them to the trash. */
  private async dropEmpty(path: string): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(path);
    if (!(folder instanceof TFolder)) return;
    if (await this.isEmpty(path)) {
      await this.app.fileManager.trashFile(folder);
      return;
    }
    for (const f of (await this.app.vault.adapter.list(path)).folders) await this.dropEmpty(f);
  }

  owns(file: TAbstractFile): boolean {
    return this.contains(file) && !file.path.startsWith(`${this.dir("Templates")}/`);
  }

  props(file: TFile): Props | undefined {
    return this.app.metadataCache.getFileCache(file)?.frontmatter;
  }

  /** By barcode, or by the store's own code for it. */
  byCode(code: string | undefined): TFile | undefined {
    if (!code) return undefined;
    const file = this.notes().get(code);
    return file ?? this.codes.get(code.toLowerCase());
  }

  find(item: ItemData): TFile | undefined {
    const known = this.byCode(item.barcode) ?? this.byCode(item.sku);
    if (known) return known;
    this.notes();
    const name = fold(item.title ?? "");
    return name ? this.titles.get(name)?.find((f) => {
      const p = this.props(f) ?? [...this.recent.values()].find((r) => r.file === f)?.props;
      if (!p) return false;
      // Things with the same name are different ones if something else tells them apart.
      const differs = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && fold(a) !== fold(b);
      return !differs(item.barcode, barcodeOf(p)) && !differs(item.sku, textIn(p.sku)) && !differs(item.brand, textIn(p.brand)) && !differs(item.unit, textIn(p.unit));
    }) : undefined;
  }

  /**
   * What a scan does: something that is there gets one more, or only the labels such as the shelf it stands on. The
   * name of something new is looked up, if the user wants that. Without one it is "missing", and has to be typed.
   */
  async addCode(code: string, labels: Label[] = [], another = this.settings().countScans, lookItUp = this.settings().lookUp): Promise<AddResult> {
    // Two scanners may read the same thing while the first one is still looked up.
    const second = this.adding.has(code);
    const result = await this.lookUp(code, lookItUp);
    if (another && result.file && (second || result.state === "exists")) {
      return { ...result, state: "exists", stock: await this.addMore(result.file, 1, labels) };
    }
    if (result.file) await this.label(result.file, labels).catch((e) => console.error("Store Inventory: could not label", code, e));
    return result;
  }

  /** Counts more of it, or fewer. Returns how many there are. */
  async addMore(file: TFile, by = 1, labels: Label[] = []): Promise<number> {
    let n = 0;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      n = tidy(this.goodsOf(fm).stock + by);
      this.putGoods(fm, { stock: n });
      Object.assign(fm, labelProps(labels));
    });
    return n;
  }

  async label(file: TFile, labels: Label[]): Promise<void> {
    const props = labelProps(labels);
    if (!Object.keys(props).length) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => void Object.assign(fm, props));
  }

  /** Two quick scans of one thing share the same work. */
  private lookUp(code: string, lookItUp: boolean): Promise<AddResult> {
    const running = this.adding.get(code);
    if (running) return running;
    const work = this.turn(() => this.addNew(code, lookItUp))
      .catch((e): AddResult => {
        console.error("Store Inventory: could not add", code, e);
        return { state: "failed" };
      })
      .finally(() => this.adding.delete(code));
    this.adding.set(code, work);
    return work;
  }

  /** Several scanners can be fast, and sources refuse to answer when asked too much at once. */
  private async turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= 3) await new Promise<void>((go) => this.line.push(go));
    else this.busy++;
    try {
      return await work();
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.busy--;
    }
  }

  private async addNew(code: string, lookItUp: boolean): Promise<AddResult> {
    const have = this.byCode(code);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    if (!lookItUp) return { state: "missing" };
    const item = await lookUp(code);
    return item ? this.add(item, { goods: { stock: 1 } }) : { state: "missing" };
  }

  /** Adds something from a file, or completes what is there already. */
  async bring(incoming: Incoming, how: Clash, lookItUp: boolean): Promise<BringResult> {
    const own = toItem(incoming);
    const title = own.title ?? own.barcode ?? "";
    const have = this.findIncoming(incoming);
    if (have) return this.complete(have, incoming, how);
    let item = own;
    if (own.barcode && lookItUp) {
      const code = own.barcode;
      const known = await this.turn(() => lookUp(code)).catch(() => undefined);
      if (known === undefined && !own.title) return { state: "failed", title };
      // The file's own details count more.
      if (known) item = { ...known, ...own, photos: [...(own.photos ?? []), ...(known.photos ?? [])] };
    }
    if (!item.title) return { state: "missing", title };
    const { state, file } = await this.add(item, { image: incoming.picture?.slice().buffer as ArrayBuffer | undefined, incoming });
    // It came twice, or another device brought it in the meantime.
    if (state === "exists" && file) return this.complete(file, incoming, how);
    return { state: "added", file, title: item.title };
  }

  findIncoming(incoming: Incoming): TFile | undefined {
    const id = incoming.props.itemId;
    return (typeof id === "string" ? this.notes().get(id) : undefined) ?? this.find(toItem(incoming));
  }

  private async complete(file: TFile, incoming: Incoming, how: Clash): Promise<BringResult> {
    const title = this.title(file);
    const count = numberIn(incoming.props.received);
    if (how === "skip" || (how === "count" && !count)) return { state: "same", file, title };
    if (how === "count") {
      await this.addMore(file, count);
      return { state: "changed", file, title };
    }
    const before = await this.app.vault.read(file);
    const picture = incoming.picture && (how === "update" || !splitNote(before).props.photo) ? await this.saveImage(incoming.picture.slice().buffer as ArrayBuffer, title) : undefined;
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const { received, ...found } = changesFor(props, incoming, how);
      const next: Props = { ...props, ...found, ...(picture ? { photo: picture } : {}) };
      // A list says how many there are now.
      if (typeof received === "number" && received !== this.goodsOf(props).stock) this.putGoods(next, { stock: received });
      const text = putUnder(body, "Notes", incoming.notes);
      return JSON.stringify(next) !== JSON.stringify(props) || text !== body ? joinNote(next, text) : note;
    });
    return { state: (await this.app.vault.read(file)) === before ? "same" : "changed", file, title };
  }

  /** `image` is a photo the user chose, and `incoming` has what a file says about it besides. */
  async add(item: ItemData, more: { template?: string; image?: Picture; incoming?: Incoming; goods?: GoodsChange } = {}): Promise<AddResult> {
    const { template, image, incoming, goods } = more;
    const have = this.find(item);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    const own = item.barcode ? undefined : typeof incoming?.props.itemId === "string" ? incoming.props.itemId : crypto.randomUUID();
    const photo = image ? await this.saveImage(image, item.title ?? "") : await this.savePhoto(item, own);
    const { props: rendered, body } = splitNote(render(await this.readTemplate(template ?? this.template), item, photo));
    const props: Props = { ...rendered, ...incoming?.props, type: ITEM, ...(own ? { itemId: own } : {}) };
    this.putGoods(props, { stock: numberIn(props.received) ?? 0, ...(props.minStock === undefined && this.low !== undefined ? { low: this.low } : {}), ...goods });
    const file = await this.make(() => this.find(item), "Items", item.title ?? "", joinNote(props, incoming ? bodyFor(incoming, body) : body), item.brand);
    if (file.old) return { state: "exists", file: file.old, title: this.title(file.old) };
    return { state: "added", file: file.made, title: item.title };
  }

  private make(existing: () => TFile | undefined, folder: Folder, title: string, note: string, more?: string): Promise<{ old?: TFile; made?: TFile }> {
    const work = this.making.then(async () => {
      await this.setUp();
      await this.ensureFolder(this.dir(folder));
      const old = existing();
      if (old) return { old };
      const made = await this.app.vault.create(this.freePath(folder, title, more), note);
      this.remember(splitNote(note).props, made);
      return { made };
    });
    this.making = work.catch(() => undefined);
    return work;
  }

  private remember(props: Props, file: TFile): void {
    const id = idOf(props);
    if (id) this.recent.set(id, { file, props });
    this.changed();
  }

  title(file: TFile): string {
    return textIn(this.props(file)?.title) ?? file.basename;
  }

  read(file: TFile): ItemData {
    return readItem(this.props(file) ?? {}, file.basename);
  }

  /** Every value that items have for a detail such as "category", the most used first. */
  valuesOf(key: string): string[] {
    const count = new Map<string, number>();
    for (const { props } of this.entries()) {
      const v = textIn(props[key]);
      if (v) count.set(v, (count.get(v) ?? 0) + 1);
    }
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
  }

  /** Writes details the user changed. Emptied ones are removed. A photo of null is removed too. */
  async edit(file: TFile, item: ItemData, image?: Picture | null, goods: GoodsChange = {}): Promise<void> {
    const photo = image ? await this.saveImage(image, item.title ?? "") : undefined;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const id = idOf(fm);
      for (const [k, v] of Object.entries(itemProps(item, photo))) {
        if (k === "type" || k === "added" || (k === "photo" && image === undefined) || (v !== undefined && String(fm[k]) === String(v))) continue;
        if (v === undefined || v === "") delete fm[k];
        else fm[k] = v;
      }
      if (!idOf(fm)?.length || idOf(fm)?.startsWith("t:")) fm.itemId = crypto.randomUUID();
      // Orders know it by the id it had.
      const after = idOf(fm);
      if (id && id !== after && id !== fm.itemId && soldIn(this.orders().map((o) => o.order)).has(id)) fm.soldAs = [...new Set([...[fm.soldAs].flat().filter((x) => typeof x === "string"), id])].filter((x) => x !== after);
      this.putGoods(fm, goods);
    });
  }

  // Templates

  private get starters(): [string, string][] {
    return STARTERS.map((name) => [this.said(name), inLanguage(this.config().names, () => starter(name))]);
  }

  templateNames(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(this.dir("Templates"));
    const own = folder instanceof TFolder ? folder.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") : [];
    return (own.length ? own.map((f) => f.basename) : this.starters.map(([name]) => name)).sort();
  }

  templateFile(name: string): TFile | null {
    return this.app.vault.getFileByPath(`${this.dir("Templates")}/${name}.md`);
  }

  private async readTemplate(name: string): Promise<string> {
    const file = this.templateFile(name);
    return file ? this.app.vault.read(file) : starter(inEnglish(name));
  }

  async useTemplate(file: TFile, name: string): Promise<void> {
    const photo = this.props(file)?.photo;
    const rendered = render(await this.readTemplate(name), this.read(file), typeof photo === "string" ? photo : undefined);
    await this.app.vault.process(file, (note) => applyTemplate(note, rendered));
  }

  // Files

  /** Creates the folders, starter templates and tables if they aren't there. */
  async setUp(): Promise<void> {
    const { vault } = this.app;
    const templates = this.dir("Templates");
    const fresh = !(await vault.adapter.exists(templates));
    await this.ensureFolder(templates);
    if (fresh) for (const [name, text] of this.starters) await this.createMissing(`${templates}/${name}.md`, () => vault.create(`${templates}/${name}.md`, text));
    const { names } = this.config();
    await this.createMissing(this.basePath, () => vault.create(this.basePath, inLanguage(names, () => itemsBase(this.folder))));
    await this.createMissing(this.ordersPath, () => vault.create(this.ordersPath, inLanguage(names, () => ordersBase(this.folder))));
  }

  private async ensureFolder(path: string): Promise<void> {
    let at = "";
    for (const part of path.split("/")) {
      at = at ? `${at}/${part}` : part;
      const path = at;
      await this.createMissing(path, () => this.app.vault.createFolder(path));
    }
  }

  /** Something else may create it at the same moment, which is just as well. */
  private async createMissing(path: string, create: () => Promise<unknown>): Promise<void> {
    const { adapter } = this.app.vault;
    if (await adapter.exists(path)) return;
    await create().catch(async (e) => {
      if (!(await adapter.exists(path))) throw e;
    });
  }

  private freePath(folder: Folder, title: string, more?: string): string {
    const taken = new Set(this.app.vault.getAllLoadedFiles().map((f) => f.path.toLowerCase()));
    const name = safeName(title);
    const options = [name, ...(more ? [safeName(`${name} (${more})`)] : [])];
    for (let n = 2; ; n++) {
      for (const o of options.splice(0)) {
        const path = `${this.dir(folder)}/${o}.md`;
        if (!taken.has(path.toLowerCase())) return path;
      }
      options.push(`${name} ${n}`);
    }
  }

  /** `own` tells apart two things with the same name and no barcode. */
  private async savePhoto(item: ItemData, own = ""): Promise<string | undefined> {
    const urls = item.photos ?? [];
    if (!this.settings().savePhotos) return urls[0];
    let unreachable: string | undefined;
    for (const url of urls.slice(0, 5)) {
      try {
        const res = await request({ url }, 15_000);
        const ext = res.status < 400 ? imageType(res.arrayBuffer) : null;
        if (!ext) continue;
        return link(await this.writePhoto(`${shortName(item.title ?? "")} ${safeName(item.barcode ?? own.slice(0, 8))}.${ext}`, res.arrayBuffer));
      } catch {
        unreachable ??= url; // Try the next one.
      }
    }
    // Shown from the web instead, once there is a connection.
    return unreachable;
  }

  /** Saves a photo the user chose, always as a new file, so the other device can tell it from the old one. */
  private async saveImage(image: Picture, title: string): Promise<string> {
    if (typeof image === "string") return (await this.savePhoto({ title, photos: [image] }, crypto.randomUUID())) ?? image;
    return link(await this.writePhoto(`${shortName(title)} ${crypto.randomUUID().slice(0, 8)}.${imageType(image) ?? "jpg"}`, image));
  }

  /** Never replaces an image that is already there. */
  async writePhoto(name: string, data: ArrayBuffer): Promise<string> {
    const path = `${this.dir("Photos")}/${name}`;
    await this.ensureFolder(this.dir("Photos"));
    await this.createMissing(path, () => this.app.vault.createBinary(path, data));
    return path;
  }

  /** An address that can be shown, from a link or a web address. */
  photoSrc(file: TFile): string | null {
    const raw = this.props(file)?.photo;
    if (typeof raw !== "string" || !raw) return null;
    if (/^https:\/\//.test(raw)) return raw;
    const target = this.linked(raw, file);
    return target ? this.app.vault.getResourcePath(target) : null;
  }

  private linked(photo: string, from: TFile): TFile | null {
    const link = photo.replace(/^!?\[\[|\]\]$/g, "").split("|")[0];
    // By path first: Obsidian takes a moment to find links to a new file.
    return this.app.vault.getFileByPath(link) ?? this.app.metadataCache.getFirstLinkpathDest(link, from.path);
  }

  // Exporting

  /** Every item, also if two notes are about the same one. */
  entries(): Entry[] {
    return this.app.vault.getMarkdownFiles().flatMap((file): Entry[] => {
      const props = this.owns(file) ? this.props(file) : undefined;
      return props?.type === ITEM ? [{ path: file.path, name: file.basename, props }] : [];
    });
  }

  async textOf(path: string): Promise<{ content: string; text: string }> {
    const file = this.app.vault.getFileByPath(path);
    const content = file ? await this.app.vault.cachedRead(file) : "";
    // The card is only a picture of the properties.
    const text = content.slice(getFrontMatterInfo(content).contentStart).replace(new RegExp(`^\`\`\`${BLOCK}\\b[\\s\\S]*?^\`\`\`[ \\t]*$`, "gm"), "").trim();
    return { content, text };
  }

  async photoData(path: string): Promise<{ path: string; data: Uint8Array } | undefined> {
    const file = this.app.vault.getFileByPath(path);
    const raw = file && this.props(file)?.photo;
    const target = file && typeof raw === "string" && raw && !/^https?:/.test(raw) ? this.linked(raw, file) : null;
    return target ? { path: target.path, data: new Uint8Array(await this.app.vault.readBinary(target)) } : undefined;
  }

  /** Never replaces an earlier one. */
  async saveExport(title: string, extension: string, data: Uint8Array): Promise<TFile> {
    const folder = this.dir("Exports");
    await this.ensureFolder(folder);
    for (let n = 1; ; n++) {
      const path = `${folder}/${title}${n > 1 ? ` ${n}` : ""}.${extension}`;
      if (!(await this.app.vault.adapter.exists(path))) return this.app.vault.createBinary(path, data.slice().buffer as ArrayBuffer);
    }
  }

  // Syncing

  async record(id: string): Promise<ItemRecord | null> {
    const file = this.notes().get(id);
    return file ? this.toRecord(id, file, await this.app.vault.cachedRead(file)) : null;
  }

  private toRecord(id: string, file: TFile, note: string): ItemRecord {
    const { props, body } = splitNote(note);
    const photo = typeof props.photo === "string" ? props.photo.match(/^!?\[\[(.+?)(\|.*)?\]\]$/)?.[1] : undefined;
    const folder = `${this.dir("Photos")}/`;
    if (photo?.startsWith(folder)) props.photo = PHOTO + photo.slice(folder.length);
    if (props.type === ITEM) delete props.stock; // counted on each device
    return { id, name: file.basename, props, body, mtime: file.stat.mtime };
  }

  async stamps(): Promise<Index> {
    const out: Index = {};
    for (const id of this.notes().keys()) {
      const r = await this.record(id).catch(() => null); // A note with broken properties is left alone.
      if (r) out[id] = stampOf(r);
    }
    return out;
  }

  /**
   * Saves a synced note. `combine` gets the note as it is at that very moment, so nothing typed meanwhile is lost.
   * `was` is the id it had before, if it changed. Also returns the name of its photo, if that is missing here.
   */
  async save(theirs: ItemRecord, combine: (mine: ItemRecord) => ItemRecord, was?: string): Promise<{ saved: ItemRecord; changed: boolean; missing: string | null }> {
    const existing = () => this.notes().get(theirs.id) ?? (was ? this.notes().get(was) : undefined);
    const file = existing() ?? (await this.make(existing, theirs.props.type === ORDER ? "Orders" : "Items", theirs.name, joinNote(this.localProps(theirs.props), theirs.body))).old;
    let saved = theirs;
    let changed = true;
    if (file) {
      await this.app.vault.process(file, (note) => {
        const mine = this.toRecord(theirs.id, file, note);
        saved = combine(mine);
        // Each property may come from another side, but these all follow from the order itself.
        const order = readOrder(saved.props);
        if (order) saved = { ...saved, props: { ...orderProps(order, saved.props), data: saved.props.data } };
        changed = !same(stampOf(saved), stampOf(mine));
        const { stock } = splitNote(note).props;
        return changed ? joinNote({ ...this.localProps(saved.props), ...(stock !== undefined ? { stock } : {}) }, saved.body) : note;
      });
      const [old, id] = [idOf(this.props(file)), idOf(saved.props)];
      if (old && id && old !== id) this.renamed.set(file, { old, id });
    }
    this.changed();
    const photo = changed ? sentPhoto(saved.props) : null;
    return { saved, changed, missing: photo && !(await this.app.vault.adapter.exists(`${this.dir("Photos")}/${photo}`)) ? photo : null };
  }

  private localProps(props: Props): Props {
    const photo = sentPhoto(props);
    return photo ? { ...props, photo: link(`${this.dir("Photos")}/${photo}`) } : props;
  }

  /** Names of the photos that items have, but this device doesn't. */
  async missingPhotos(): Promise<string[]> {
    const folder = `${this.dir("Photos")}/`;
    const names = this.entries().flatMap(({ props }) => {
      const at = typeof props.photo === "string" ? props.photo.replace(/^!?\[\[|(\|.*)?\]\]$/g, "") : "";
      const name = at.startsWith(folder) ? photoName(at.slice(folder.length)) : null;
      return name && !this.app.vault.getFileByPath(folder + name) ? [name] : [];
    });
    return [...new Set(names)];
  }

  /** Whether a note is still there but can't be recognised, for example because its properties have a typing mistake. */
  unreadable(file: TFile): boolean {
    return this.app.vault.getFileByPath(file.path) === file && this.owns(file) && !idOf(this.props(file));
  }

  async trash(id: string): Promise<void> {
    const file = this.notes().get(id);
    if (file) await this.app.fileManager.trashFile(file);
    this.changed();
  }

  async readPhoto(name: string): Promise<ArrayBuffer | null> {
    const file = photoName(name) && this.app.vault.getFileByPath(`${this.dir("Photos")}/${name}`);
    return file ? this.app.vault.readBinary(file) : null;
  }
}

const link = (path: string) => `[[${path}]]`;
const shortName = (title: string) => safeName(title).slice(0, 60).trim();
const sentPhoto = (props: Props): string | null => (typeof props.photo === "string" && props.photo.startsWith(PHOTO) ? photoName(props.photo.slice(PHOTO.length)) : null);

/** Only a plain image file name, never a path. */
export const photoName = (s: unknown): string | null =>
  typeof s === "string" && /^[^\x00-\x1f\\/:*?"<>|#^[\].][^\x00-\x1f\\/:*?"<>|#^[\]]{0,150}\.(jpg|png|webp|gif)$/.test(s) ? s : null;

/** Looks at the data itself: some sites answer with a web page or a 1-pixel image instead of an error. */
export function imageType(data: ArrayBuffer): "jpg" | "png" | "webp" | "gif" | null {
  if (data.byteLength < 1000) return null;
  const b = new Uint8Array(data, 0, 12);
  const text = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (text.startsWith("\x89PNG")) return "png";
  if (text.startsWith("RIFF") && text.endsWith("WEBP")) return "webp";
  return text.startsWith("GIF8") ? "gif" : null;
}

/** What may have been made here, in every language it speaks. */
const inEach = <T>(make: () => T): T[] => (["en", "tr"] as const).map((l) => inLanguage(l, make));

const safeDecode = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

export const GRID = "store-inventory-items";
interface View {
  name: string;
  type?: string;
  filter?: string;
  group?: string;
  columns?: string[];
  sort: string;
  down?: boolean;
}
const viewText = ({ name, type = "table", filter, group, columns, sort, down }: View): string => `  - type: ${type}
    name: ${JSON.stringify(t(name))}
${filter ? `    filters:\n      and:\n        - ${JSON.stringify(filter)}\n` : ""}${group ? `    groupBy:\n      property: ${group}\n      direction: ASC\n` : ""}${columns ? `    order:\n${columns.map((c) => `      - ${c}\n`).join("")}` : ""}    sort:
      - property: ${sort}
        direction: ${down ? "DESC" : "ASC"}
`;
/** `names` are the ones that aren't simply the property's own. */
function base(folder: string, type: string, views: View[], names: Record<string, string>, formulas: Record<string, string> = {}): string {
  const ids = [...new Set(views.flatMap((v) => v.columns ?? []))];
  const rules = Object.entries(formulas);
  return `filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - note.type == "${type}"
${rules.length ? `formulas:\n${rules.map(([k, v]) => `  ${k}: ${JSON.stringify(v)}\n`).join("")}` : ""}properties:
${ids.map((id) => `  ${id}:\n    displayName: ${JSON.stringify(names[id] ? t(names[id]) : columnLabel(id.replace(/^note\./, "")))}\n`).join("")}views:
${views.map(viewText).join("")}`;
}

/** The stock is worked out from what came in and what was sold, so it is shown as a formula, which can't be typed over. */
const STOCK = { inStock: "note.stock" };
const TABLE = ["file.name", "formula.inStock", "note.minStock", "note.sellPrice", "note.buyPrice", "note.category", "note.brand", "note.supplier", "note.location", "note.barcode", "note.sku"];

/** The items as tiles, and as tables that Obsidian can sort, filter and edit. */
export const itemsBase = (folder: string): string =>
  base(folder, ITEM, [
    { name: "Items", type: GRID, sort: "note.title" },
    { name: "By category", type: GRID, group: "note.category", sort: "note.title" },
    { name: "Table", columns: TABLE, sort: "file.name" },
    { name: "To reorder", filter: "note.stock <= 0 || (!note.minStock.isEmpty() && note.stock <= note.minStock)", columns: ["file.name", "formula.inStock", "note.minStock", "note.supplier", "note.buyPrice", "note.barcode"], sort: "note.stock" },
  ], { "file.name": "Name", "formula.inStock": "In stock" }, STOCK);

const ORDERS = ["file.name", "note.date", "note.items", "note.total", "note.vat", "note.cash", "note.card", "note.transfer", "note.other", "note.due", "formula.state", "note.customer", "note.seller"];
export const ordersBase = (folder: string): string =>
  base(folder, ORDER, [
    { name: "Orders", columns: ORDERS, sort: "note.date", down: true },
    { name: "Not paid", filter: 'note.status == "unpaid"', columns: ORDERS, sort: "note.date", down: true },
  ], { "file.name": "Order", "note.items": "Sold||items", "note.vat": "VAT", "note.transfer": "Bank transfer", "note.due": "Not paid", "formula.state": "Status", "note.seller": "Sold on" }, {
    // The notes themselves have it in English, as devices in two languages can share them.
    state: STATES.reduceRight((rest, s) => `if(note.status == "${s}", ${JSON.stringify(t(s))}, ${rest})`, "note.status"),
  });
