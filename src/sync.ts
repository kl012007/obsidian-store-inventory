import { App, arrayBufferToBase64, base64ToArrayBuffer, Events, Notice, TFile } from "obsidian";
import { LanLinkClient, SyncBefore, SyncDevice } from "obsidian-lan-link/src/client";
import { toCode } from "./codes";
import { idOf } from "./item";
import { labelText, laterOf, Labels, NO_LABELS, readLabels } from "./labels";
import { followTerms, MAIN, Offer, readOffers } from "./stores";
import { AddResult, AddState, imageType, photoName, Store } from "./store";
import type StorePlugin from "./main";
import { readOrder, sumsOf } from "./order";
import { money, showCount, tidy } from "./money";
import { Base, ItemRecord, has, hash } from "./sync-core";
import { ItemStore, Saved, sumOf } from "./sync-store";
import { locale, t } from "./words";

type Message = Record<string, unknown>;
export type ScanResult = AddResult & { message?: string };

/** Something that was scanned, by another device or this one. */
export interface Scan {
  /** The scanner's own id, not LAN Link's. */
  by: string;
  code: string;
  at: number;
  state: "busy" | AddState;
  /** The id of the store it went to. */
  into: string;
  labels: Labels["list"];
  title?: string;
  path?: string;
  /** How many there are, if this scan counted one more. */
  stock?: number;
}

/** A barcode that another device asked for. `code` is there once that is over, and null if nothing was scanned. */
interface Read {
  k: string;
  by: string;
  code?: string | null;
}

const MAX_PHOTO = 3_000_000;
const MAX_SCANS = 1000;
const STATES: AddState[] = ["added", "exists", "missing", "failed"];
/** Orders that come in together, after a device was away, aren't said one by one. */
const FEW = 3;

/** In the place of a scanner's id: the labels that all of them get. */
export const SHARED = "";

/** One connected device. */
export class Peer {
  /** The id it gave itself. Null if this plugin isn't running there, or in a version that doesn't fit. */
  id: string | null = null;
  /** What stores it has. */
  stores: Offer[] = [];
  /** Someone here asked for this sync, so it says how it went. */
  asked = false;

  constructor(readonly link: string, public name: string) {}
}

/**
 * Keeps a store the same on every connected device, with LAN Link. Each store has a Sync of its own.
 * The one of the first store also lets devices be barcode scanners for another, into any store.
 * Triggers "change" when a device, a scan or a label changed.
 */
export class Sync extends Events {
  /** By LAN Link's id. */
  private peers = new Map<string, Peer>();
  /** Newest first. Filled on the device that scans are sent to. */
  scans: Scan[] = [];
  /** Names of devices that sent scans, also after they left. */
  readonly names = new Map<string, string>();
  me: string;
  private readonly notes: ItemStore;
  private readonly client: LanLinkClient<ItemRecord>;
  private counter = 0;
  private saving = 0;
  /** What each scanner writes on its scans, by its own id, this device included. */
  private labels: Record<string, Labels>;
  /** Scans without an answer yet. They are sent again after a lost connection. */
  private asked = new Map<string, { to: string; msg: Message; done: (r: ScanResult) => void }>();
  private said = new Set<string>();
  /** Answers to the last scans, in case one is asked for twice. */
  private answers = new Map<string, Promise<Message>>();
  /** Barcodes that forms here wait for, from the scanner of another device. Asked for again after a lost connection. */
  private reads = new Map<string, { to: string; done: (code: string | null) => void }>();
  /** The last barcode that another device asked for. */
  private reading: Read | null = null;

  constructor(private app: App, private plugin: StorePlugin, private store: Store = plugin.store) {
    super();
    // Kept outside the plugin's settings, because those get copied between devices along with a vault.
    this.me = (app.loadLocalStorage("stinv-device") as string | null) ?? crypto.randomUUID();
    app.saveLocalStorage("stinv-device", this.me);
    this.labels = {};
    for (const [id, x] of Object.entries((app.loadLocalStorage("stinv-labels") as object | null) ?? {})) {
      const labels = readLabels(x);
      if (labels) this.labels[id] = labels;
    }
    this.notes = new ItemStore(store, (all, from) => this.took(all, from.id));
    const sync = this;
    this.client = new LanLinkClient(plugin, this.key(plugin.manifest.id), {
      store: this.notes,
      partners: "all",
      get settings() {
        return sync.wanted;
      },
      before: () => this.before(),
      changed: () => this.update(),
      met: (d) => this.met(d),
      heard: (kind, data, d) => void this.heard(kind, data, d).catch((e) => console.error("Store Inventory: could not do", kind, e)),
      synced: (d, r) => this.done(d, r),
    });
  }

  private get wanted() {
    const { autoSync: auto, syncDeletions: deletions } = this.plugin.settings;
    return { on: this.store.syncs, auto, deletions };
  }
  /** After the settings changed. */
  configure(): void {
    this.client.sync?.configure(this.wanted);
  }
  /** Up to 1.1.0 this plugin synced by itself. What the devices agreed on then still counts. */
  private before(): SyncBefore {
    const read = <T>(name: string) => (this.app.loadLocalStorage(this.key(name)) as Record<string, T> | null) ?? {};
    const left = Object.entries(read<string>("stinv-left"));
    const partners: SyncBefore["partners"] = {};
    for (const [id, bases] of Object.entries(read<Record<string, Base>>("stinv-sync-base"))) {
      const base = Object.fromEntries(Object.entries(bases).map(([k, b]) => [k, { sum: sumOf(b.s), data: b }]));
      // The other device may still know it by its old id.
      for (const [k, to] of left) if (to && has(base, to) && !has(base, k)) base[k] = base[to];
      partners[`?/${id}`] = { name: "", last: 0, base };
    }
    const gone: NonNullable<SyncBefore["gone"]> = Object.fromEntries(Object.entries(read<{ at: number }>("stinv-deleted")).map(([k, { at }]) => [k, { at }]));
    for (const [k, to] of left) if (to) gone[k] ??= { at: Date.now(), to };
    return { device: this.me, partners, gone, out: left.filter(([, to]) => !to).map(([k]) => k) };
  }

  /** The one that also takes care of scanning. */
  private get isMain(): boolean {
    return this.store.id === MAIN;
  }
  private key(name: string): string {
    return this.isMain ? name : `${name}/${this.store.id}`;
  }
  /** Behind messages, when there are several stores. */
  private get inStore(): string {
    return this.plugin.stores.length > 1 ? ` · ${this.store.name}` : "";
  }

  /** After the store was removed here. What the other devices have stays. */
  forget(): void {
    this.detach();
    for (const name of ["stinv-sync-base", "stinv-deleted", "stinv-past", "stinv-left"]) this.app.saveLocalStorage(this.key(name), null);
  }

  /** "old" if LAN Link has to be updated. */
  get link(): "missing" | "off" | "old" | "ready" {
    return this.client.state;
  }
  /** Connected devices that run Store Inventory too. */
  get ready(): Peer[] {
    return [...this.peers.values()].filter((p) => p.id);
  }
  /** Connected devices where Store Inventory hasn't answered. */
  get silent(): Peer[] {
    return [...this.peers.values()].filter((p) => !p.id);
  }

  /** The device that scans are sent to, if one is chosen and connected. */
  get target(): Peer | null {
    const id = this.app.loadLocalStorage("stinv-scan-to") as string | null;
    return this.ready.find((p) => p.id === id) ?? null;
  }
  /** Name of the device that scans should go to, while it isn't connected. */
  get away(): string | null {
    const id = this.app.loadLocalStorage("stinv-scan-to") as string | null;
    return id && !this.target ? (this.names.get(id) ?? t("the other device")) : null;
  }
  sendScansTo(peer: Peer | null): void {
    this.app.saveLocalStorage("stinv-scan-to", peer?.id ?? null);
    if (peer) this.sendLabels(peer, this.me);
    this.trigger("change");
  }

  attach(): void {
    void this.notes.read(); // so that later changes and deletions are known
    this.client.start();
  }
  /** What happens until `attach` is synced after it. */
  detach(): void {
    this.client.stop();
    this.flush();
    this.update();
  }

  /** The connected devices, or whether Store Inventory is running there, may have changed. */
  private update(): void {
    const look = () => JSON.stringify([...this.peers.values()].map((p) => [p.link, p.name, p.id]));
    const before = look();
    const devices = this.client?.sync?.devices ?? [];
    for (const link of [...this.peers.keys()]) if (!devices.some((d) => d.id === link)) this.peers.delete(link);
    for (const d of devices) {
      const peer = this.peers.get(d.id) ?? new Peer(d.id, d.name);
      this.peers.set(d.id, peer);
      peer.name = d.name;
      peer.id = d.state === "old" || d.state === "newer" ? null : d.device || null;
      if (peer.id) this.names.set(peer.id, d.name);
    }
    const me = this.client?.sync?.device;
    if (me && me !== this.me) this.app.saveLocalStorage("stinv-device", (this.me = me));
    if (look() !== before) this.trigger("change");
  }

  open(): void {
    if (this.link === "ready") this.client.open();
    else if (this.link === "old") new Notice(t("Update LAN Link to version 1.0.0 or newer, on both devices."));
    else new Notice(t("Install and turn on LAN Link first, on both devices."));
  }

  private send(peer: Peer, kind: string, data: Message = {}): boolean {
    const { sync } = this.client;
    if (!sync || !peer.id) return false;
    void sync.tell(peer.link, kind, data).catch((e) => console.error("Store Inventory: could not send", kind, e));
    return true;
  }

  // Syncing

  syncNow(): void {
    if (!this.store.syncs) return;
    if (!this.ready.length) {
      const [other] = this.silent;
      if (other) new Notice(t`Store Inventory isn't running on ${other.name}.`);
      else this.open();
      return;
    }
    for (const peer of this.ready) peer.asked = true;
    this.client.sync?.syncNow();
  }

  /** Both have the same now, or as much as they can. */
  private done({ id }: SyncDevice, { received, removed, left }: { received: number; removed: number; left: number }): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    if (removed) new Notice(t`Moved ${removed} note${removed > 1 ? "s" : ""} to the trash, as on ${peer.name}${this.inStore}`);
    if (received) new Notice(t`Synced ${received} note${received > 1 ? "s" : ""} from ${peer.name}${this.inStore}`);
    else if (peer.asked && !left) new Notice(t`Up to date with ${peer.name}${this.inStore}`);
    if (peer.asked && left) new Notice(t`${left} note${left > 1 ? "s" : ""} couldn't be synced with ${peer.name}${this.inStore}. Store Inventory tries again later.`);
    peer.asked = false;
  }

  /** Notes from another device were saved. */
  private took(all: Saved[], link: string): void {
    const peer = this.peers.get(link);
    const { sync } = this.plugin;
    const orders = all.filter((s) => s.fresh && readOrder(s.note.props)).length;
    for (const { file, note, fresh, missing } of all) {
      if (peer) if (missing) this.send(peer, "photo?", { name: missing });
      if (peer && fresh && orders <= FEW) this.sayOrder(peer, note);
      // Added on the scanner after nothing knew it here.
      if (sync.scans.some((x) => x.code === note.id && x.into === this.store.id && !x.path && x.state !== "busy")) sync.solve(note.id, file, this.store.id);
    }
  }

  /** An order that was just taken on another device. */
  private sayOrder(peer: Peer, note: ItemRecord): void {
    const order = readOrder(note.props);
    if (!order || order.cancelled || Date.now() - order.at > 120_000 || this.said.has(note.id)) return;
    this.said.add(note.id);
    const { total, due } = sumsOf(order);
    new Notice(t`${order.seller ?? peer.name} sold ${order.lines.map((l) => (l.quantity !== 1 ? `${showCount(l.quantity, l.unit, locale())} × ${l.title}` : l.title)).slice(0, 3).join(", ")}${order.lines.length > 3 ? "…" : ""} for ${money(total, order.currency, locale())}${due ? t(", not fully paid yet") : ""}${this.inStore}`);
  }

  // Changes made on this device

  itemChanged(file: TFile): void {
    const { ids } = this.notes;
    const now = idOf(this.store.props(file));
    const before = ids.get(file);
    this.notes.changed(file);
    if (now) {
      ids.set(file, now);
      // For example because an item got its barcode later.
      if (before && before !== now && !this.store.notes().has(before)) this.client.moved(before, now);
    }
    this.client.touch(2500);
  }
  /** Moved out of the store: it stays on the other device, and isn't brought back here. */
  itemLeft(file: TFile): void {
    const { ids } = this.notes;
    const id = ids.get(file);
    ids.delete(file);
    if (id && !this.store.notes().has(id)) this.client.left(id);
  }
  itemDeleted(id: string): void {
    this.client.deleted(id);
  }

  // Messages. Everything here comes from another device, so it is checked first.

  private met(d: SyncDevice): void {
    this.update();
    const peer = this.peers.get(d.id);
    if (!peer?.id) return;
    if (this.plugin.settings.autoSync && this.store.syncs) void this.askPhotos(peer);
    if (!this.isMain) return;
    this.sendStores(peer);
    this.sendLabels(peer, this.me);
    this.share(peer.id);
    this.sendLabels(peer, peer.id);
    for (const { to, msg } of this.asked.values()) if (to === peer.id) this.send(peer, "scan", msg);
    for (const [k, { to }] of this.reads) if (to === peer.id) this.send(peer, "read", { k });
  }

  /** Photos that didn't come with their note, as the connection broke. */
  private async askPhotos(peer: Peer): Promise<void> {
    for (const name of await this.store.missingPhotos()) this.send(peer, "photo?", { name });
  }

  private async heard(kind: string, data: unknown, d: SyncDevice): Promise<void> {
    const peer = this.peers.get(d.id);
    if (!peer?.id || !data || typeof data !== "object") return;
    const m = data as Message;
    if (kind === "photo?" || kind === "photo") {
      const name = photoName(m.name);
      if (!name || !this.store.syncs) return;
      if (kind === "photo?") {
        const image = await this.store.readPhoto(name);
        if (image && image.byteLength <= MAX_PHOTO) this.send(peer, "photo", { name, d: arrayBufferToBase64(image) });
      } else if (typeof m.d === "string") {
        const image = base64ToArrayBuffer(m.d);
        if (imageType(image)) await this.store.writePhoto(name, image);
      }
      return;
    }
    if (!this.isMain) return;
    switch (kind) {
      case "scan":
        return this.remoteAdd(peer, m);
      case "scanned":
        return this.scanAnswer(peer, m);
      case "labels": {
        const labels = readLabels(m.labels);
        // Its own, or this device's as changed over there.
        if (labels && (m.of === peer.id || m.of === this.me)) this.takeLabels(peer, m.of as string, labels);
        return;
      }
      case "stores":
        peer.stores = readOffers(m.list);
        this.offer(peer);
        this.trigger("change");
        return this.followTerms(peer);
      case "open-scanner":
        new Notice(t`Scan something for ${peer.name}`);
        this.sendScansTo(peer);
        return this.plugin.openScanner();
      case "read":
        return this.readFor(peer, m);
      case "read-stop":
        return this.stopReading(peer, m);
      case "code": {
        const read = this.reads.get(String(m.k));
        if (read?.to !== peer.id) return;
        this.reads.delete(String(m.k));
        return read.done(toCode(m.code));
      }
      case "open-order": {
        const offer = peer.stores.find((l) => l.id === m.into);
        if (offer) this.plugin.takeOrders(offer, peer.name);
      }
    }
  }

  private sendStores(peer: Peer): void {
    this.send(peer, "stores", { list: this.plugin.stores.map((l) => ({ id: l.id, name: l.name, sync: l.syncs, ...l.terms })) });
  }
  /** The currency, VAT and low stock number of a store are the same on every device. */
  private async followTerms(peer: Peer): Promise<void> {
    for (const offer of peer.stores) {
      const config = this.plugin.settings.stores.find((l) => l.id === offer.id);
      const next = config && followTerms(config, offer);
      if (next) await this.plugin.change(next);
    }
  }
  /** Opens the window for a new order on other devices. */
  askForOrders(store: Store): void {
    if (!store.syncs) return void new Notice(t`Turn on syncing for “${store.name}” first.`);
    const able = this.ready.filter((p) => this.send(p, "open-order", { into: store.id }));
    if (able.length) new Notice(t`Look at ${able.map((p) => p.name).join(t(" and "))} to take orders`);
    else this.syncNow();
  }
  /** After one was added, renamed or removed here. */
  storesChanged(): void {
    for (const peer of this.ready) this.sendStores(peer);
    this.trigger("change");
  }
  /** Stores that only other devices have. */
  get offers(): (Offer & { from: string })[] {
    const all = this.ready.flatMap((p) => p.stores.filter((o) => o.sync && !this.plugin.storeById(o.id)).map((o) => ({ ...o, from: p.name })));
    return all.filter((o, i) => all.findIndex((x) => x.id === o.id) === i);
  }
  /** Says once that there is a store to sync. Nothing is added without being asked for. */
  private offer(peer: Peer): void {
    const said = strings(this.app.loadLocalStorage("stinv-offered"));
    const fresh = this.offers.filter((o) => !said.includes(o.id));
    if (!fresh.length) return;
    this.app.saveLocalStorage("stinv-offered", [...said, ...fresh.map((o) => o.id)]);
    new Notice(t`${peer.name} also has ${fresh.map((o) => `“${o.name}”`).join(t(" and "))}. To sync that store, add it in the settings of Store Inventory.`, 10_000);
  }

  // Labels: what a scanner writes on everything it scans. Changed on either side.

  private save(): void {
    window.clearTimeout(this.saving);
    this.saving = window.setTimeout(() => this.flush(), 500);
  }
  private flush(): void {
    window.clearTimeout(this.saving);
    if (this.isMain) this.app.saveLocalStorage("stinv-labels", this.labels);
  }

  labelsOf(id: string): Labels {
    return has(this.labels, id) ? this.labels[id] : NO_LABELS;
  }

  setLabels(id: string, list: Labels["list"], into = this.labelsOf(id).into): void {
    this.labels[id] = { n: Math.max(Date.now(), this.labelsOf(id).n + 1), list, ...(into ? { into } : {}) };
    this.save();
    // Whoever has to know: the scanner itself, or the device this one scans for.
    for (const peer of this.ready) if (id === peer.id || id === this.me) this.sendLabels(peer, id);
    this.trigger("change");
  }

  /** The store that a scanner's scans go to, on the device it scans for. Changed on either side, like its labels. */
  storeFor(id: string, there: { id: string }[] = this.plugin.stores): string {
    const { into } = this.labelsOf(id);
    return into && there.some((l) => l.id === into) ? into : MAIN;
  }
  setStoreFor(id: string, into: string): void {
    this.setLabels(id, this.labelsOf(id).list, into);
  }

  /** Labels for every scanner, also ones that connect later. Only what changed is passed on, so a scanner keeps its own column. */
  setShared(list: Labels["list"], scanners: string[]): void {
    const before = this.labelsOf(SHARED).list;
    const gone = before.filter((l) => !list.some((x) => x.name === l.name));
    const changed = list.filter((l) => !before.some((x) => x.name === l.name && x.value === l.value));
    this.setLabels(SHARED, list);
    for (const id of scanners) this.setLabels(id, combine(this.labelsOf(id).list.filter((l) => !gone.some((x) => x.name === l.name)), changed));
  }

  /** Gives a scanner the shared labels, unless its own were changed later. */
  private share(id: string): void {
    const [shared, own] = [this.labelsOf(SHARED), this.labelsOf(id)];
    if (!shared.list.length || own.n >= shared.n) return;
    this.labels[id] = { n: shared.n, list: combine(own.list, shared.list), ...(own.into ? { into: own.into } : {}) };
    this.save();
  }

  private sendLabels(peer: Peer, of: string): void {
    const labels = this.labelsOf(of);
    if (labels.n) this.send(peer, "labels", { of, labels });
  }

  private takeLabels(peer: Peer, of: string, theirs: Labels): void {
    const mine = this.labelsOf(of);
    if (theirs.n > 1e15) return; // far beyond any clock, and close to where counting on would stop working
    const kept = laterOf(mine, theirs);
    if (kept === mine) {
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) this.sendLabels(peer, of);
      return;
    }
    this.labels[of] = kept;
    this.save();
    this.trigger("change");
  }

  // Scanning for another device

  /** Opens the scanner on the given devices, or on all of them. */
  askForScanner(peers = this.ready): void {
    if (!peers.length) return this.syncNow();
    const sent = peers.filter((p) => this.send(p, "open-scanner"));
    if (sent.length) new Notice(t`Look at ${sent.map((p) => p.name).join(t(" and "))} to scan`);
  }

  /**
   * Has another device scan one barcode for a form here. It isn't added or counted anywhere.
   * `done` gets null if the scanner there was closed. Returns what calls it off.
   */
  readOn(peer: Peer, done: (code: string | null) => void): () => void {
    const k = hash(`${this.me}${this.counter++}read${Date.now()}`);
    const to = peer.id ?? "";
    this.reads.set(k, { to, done });
    this.send(peer, "read", { k }); // sent again when it reconnects, if this one gets lost
    return () => {
      const now = this.reads.delete(k) && this.ready.find((p) => p.id === to);
      if (now) this.send(now, "read-stop", { k });
    };
  }

  /** Scans one barcode for a form on another device. */
  private readFor(peer: Peer, m: Message): void {
    const { k } = m;
    const by = peer.id;
    if (!by || typeof k !== "string") return;
    const last = this.reading;
    if (last?.k === k && last.by === by) {
      // It reconnected, as happens when a phone's camera app was open. The scanner may still be, too.
      if (last.code !== undefined) this.send(peer, "code", { k, code: last.code });
      return;
    }
    const mine: Read = { k, by };
    const done = (code: string | null) => {
      if (mine.code !== undefined) return;
      mine.code = code;
      const now = this.ready.find((p) => p.id === by);
      const sent = !!now && this.send(now, "code", { k, code });
      if (code) new Notice(sent ? t`Sent to ${peer.name}: ${code}` : t`Not connected to ${peer.name}. It gets the barcode when it is back.`);
    };
    this.plugin.openScanner(undefined, { title: t`Scan something for ${peer.name}`, done });
    this.reading = mine;
  }

  private stopReading(peer: Peer, m: Message): void {
    const { reading } = this;
    if (!reading || reading.k !== m.k || reading.by !== peer.id || reading.code !== undefined) return;
    reading.code = null;
    this.plugin.closeScanner();
  }

  /** Adds something that was scanned, here or on the chosen device. */
  scan(code: string, another?: true): Promise<ScanResult> {
    const { target } = this;
    const { list } = this.labelsOf(this.me);
    if (!target?.id) return this.add(this.me, code, list, { another, into: this.plugin.store.id });
    const { id: to, name } = target;
    return new Promise((resolve) => {
      const k = hash(`${this.me}${this.counter++}${code}${Date.now()}`);
      const timer = window.setTimeout(() => done({ state: "failed", message: t`No answer from ${name}` }), 120_000);
      const done = (r: ScanResult) => {
        window.clearTimeout(timer);
        this.asked.delete(k);
        resolve(r);
      };
      const msg = { code, k, labels: { n: 0, list }, ...(target.stores.length ? { into: this.storeFor(this.me, target.stores) } : {}), ...(another ? { another } : {}) };
      this.asked.set(k, { to, msg, done });
      this.send(target, "scan", msg); // sent again when it reconnects, if this one gets lost
    });
  }

  /** Counts what is there, or adds it if its name can be looked up, and keeps track of how that went. */
  async add(by: string, code: string, list: Labels["list"], more: { scan?: Scan; another?: true; into?: string } = {}): Promise<AddResult> {
    const { scan, another } = more;
    const store = this.plugin.storeById(scan?.into ?? more.into ?? MAIN);
    if (!store) return { state: "failed" };
    const entry: Scan = scan ?? { by, code, at: Date.now(), state: "busy", labels: list, into: store.id };
    // Scanned here once more, after its name wasn't given the last time.
    if (!scan && by === this.me) this.scans = this.scans.filter((s) => s.by !== by || s.code !== code || s.state !== "missing");
    if (scan) scan.state = "busy";
    else this.scans.unshift(entry);
    this.scans.splice(MAX_SCANS);
    this.trigger("change");
    const r = await store.addCode(code, list, another, by === this.me ? false : undefined); // here, somebody can type its name
    Object.assign(entry, { state: r.state, title: r.title, path: r.file?.path, stock: r.stock });
    this.trigger("change");
    return r;
  }

  /** How often something was scanned that isn't in a store yet. */
  waiting(code: string, into: string): number {
    return this.scans.filter((s) => s.code === code && s.into === into && !s.path && s.state !== "busy").length;
  }

  /** Takes care of scans of something new, once it was added. */
  solve(code: string, file: TFile, into?: string): void {
    const store = this.plugin.storeOf(file);
    const labels = new Map<string, Labels["list"][number]>();
    // Oldest first, so that the last place it was scanned at counts.
    for (const s of [...this.scans].reverse()) {
      if (s.code !== code || s.path || s.state === "busy" || (into && s.into !== into)) continue;
      Object.assign(s, { state: "added", title: store.title(file), path: file.path, into: store.id });
      for (const l of s.labels) labels.set(l.name, l);
    }
    void store.label(file, [...labels.values()]).catch((e) => console.error("Store Inventory: could not label", code, e));
    this.trigger("change");
  }

  private async remoteAdd(peer: Peer, m: Message): Promise<void> {
    const code = toCode(m.code);
    const by = peer.id;
    if (!code || !by || typeof m.k !== "string") return;
    const key = `${by}|${m.k}`;
    let answer = this.answers.get(key);
    if (!answer) {
      answer = this.add(by, code, readLabels(m.labels)?.list ?? [], { another: m.another === true || undefined, into: typeof m.into === "string" ? m.into : MAIN }).then((r) => {
        this.announce(peer.name, code, r, typeof m.into === "string" ? m.into : MAIN);
        return { k: m.k, state: r.state, title: r.title ?? null, ...(r.stock !== undefined ? { stock: r.stock } : {}) };
      });
      this.answers.set(key, answer);
      if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value as string);
    }
    const msg = await answer;
    // It may have reconnected in the meantime.
    const now = this.ready.find((p) => p.id === by);
    if (now) this.send(now, "scanned", msg);
  }

  private announce(name: string, code: string, r: AddResult, into: string): void {
    if (this.plugin.hubOpen) return; // shown there
    const what = r.title ?? code;
    const store = this.plugin.storeById(into);
    if (r.state === "added") new Notice(t`${name} added ${what}${this.plugin.stores.length > 1 ? t` to ${store?.name ?? ""}` : ""}`);
    else if (r.state === "exists") new Notice(r.stock === undefined ? t`${what} is in your store already` : t`${what}: now ${showCount(r.stock, undefined, locale())} in stock`);
    else {
      new Notice(t`${name} scanned something new: ${code}`);
      if (this.ready.length > 1 || this.plugin.adding) return;
      this.plugin.choose(into);
      this.plugin.openForm({ barcode: code });
    }
  }

  private scanAnswer(peer: Peer, m: Message): void {
    const state = STATES.find((s) => s === m.state);
    if (!state || typeof m.k !== "string") return;
    const asked = this.asked.get(m.k);
    if (asked?.to !== peer.id) return;
    const title = typeof m.title === "string" ? m.title.slice(0, 300) : undefined;
    const list = readLabels(asked.msg.labels)?.list ?? [];
    const stock = typeof m.stock === "number" && Number.isFinite(m.stock) ? tidy(m.stock) : undefined;
    const name = peer.stores.length > 1 ? peer.stores.find((l) => l.id === asked.msg.into)?.name : undefined;
    const on = name ? t`in ${name} on ${peer.name}` : t`on ${peer.name}`;
    const message = {
      added: t`Added ${on}`, exists: stock !== undefined ? t`Now ${showCount(stock, undefined, locale())} in stock ${on}` : t`Already ${on}`,
      missing: t`New. Give it a name ${on}`, failed: t("Couldn't look it up"),
    }[state];
    asked.done({ state, title, stock, message: [message, state === "added" || state === "exists" ? labelText(list) : ""].filter(Boolean).join(" · ") });
  }
}

const combine = (own: Labels["list"], over: Labels["list"]): Labels["list"] =>
  [...own.map((l) => over.find((x) => x.name === l.name) ?? l), ...over.filter((l) => !own.some((x) => x.name === l.name))];

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
