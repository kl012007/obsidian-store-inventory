import { Engine } from "obsidian-lan-link/src/sync/engine";
import type { SyncOptions } from "obsidian-lan-link/src/client";
import { vi } from "vitest";
import { idOf } from "../src/item";
import { changeTerms, StoreConfig, Terms } from "../src/stores";
import { Store } from "../src/store";
import { Settings, readSettings } from "../src/settings-data";
import { Sync } from "../src/sync";
import { joinNote, splitNote } from "../src/template";
import { getFrontMatterInfo, parseYaml, TAbstractFile, TFile, TFolder } from "./obsidian";

type Data = string | ArrayBuffer;

/** A vault in memory. Like the real one, it reads a note's properties a moment after the note changed. */
export class Vault {
  files = new Map<string, { file: TFile; data: Data }>();
  folders = new Set<string>();
  cache = new Map<TFile, { frontmatter?: Record<string, unknown> }>();
  onChanged = (_: TFile): void => {};
  onRenamed = (_: TFile): void => {};
  onDeleted = (_: TFile, __: { frontmatter?: Record<string, unknown> } | null): void => {};

  /** Makes writing take a moment, as on a real disk, during which other things happen. */
  slow = false;
  private disk = () => (this.slow ? new Promise<void>((done) => window.setTimeout(done, 2)) : Promise.resolve());
  /** What the user does isn't slowed down. */
  now<T>(work: () => T): T {
    const { slow } = this;
    this.slow = false;
    const result = work();
    this.slow = slow;
    return result;
  }
  adapter = {
    exists: async (p: string) => this.files.has(p) || this.folders.has(p),
    stat: async (p: string) => (this.files.has(p) ? { size: 3 } : null),
    list: async (p: string) => {
      const under = (x: string) => x.slice(0, x.lastIndexOf("/")) === p;
      return { files: [...this.files.keys()].filter(under), folders: [...this.folders].filter(under) };
    },
  };
  getMarkdownFiles = () => [...this.files.values()].map((f) => f.file).filter((f) => f.extension === "md");
  getAllLoadedFiles = (): TAbstractFile[] => [...this.files.values()].map((f) => f.file);
  getFileByPath = (p: string) => this.files.get(p)?.file ?? null;
  getAbstractFileByPath(p: string): TAbstractFile | null {
    if (!this.folders.has(p)) return this.getFileByPath(p);
    const folder = new TFolder(p);
    folder.children = this.getAllLoadedFiles().filter((f) => f.path.slice(0, f.path.lastIndexOf("/")) === p);
    return folder;
  }
  createFolder = async (p: string) => {
    await this.disk();
    if (this.folders.has(p)) throw new Error("Folder already exists.");
    this.folders.add(p);
  };
  create = async (path: string, data: Data): Promise<TFile> => {
    await this.disk();
    if (this.files.has(path)) throw new Error("File already exists");
    if (!this.folders.has(path.slice(0, path.lastIndexOf("/")))) throw new Error(`No folder for ${path}`);
    const file = new TFile(path);
    this.files.set(path, { file, data });
    this.touched(file);
    return file;
  };
  createBinary = this.create;
  read = async (f: TFile) => {
    const hit = this.files.get(f.path);
    if (!hit) throw new Error("File is gone");
    return hit.data as string;
  };
  cachedRead = this.read;
  readBinary = async (f: TFile) => this.files.get(f.path)!.data as ArrayBuffer;
  process = async (f: TFile, change: (s: string) => string) => {
    const hit = this.files.get(f.path);
    if (!hit) throw new Error("File is gone");
    const next = change(hit.data as string);
    if (next !== hit.data) {
      hit.data = next;
      this.touched(f);
    }
    return next;
  };
  trash = async (f: TFile) => {
    await this.disk();
    if ((f as TAbstractFile) instanceof TFolder) {
      if ([...this.files.keys()].some((p) => p.startsWith(`${f.path}/`))) throw new Error("Deleted a folder with files in it");
      for (const p of this.folders) if (p === f.path || p.startsWith(`${f.path}/`)) this.folders.delete(p);
      return;
    }
    this.files.delete(f.path);
    const before = this.cache.get(f) ?? null;
    this.cache.delete(f);
    this.onDeleted(f, before);
  };

  rename(f: TFile, to: string): void {
    if ((f as TAbstractFile) instanceof TFolder) {
      const from = f.path;
      const moved = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
      this.folders = new Set([...this.folders].map(moved));
      for (const file of this.getAllLoadedFiles()) if (moved(file.path) !== file.path) this.rename(file as TFile, moved(file.path));
      return;
    }
    const hit = this.files.get(f.path)!;
    this.files.delete(f.path);
    f.path = to;
    this.files.set(to, hit);
    this.onRenamed(f);
  }

  private touched(file: TFile): void {
    file.stat.mtime = Date.now();
    if (file.extension !== "md") return;
    window.setTimeout(() => this.index(file), 5);
  }

  index(file: TFile): void {
    const hit = this.files.get(file.path);
    if (hit?.file !== file) return;
    let frontmatter: Record<string, unknown> | undefined;
    try {
      frontmatter = (parseYaml(getFrontMatterInfo(hit.data as string).frontmatter) as Record<string, unknown>) ?? undefined;
    } catch {
      // As in Obsidian, a note with broken properties has none.
    }
    this.cache.set(file, { frontmatter });
    this.onChanged(file);
  }
}

interface Channel {
  send(data: unknown): void;
  onMessage(cb: (data: unknown) => void): () => void;
  onStatus(cb: (connected: boolean, name: string | null) => void): () => void;
}

/** LAN Link between two devices. `lose` decides which messages never arrive. */
export class Link {
  connected = false;
  lose: (m: any, from: number) => boolean = () => false;
  sent: { from: number; m: any; channel: string }[] = [];
  private messages = [new Map<(d: unknown) => void, string>(), new Map<(d: unknown) => void, string>()];
  private statuses = [new Set<(c: boolean, n: string | null) => void>(), new Set<(c: boolean, n: string | null) => void>()];

  set(connected: boolean): void {
    this.connected = connected;
    for (const i of [0, 1]) this.statuses[i].forEach((cb) => cb(connected, connected ? `Device ${1 - i}` : null));
  }
  /** Pretends that device `from` sent something. */
  inject(from: number, m: unknown, channel = "store-inventory"): void {
    const text = JSON.stringify(m);
    window.setTimeout(() => this.connected && this.messages[1 - from].forEach((id, cb) => id === channel && cb(JSON.parse(text))), 10);
  }
  end(i: number, channel = "store-inventory"): Channel {
    const on = <T>(set: Set<T>, cb: T) => (set.add(cb), () => void set.delete(cb));
    return {
      send: (m: any) => {
        if (!this.connected) throw new Error("LAN Link is not connected");
        if (new TextEncoder().encode(JSON.stringify(m)).length > 60 * 1024) throw new Error("Message is over 60 KB");
        this.sent.push({ from: i, m, channel });
        if (!this.lose(m, i)) this.inject(i, m, channel);
      },
      onMessage: (cb) => (this.messages[i].set(cb, channel), () => void this.messages[i].delete(cb)),
      onStatus: (cb) => {
        cb(this.connected, this.connected ? `Device ${1 - i}` : null);
        return on(this.statuses[i], cb);
      },
    };
  }
}

/** What LAN Link gives to plugins, with its real engine. Several links make it a hub. */
function lanLink(ends: (id: string) => Channel[], storage: Map<string, string>): object {
  return {
    version: 1,
    open() {},
    sync(id: string, options: SyncOptions<never>) {
      const up = new Set<number>();
      const channels = ends(id);
      const name = (k: number) => channels.length > 1 ? `Scanner ${k}` : names[k];
      const names: string[] = [];
      const key = `sync ${id}`;
      const engine = new Engine(options, {
        send: (m, to) => channels[Number(to.slice(5))].send(m),
        load: async () => JSON.parse(storage.get(key) ?? "null"),
        save: (m) => void storage.set(key, JSON.stringify(m)),
      });
      const peers = () => engine.setPeers([...up].map((k) => ({ id: `link-${k}`, name: name(k) })));
      let ready = false;
      const stops = channels.flatMap((c, k) => [
        c.onMessage((data) => engine.receive(data, { id: `link-${k}`, name: name(k) })),
        c.onStatus((on, other) => {
          names[k] = other ?? names[k] ?? "";
          if (on) up.add(k);
          else up.delete(k);
          if (ready) peers();
        }),
      ]);
      ready = true;
      peers();
      const close = engine.close.bind(engine);
      engine.close = () => (stops.forEach((stop) => stop()), close());
      return engine;
    },
  };
}

/** The real store and sync, wired to a vault as main.ts does it. */
export class Device {
  vault = new Vault();
  /** The first store and its sync. Others are found by their id. */
  store!: Store;
  sync!: Sync;
  stores: Store[] = [];
  syncs = new Map<string, Sync>();
  /** Id of the store in use. */
  current = "main";
  settings: Settings;
  openScanner = vi.fn();
  closeScanner = vi.fn();
  openForm = vi.fn();
  takeOrders = vi.fn();
  private app: any;
  private plugin: any;
  private withLink: object;
  readonly storage: Map<string, string>;

  /** Several links make it a hub, with a LAN Link that knows about more than one device. */
  constructor(link: Link | Link[] | null, side: number, settings: Partial<Settings> = {}, storage: Record<string, unknown> = {}) {
    this.storage = new Map(Object.entries(storage).map(([k, v]) => [k, JSON.stringify(v)]));
    this.settings = readSettings({ savePhotos: false, syncDeletions: true, ...settings });
    const { vault } = this;
    this.app = {
      vault,
      metadataCache: { resolvedLinks: {}, getFileCache: (f: TFile) => vault.cache.get(f) ?? null, getFirstLinkpathDest: (p: string) => vault.getFileByPath(p) },
      fileManager: {
        trashFile: vault.trash,
        processFrontMatter: async (f: TFile, change: (fm: Record<string, unknown>) => void) =>
          void (await vault.process(f, (note) => {
            const { props, body } = splitNote(note);
            change(props);
            return joinNote(props, body);
          })),
      },
      loadLocalStorage: (k: string) => JSON.parse(this.storage.get(k) ?? "null"),
      saveLocalStorage: (k: string, v: unknown) => void (v === null ? this.storage.delete(k) : this.storage.set(k, JSON.stringify(v))),
workspace: { on: () => ({}) },
      plugins: { plugins: link ? { "lan-link": { api: lanLink((id) => [link].flat().map((l) => l.end(side, id)), this.storage) } } : {}, manifests: {} },
    };
    this.withLink = this.app.plugins.plugins;
    this.stores = this.settings.stores.map(({ id }) =>
      new Store(this.app, () => this.settings, () => this.settings.stores.find((l) => l.id === id)!, id));
    [this.store] = this.stores;
    const device = this;
    this.plugin = {
      app: this.app, registerEvent() {}, register() {},
      // Only looks for a LAN Link that is turned on later, and makes the tests take much longer.
      registerInterval: (id: number) => window.clearInterval(id),
      manifest: { id: "store-inventory" }, settings: this.settings, openScanner: this.openScanner, closeScanner: this.closeScanner, openForm: this.openForm, adding: false, stores: this.stores,
      get store() {
        return this.storeById(device.current);
      },
      get sync() {
        return device.sync;
      },
      storeById: (id: string) => this.stores.find((l) => l.id === id),
      storeOf: (f: TFile) => this.stores.find((l) => l.owns(f)) ?? this.store,
      choose: (id: string) => (this.current = id),
      takeOrders: this.takeOrders,
      change: async (next: StoreConfig) => {
        this.settings.stores = this.settings.stores.map((l) => (l.id === next.id ? next : l));
        this.sync.storesChanged();
        this.syncs.forEach((s) => s.configure());
      },
    };
    vault.onChanged = (f) => {
      const store = this.stores.find((l) => l.owns(f));
      store?.changed();
      if (store) this.syncs.get(store.id)!.itemChanged(f);
    };
    vault.onRenamed = (f) => {
      for (const store of this.stores) {
        store.changed();
        if (store.owns(f)) this.syncs.get(store.id)!.itemChanged(f);
        else this.syncs.get(store.id)!.itemLeft(f);
      }
    };
    vault.onDeleted = (f, before) => {
      const store = this.stores.find((l) => l.owns(f));
      if (!store) return;
      store.changed();
      const id = idOf(before?.frontmatter);
      if (id && !store.notes().has(id)) this.syncs.get(store.id)!.itemDeleted(id);
    };
    this.start();
  }

  /** Starts the plugin, again if it was running. What it stored stays. */
  start(): void {
    this.stop();
    for (const store of this.stores) this.syncs.set(store.id, new Sync(this.app, this.plugin, store));
    this.sync = this.syncs.get("main")!;
    this.syncs.forEach((s) => s.attach());
  }

  stop(): void {
    this.syncs.forEach((s) => s.detach());
  }
  /** Sends something as Store Inventory, without checking it. */
  tell(kind: string, data: unknown, to = 0): void {
    void (this.sync as any).client.sync.tell(`link-${to}`, kind, data);
  }

  /** Changes how a store sells, as its window does. */
  async use(terms: Terms, id = "main"): Promise<void> {
    await this.plugin.change(changeTerms(this.settings.stores.find((l) => l.id === id)!, terms));
  }

  notes(): string[] {
    return this.vault.getMarkdownFiles().filter((f) => this.stores.some((l) => l.owns(f))).map((f) => f.path).sort();
  }
  text(path: string): string | undefined {
    return this.vault.files.get(path)?.data as string | undefined;
  }
  async write(path: string, text: string): Promise<void> {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) this.vault.folders.add(path.slice(0, at));
    const file = this.vault.getFileByPath(path);
    if (file) await this.vault.process(file, () => text);
    else this.vault.index(await this.vault.now(() => this.vault.create(path, text)));
  }
  /** Turns the LAN Link plugin off or on, with a restart. */
  lanLink(on: boolean): void {
    this.app.plugins.plugins = on ? this.withLink : {};
    this.start();
  }
  async remove(path: string): Promise<void> {
    await this.vault.now(() => this.vault.trash(this.vault.getFileByPath(path)!));
  }
}

export const wait = (ms = 20_000): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
