# Store Inventory for Obsidian

Stock, barcodes, prices and orders for a store, inside Obsidian. Scan what comes in, take orders, and see what runs low. In English and Turkish.

![The store](docs/store.png)

- **Every item is a note** with its name, barcode, stock code, category, brand, supplier, unit, photo, location, stock, prices and VAT rate.
- **Barcode scanner** in Obsidian. A new barcode opens the form with the number filled in. A known one adds 1 to its stock.
- **Low stock** is marked on the item, and has its own filter and table.
- **Orders** with split payments, change, unpaid orders, profit and VAT. Selling takes items out of stock, returning or cancelling puts them back.
- **VAT** for each category, each item or the whole store.
- **Search** by name, barcode, brand, shelf or anything else you wrote, even with typing mistakes.
- **Import and export** with Excel, CSV, SQLite, JSON and more.
- **Several stores** that never mix, for example a shop and a depot.
- **Sync and scan with other devices** over Wi-Fi, with [LAN Link](https://github.com/kl012007/obsidian-lan-link). No account or server.

## Install

Needs Obsidian 1.11.4 or newer, with the core plugin **Bases** turned on.

**With BRAT (easiest, and works on iPhone):** install the BRAT community plugin, choose **Add beta plugin**, enter `kl012007/obsidian-store-inventory`, then turn on **Store Inventory** under Settings → Community plugins.

**By hand:** download the files from the [latest release](https://github.com/kl012007/obsidian-store-inventory/releases/latest). Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/store-inventory/`, restart Obsidian, then turn on **Store Inventory** under Settings → Community plugins.

## Items and stock

Open the store with the icon on the left, or the command **Open your store**. Then **Scan** a barcode, or press **+** to type an item yourself. Things without a barcode are fine, and your own codes work as barcodes too.

In the form, **Scan** next to the barcode fills in the number. With other devices connected, you choose whether to scan here or with one of them: its scanner opens, and what it scans goes into your form.

On an item's page you can change its stock and prices. Items sold by weight or length, such as `kg` or `m`, can have amounts like 0.75. Change the stock there or in the form, not in the note's properties: the number there is worked out from what came in and what was sold.

**Low stock at** is a number for each item. With that many or fewer left it says **Low stock**, and at zero **Out of stock**. The table **To reorder** lists both. The store's settings have a number that new items start with.

The search finds things while you type, and can be exact too: `brand:acme`, `location:B`, `stock:<5`, `price:10-20`, or `-tea` to leave something out.

Everything is in the folder `Store`, with its own `Templates` for new notes. The pencil next to the store in the settings changes the folder, and moves the notes along.

**On Android**, Obsidian isn't allowed to use the camera directly, so the scanner takes a photo of the barcode instead.

**Look up names online** in the settings asks UPCitemdb.com for the name behind a new barcode. It is off at first, and only sends the barcode.

## Orders

![An order with two VAT rates](docs/order.png)

Press **New order**, then scan or search for what you sell. You can change the quantity and price of each. To split a payment, type the first part, such as 10 in cash, and tap **Card** to put the rest there. If you type more cash than the total, it says how much to give back. An order can also stay unpaid, or partly paid.

The pencil on an order changes or cancels it. If a customer brings something back, press the arrow next to it and say how many: they go into stock again, and it tells you how much money to give back. A return is taken off the day of the sale, not the day it came back. If something can't be sold any more, lower its stock by hand. **Orders** lists them for today, a week, a month or everything, with payments, VAT and profit, and exports them to Excel. Charts above the list show what was sold and earned over that time, the best sellers and how it was paid. They follow the search too, so typing the name of an item, customer or device shows only those orders. Each order is also a note.

This is a record for yourself. It isn't a cash register and doesn't make legal invoices.

## VAT

No rate is assumed: you type the ones that apply to you. Open Settings → Store Inventory, press the pencil next to the store, and fill in **VAT by category**.

- An item's own rate comes first, then its category's, then the store's **general rate**, if you set one. The item says where its rate comes from.
- An item with no rate from anywhere says **No VAT rate**, also in the order. 0% is a rate too.
- Prices include VAT, or it is added to the total. You choose for each store.
- Orders keep the rates they were sold with, and show the VAT for each rate.
- If you rename a category, give the new name its rate too. The settings mark a rate whose category has no items.

## Import and export

Both are behind the **⋯** button, or use the commands **Import a list** and **Export the items**.

Import reads Excel (`.xlsx`), CSV, SQLite, JSON and zips of notes. It recognises the names of columns in English and Turkish, and shows what is in the file before anything changes. Export makes Excel, CSV, SQLite, JSON, a web page, Markdown or a zip of notes, with only what you choose. Files go to the folder `Exports` of the store. Save your choices to use them again with the command **Run a saved export**. The VAT column in both is the item's own rate, not its category's.

## Other devices

![The store, the scanner and an order on a phone screen](docs/phone.png)

Install [LAN Link](https://github.com/kl012007/obsidian-lan-link) 1.0.0 or newer on each device too. Then tap **Connect** next to **LAN Link** in the settings of Store Inventory, show the code on one device and scan it on the other. With LAN Link 1.1.0 or newer, a device that you connect like this is only for Store Inventory. If you connect in LAN Link instead, turn on Store Inventory there, on both devices. Every device needs Store Inventory 1.2 or newer for this. Items, orders and the store's settings are then kept the same, and every device can take orders, also while it is away. If two devices change the settings of a store while they are apart, the later change stays. Deletions are only followed if you turn on **Sync deletions**, and go to the trash.

**Scan hub** uses several phones as scanners for one store. It shows what each one scanned and which barcodes are new, and can write labels such as shelf or column on everything that is scanned.

## Language

![The store in Turkish](docs/turkish.png)

It follows Obsidian's language. **Language** at the top of the settings changes it to English or Türkçe. Obsidian in any other language gets English. Folders keep the language that the store was made in.

## Tested so far

- Tested in Obsidian 1.16.2 for desktop on Linux, in English and Turkish, light and dark, and with its phone layout: adding, scanning, orders, cancelling, VAT by category, import, export, two stores, and next to Raf in one vault.
- Sync, selling on two devices at once and the scan hub were tested between two Obsidian instances on one computer, with a LAN Link changed to accept that computer's address. That was version 1.1. The sync of 1.2, which is part of LAN Link now, was tested in the same way with items: a new one, changes to the same one on both, a deletion, and updating both from 1.1. Orders were only tested automatically with it.
- Returns were only tested automatically, not in Obsidian itself.
- **Not yet tested on physical phones**, with a real camera, over real Wi-Fi, or on Windows, Mac or iPad.
- **Not tested against the real service:** the UPCitemdb lookup. The VAT rates of categories were only synced in automatic tests.

## Important Notice

Please keep in mind this is a personal endeavour filled with some clanker-slop however any issue reported is always welcome

## Release

Bump `version` in `manifest.json` (and add it to `versions.json`), then push to `main`. A workflow builds and publishes the release.

## Build

`npm install && npm run build`. Run the tests with `npm test`.

## Thanks

- Made from the inventory mode of [Raf](https://github.com/kl012007/Obsidian-raf) (MIT). Both can be used in the same vault.
- [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT) reads the barcodes.
- [fflate](https://github.com/101arrowz/fflate) (MIT) packs and unpacks Excel files and zips.

## License

[MIT](LICENSE)
