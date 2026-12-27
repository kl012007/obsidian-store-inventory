import { FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import { changeTerms, checkFolder, checkName, folderFor, MAIN, newStore, readTerms, StoreConfig, Terms, withTerms } from "./stores";
import type { Store } from "./store";
import type StorePlugin from "./main";
import { parseRate } from "./order";
import { CURRENCIES, parseCount, typedCount } from "./money";
import { locale, t } from "./words";

/** A drop-down with the stores, if there are several. */
export function storePicker(el: HTMLElement, plugin: StorePlugin, changed: () => void, name = t("Store")): void {
  if (plugin.stores.length < 2) return;
  new Setting(el).setName(name).setClass("stinv-store-pick").addDropdown((d) => {
    for (const l of plugin.stores) d.addOption(l.id, l.name);
    d.setValue(plugin.store.id).onChange((id) => {
      plugin.choose(id);
      changed();
    });
  });
}

/** Adds a store, or changes one. `offer` is one that another device has. */
export class StoreModal extends Modal {
  constructor(private plugin: StorePlugin, private config: StoreConfig | null, private done: () => void = () => {}, private offer?: Terms & { id?: string; name: string; folder?: string }) {
    super(plugin.app);
  }

  onOpen(): void {
    const { config, offer, plugin, contentEl: el } = this;
    const { stores } = plugin.settings;
    const others = stores.filter((l) => l !== config);
    this.setTitle(config ? t("Change this store") : t("New store"));
    let name = config?.name ?? offer?.name ?? "";
    let folder = config?.folder ?? offer?.folder ?? folderFor(name);
    let sync = config?.sync ?? true;
    const terms: Terms = config ? readTerms(config) : offer?.id ? readTerms(offer) : { currency: plugin.settings.currency };
    let rate = terms.vat === undefined ? "" : typedCount(terms.vat, locale());
    let low = terms.low === undefined ? "" : typedCount(terms.low, locale());
    let own = !!(config ?? offer?.folder);
    if (!config) el.createEl("p", { cls: "setting-item-description", text: t("It gets its own items, orders, prices and templates. Nothing is mixed with your other stores.") });
    let place: HTMLInputElement | undefined;
    new Setting(el).setName(t("Name")).addText((field) => {
      field.setPlaceholder(t("Such as Depot")).setValue(name).onChange((v) => {
        name = v;
        if (own || !place) return;
        folder = folderFor(v);
        place.value = folder;
      });
      field.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && void save());
      window.setTimeout(() => field.inputEl.focus(), 0);
    });
    new Setting(el).setName(t("Folder")).setDesc(config ? t("Where its notes and photos are kept. They move along when you change it.") : t("Where its notes and photos are kept.")).addText((t) => {
      place = t.inputEl;
      t.setValue(folder).onChange((v) => {
        folder = v;
        own = true;
      });
    });
    new Setting(el).setName(t("Sync with other devices")).setDesc(t("Only devices that have this store too get its notes.")).addToggle((t) => t.setValue(sync).onChange((v) => (sync = v)));

    new Setting(el).setName(t("Currency")).setDesc(t("For all prices in this store.")).addDropdown((d) => {
      d.addOption("", t("None"));
      for (const code of new Set([...(terms.currency ? [terms.currency] : []), plugin.settings.currency, ...CURRENCIES])) d.addOption(code, code);
      d.setValue(terms.currency ?? "").onChange((v) => (terms.currency = v || undefined));
    });
    new Setting(el).setName(t("VAT")).setDesc(t("Optional, in percent. An item can have its own.")).addText((field) => {
      field.setPlaceholder(t("None")).setValue(rate).onChange((v) => (rate = v));
      field.inputEl.inputMode = "decimal";
      field.inputEl.addClass("stinv-short");
    });
    new Setting(el).setName(t("Prices include VAT")).setDesc(t("Otherwise it is added to the total of an order.")).addToggle((t) => t.setValue(terms.vatOnTop !== true).onChange((v) => (terms.vatOnTop = !v)));
    new Setting(el).setName(t("Low stock at")).setDesc(t("New items start with this. Each item can have its own number, and warns you when that many or fewer are left.")).addText((field) => {
      field.setPlaceholder(t("None")).setValue(low).onChange((v) => (low = v));
      field.inputEl.inputMode = "decimal";
      field.inputEl.addClass("stinv-short");
    });

    const save = async () => {
      try {
        if (rate.trim() && parseRate(rate) === undefined) throw new Error(t("VAT is a percentage from 0 to 100."));
        terms.vat = parseRate(rate);
        const least = low.trim() ? parseCount(low, locale()) : undefined;
        if (least === null || (least ?? 0) < 0) throw new Error(t`“${low}” isn't a number`);
        terms.low = least;
        if (config) {
          const next = changeTerms({ ...config, name: checkName(name, others), folder: checkFolder(folder, others), sync }, terms);
          const moved = await plugin.change(next);
          if (next.folder !== config.folder) new Notice(moved ? t`Moved ${moved} note${moved === 1 ? "" : "s"} to ${next.folder}` : t`“${next.name}” is in ${next.folder} now`);
        } else {
          const plain = newStore(stores, name, folder, { sync, ...(offer?.id ? { id: offer.id } : {}) });
          // As it is on the other device, unless something else was chosen here.
          const next = changeTerms(offer?.id ? withTerms(plain, offer) : plain, terms);
          await plugin.save({ stores: [...stores, next] });
          plugin.choose(next.id);
        }
      } catch (e) {
        return void new Notice((e as Error).message);
      }
      this.close();
      this.done();
    };
    const foot = new Setting(el);
    if (config && config.id !== MAIN) {
      let sure = false;
      foot.addButton((b) =>
        b.setButtonText(t("Remove")).onClick(async () => {
          if (!sure) {
            sure = true;
            b.setButtonText(t("Remove, but keep its notes")).setWarning();
            return;
          }
          await plugin.save({ stores: others });
          new Notice(t`Removed “${config.name}”. Its notes are still in ${config.folder}.`);
          this.close();
          this.done();
        })
      );
    }
    foot.addButton((b) => b.setButtonText(config ? t("Save") : t("Add store")).setCta().onClick(() => void save()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** For the command that goes to another store. */
export class SwitchModal extends FuzzySuggestModal<Store> {
  constructor(private plugin: StorePlugin) {
    super(plugin.app);
    this.setPlaceholder(t("Open another store"));
  }
  getItems(): Store[] {
    return this.plugin.stores;
  }
  getItemText(l: Store): string {
    return l.name;
  }
  onChooseItem(l: Store): void {
    void this.plugin.openStore(l);
  }
}
