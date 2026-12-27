import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { environment: "happy-dom", server: { deps: { inline: [/\.wasm$/, "obsidian-lan-link"] } } },
  resolve: { alias: { obsidian: new URL("./tests/obsidian.ts", import.meta.url).pathname } },
  plugins: [
    {
      // As in the build: the barcode reader's engine is part of the code.
      name: "wasm-bytes",
      enforce: "pre",
      load: (id) => (id.endsWith(".wasm") ? `export default new Uint8Array(Buffer.from(${JSON.stringify(readFileSync(id).toString("base64"))}, "base64"))` : null),
    },
  ],
});
