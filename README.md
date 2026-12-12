# JSON Studio

[Open JSON Studio](https://redteamgit.github.io/json-studio-pwa/)

JSON Studio is a browser-based JSON viewer and editor with a searchable tree, syntax highlighting, live validation, and offline support. It saves the current document, schema, and theme in browser storage. File processing happens on the device.

Open or drop a `.jsonl` or `.ndjson` file, or paste multiple JSON records on separate lines. The tree numbers records by source line. Formatting, copying, and exporting keep one record per line.

- **JSONC** accepts comments and trailing commas. Formatting and minifying preserve comments. Use the input format selector to enforce strict JSON when needed.
- **JSONPath** filters the tree and Raw view using RFC 9535 expressions. Text search works within the filtered output. Open **Build from an example** to select a field, operator, and comparison value. JSON Lines records are queried as a single array. Copy and download export the full document.
- **Schema** validates against a pasted or local JSON Schema. Draft 2020-12 is the default and draft-07 is supported when declared. JSON Lines errors include the source record line. References must resolve within the loaded schema or a bundled standard meta-schema.

Formatting and export retain the original number literals and duplicate keys. JSONPath and schema validation use JavaScript numbers and the last value for a duplicate key.

## Run locally

Run `npm start` with Node.js, then open http://localhost:4173. The browser bundle is included in `public`. To rebuild it after updating dependencies, run `npm ci` and `npm run build`.

## Deploy

Serve the `public` directory from any static host over HTTPS. The app also supports installation and offline use on localhost. Once the first online visit finishes, use **Install app** or your browser’s install command where available.

Increment the cache version in `public/sw.js` when deploying new app assets so existing installations can pick up the update.

GitHub Pages serves the `gh-pages` branch. After committing changes to `public` on `main`, publish them with `git subtree push --prefix public origin gh-pages`.
