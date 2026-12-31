import { App, PluginSettingTab, Setting } from "obsidian";
import { StoreModal, storePicker } from "./store-modal";
import type StorePlugin from "./main";
import { PLACEHOLDERS } from "./template";
import { type Language, LANGUAGES, locale, t } from "./words";

export class StoreSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: StorePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl: el, plugin } = this;
    const { settings: s, store, sync } = plugin;
    const scroll = el.scrollTop;
    el.empty();
    el.lang = locale();

    const toggle = (name: string, desc: string, key: { [K in keyof typeof s]: (typeof s)[K] extends boolean ? K : never }[keyof typeof s]) =>
      new Setting(el).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange((v) => void plugin.save({ [key]: v })));

    const redraw = () => this.display();
    new Setting(el).setName(t("Language")).setDesc(t("For Store Inventory on this device. What is in your notes stays as it is.")).addDropdown((d) =>
      d.addOptions({ ...LANGUAGES, "": t(LANGUAGES[""]) }).setValue(s.language).onChange((v) => void plugin.speak(v as Language).then(redraw))
    );
    new Setting(el).setName(t("Stores")).setHeading();
    for (const config of s.stores) {
      const its = plugin.storeById(config.id);
      const n = its?.entries().length ?? 0;
      const lost = its?.lostRates ?? [];
      new Setting(el)
        .setName(config.name)
        .setDesc([t`${n} item${n === 1 ? "" : "s"}`, t`in ${config.folder}`, config.sync ? "" : t("only on this device"), lost.length ? t`VAT rate for a category with no items: ${lost.join(", ")}` : ""].filter(Boolean).join(" · "))
        .addExtraButton((b) => b.setIcon("pencil").setTooltip(t("Change this store")).onClick(() => new StoreModal(plugin, config, redraw).open()));
    }
    for (const { folder, count } of plugin.strays()) {
      new Setting(el)
        .setName(t`${count} item${count === 1 ? "" : "s"} in ${folder}`)
        .setDesc(t("No store uses this folder."))
        .addButton((b) => b.setButtonText(t`Move to ${store.name}`).onClick(() => {
          b.setDisabled(true);
          void plugin.gather(store, folder).then(redraw);
        }))
        .addButton((b) => b.setButtonText(t("Add as a store")).onClick(() => new StoreModal(plugin, null, redraw, { name: folder.split("/").pop() ?? folder, folder }).open()));
    }
    for (const offer of sync.offers) {
      new Setting(el)
        .setName(offer.name)
        .setDesc(t`On ${offer.from}. Add it to have it here too.`)
        .addButton((b) => b.setButtonText(t("Add")).onClick(() => new StoreModal(plugin, null, redraw, offer).open()));
    }
    new Setting(el)
      .setName(t("Add a store"))
      .setDesc(t("For example for a second shop or a depot. Stores never mix: each has its own items, orders and prices."))
      .addButton((b) => b.setButtonText(t("Add")).onClick(() => new StoreModal(plugin, null, redraw).open()));

    new Setting(el).setName(t("New items")).setHeading();
    toggle(t("Look up names online"), t("Asks UPCitemdb.com what a new barcode is, and fills in the name for you to check. Free, about 100 barcodes a day, and it knows few Turkish products. Only the barcode is sent."), "lookUp");
    toggle(t("Save photos in the vault"), t("Photos from the web then work offline and sync to your other devices."), "savePhotos");
    storePicker(el, plugin, redraw, t("Templates of"));
    new Setting(el)
      .setName(t("Template"))
      .setDesc(t`New notes start from it. You can use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}.`)
      .addDropdown((d) => {
        store.templateNames().forEach((n) => d.addOption(n, n));
        d.setValue(store.template).onChange((v) => void plugin.save({ stores: s.stores.map((l) => (l.id === store.id ? { ...l, template: v } : l)) }));
      })
      .addExtraButton((b) =>
        b.setIcon("pencil").setTooltip(t("Edit this template")).onClick(async () => {
          await store.setUp();
          const file = store.templateFile(store.template);
          if (!file) return;
          await this.app.workspace.getLeaf("tab").openFile(file);
          (this.app as unknown as { setting: { close(): void } }).setting.close();
        })
      );
    toggle(t("Hide properties when reading"), t("The card at the top shows them already. They still appear while editing."), "tidyPages");

    new Setting(el).setName(t("Import and export")).setHeading();
    new Setting(el)
      .setName(t("Import a list"))
      .setDesc(t("From a spreadsheet, another program's export, a database or another vault."))
      .addButton((b) =>
        b.setButtonText(t("Import")).onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          plugin.openImport();
        })
      );
    new Setting(el)
      .setName(t("Export the items"))
      .setDesc(t("To Excel, CSV, SQLite and more. Choose what goes in, and save your choices for next time."))
      .addButton((b) =>
        b.setButtonText(t("Export")).onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          plugin.openExport();
        })
      );

    new Setting(el).setName(t("Scanner")).setHeading();
    toggle(t("Only barcodes"), t("Ignore QR codes. Turn this off to also read a product code from a QR code."), "onlyBarcodes");
    toggle(t("Keep scanning"), t("Stay open after each scan, to count a whole box."), "keepScanning");
    new Setting(el)
      .setName(t("When you scan something that is there already"))
      .addDropdown((d) =>
        d.addOptions({ count: t("Add 1 to its stock"), tell: t("Ask me first") }).setValue(s.countScans ? "count" : "tell").onChange((v) => void plugin.save({ countScans: v === "count" }))
      );

    new Setting(el).setName(t("Other devices")).setHeading();
    new Setting(el)
      .setName(t("LAN Link"))
      .setDesc(
        sync.link === "old"
          ? t("Update LAN Link to version 1.0.0 or newer, on both devices.")
          : sync.link !== "ready"
          ? t("Install the LAN Link plugin on your devices to sync over Wi-Fi and scan with your phone.")
          : [
              sync.ready.length ? t`Connected to ${sync.ready.map((p) => p.name).join(", ")}.` : "",
              ...sync.silent.map((p) => t`Connected to ${p.name}, but Store Inventory isn't running there or can't use this device.`),
            ].filter(Boolean).join(" ") || t("Not connected.")
      )
      .addButton((b) => b.setButtonText(sync.ready.length ? t("Sync now") : t("Connect")).onClick(() => (sync.ready.length ? plugin.syncNow() : sync.open())));
    new Setting(el)
      .setName(t("Scan hub"))
      .setDesc(t("Scan with several phones into this store at once, and watch what each one does. Every scanner can write labels on its scans, such as the shelf or column."))
      .addButton((b) =>
        b.setButtonText(t("Open")).onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          void plugin.openHub();
        })
      );
    toggle(t("Sync by itself"), t("Whenever the devices are connected, and after every change."), "autoSync");
    toggle(t("Sync deletions"), t("Notes deleted on the other device go to the trash here too, unless you changed them since."), "syncDeletions");

    el.scrollTop = scroll;
  }
}
