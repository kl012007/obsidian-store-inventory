import esbuild from "esbuild";

// BRAT only downloads main.js, manifest.json and styles.css, so the barcode
// reader's WebAssembly file is embedded in main.js.
await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2020",
  minify: true,
  loader: { ".wasm": "binary" },
  outfile: "main.js",
});
