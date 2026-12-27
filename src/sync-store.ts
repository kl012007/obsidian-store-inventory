import type { TFile } from "obsidian";
import type { SyncChange, SyncEntry, SyncPeer, SyncStore } from "obsidian-lan-link/src/client";
import { idOf } from "./item";
import { orderProps, readOrder } from "./order";
import { type Base, baseOf, type ItemRecord, merge, parseRecord, type Stamp, stampOf } from "./sync-core";
import type { Store } from "./store";

/** A note that came from another device. */
export interface Saved {
  file: TFile;
  note: ItemRecord;
  /** It wasn't here before. */
  fresh: boolean;
  /** The name of its photo, if this device doesn't have that. */
  missing: string | null;
}

export const sumOf = (s: Stamp): string => s.join(".");

/** The notes of a store, for syncing. A note's key is its item id, which changes when it gets a barcode. */
export class ItemStore implements SyncStore<ItemRecord> {
  /** Each note's id when it was last readable. */
  readonly ids = new Map<TFile, string>();
  /** Reading every note each time would take long in a large store. */
  private sums = new Map<TFile, SyncEntry & { id: string; size: number; where: string }>();

  constructor(private store: Store, private saved: (all: Saved[], from: SyncPeer) => void) {}

  /** This note changed. */
  changed(file: TFile): void {
    this.sums.delete(file);
  }

  async read(): Promise<Map<string, SyncEntry | null>> {
    const { store } = this;
    const out = new Map<string, SyncEntry | null>();
    // Links to photos depend on it.
    const where = store.dir("Photos");
    for (const file of this.sums.keys()) if (!store.has(file)) this.sums.delete(file);
    for (const [id, file] of [...store.notes()]) {
      this.ids.set(file, id);
      const { mtime, size } = file.stat;
      let known = this.sums.get(file);
      if (known?.id !== id || known.at !== mtime || known.size !== size || known.where !== where) {
        const note = await this.get(id);
        if (note) this.sums.set(file, (known = { id, at: mtime, size, where, sum: this.sum(id, note) }));
        else known = undefined;
      }
      out.set(id, known ? { sum: known.sum, at: known.at } : null);
    }
    // Still there, but can't be recognised, for example because its properties have a typing mistake.
    for (const [file, id] of this.ids) {
      if (!store.has(file)) this.ids.delete(file);
      else if (!out.has(id) && store.unreadable(file)) out.set(id, null);
    }
    return out;
  }

  async get(id: string): Promise<ItemRecord | undefined> {
    const note = await this.store.record(id).catch(() => null);
    // Obsidian takes a moment to notice that it goes by another id now.
    return note && idOf(note.props) === id ? note : undefined;
  }
  check(id: string, value: unknown): ItemRecord | null {
    const note = parseRecord(value);
    return note?.id === id && idOf(note.props) === id ? note : null;
  }
  sum = (_: string, note: ItemRecord): string => sumOf(stampOf(note));
  keyOf = (note: ItemRecord): string => idOf(note.props) ?? note.id;
  base = (_: string, note: ItemRecord): Base => baseOf(note);
  merge(_: string, base: unknown, mine: ItemRecord, theirs: ItemRecord): ItemRecord {
    const note = merge(mine, theirs, base as Base | undefined);
    // Each property may come from another side, but these all follow from the order itself.
    const order = readOrder(note.props);
    const props = order ? { ...orderProps(order, note.props), data: note.props.data } : note.props;
    return { ...note, props, id: idOf(props) ?? note.id };
  }

  async write(changes: SyncChange<ItemRecord>[], from: SyncPeer): Promise<void> {
    const done: Saved[] = [];
    for (const { key, from: before = key, was, unit } of changes) {
      try {
        const now = await this.get(before);
        if ((now ? this.sum(before, now) : "") !== was) continue;
        if (!unit) {
          await this.store.trash(key);
          continue;
        }
        const saved = await this.store.save(unit, before, (mine) => this.sum(before, mine) === was);
        if (saved) (this.changed(saved.file), done.push({ ...saved, note: unit, fresh: !was }));
      } catch (e) {
        // Such as a note that was deleted at this very moment. The others can still be written.
        console.error("Store Inventory: could not save", key, e);
      }
    }
    if (done.length) this.saved(done, from);
  }
}
