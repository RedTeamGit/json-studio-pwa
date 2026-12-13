# JSON Studio

[Open JSON Studio](https://redteamgit.github.io/json-studio-pwa/)

JSON Studio is a browser-based JSON viewer and editor with a searchable tree, syntax highlighting, live validation, and offline support. It saves the current document, schema, and theme in browser storage. File processing happens on the device.

Open or drop a `.jsonl` or `.ndjson` file, or paste multiple JSON records on separate lines. The tree numbers records by source line. Formatting, copying, and exporting keep one record per line.

- **JSONC** accepts comments and trailing commas. Formatting and minifying preserve comments. Use the input format selector to enforce strict JSON when needed.
- **JSONPath** filters the tree and Raw view using RFC 9535 expressions. Text search works within the filtered output. Open **Build from an example** to select a field, operator, and comparison value. JSON Lines records are queried as a single array. Copy and download export the full document.
- **Schema** validates against a pasted or local JSON Schema. Draft 2020-12 is the default and draft-07 is supported when declared. JSON Lines errors include the source record line. References must resolve within the loaded schema or a bundled standard meta-schema.

Formatting and export retain the original number literals and duplicate keys. JSONPath and schema validation use JavaScript numbers and the last value for a duplicate key.

## Open files from your operating system

1. Open [JSON Studio](https://redteamgit.github.io/json-studio-pwa/) in a supported desktop browser such as Chrome or Edge and choose **Install app**.
2. In your file manager, right-click a `.json`, `.jsonc`, `.jsonl`, or `.ndjson` file and choose **Open with → JSON Studio**. Allow file opening if the browser asks. Use your OS settings if you want JSON Studio as the default.

If JSON Studio is missing from **Open with** on Windows, check **Open with → Choose another app** for the full list. If it is absent there too, close the app and reopen it online so the browser can update its file associations. In Chrome, open `chrome://apps`, right-click **JSON Studio**, select **App settings**, and check that file handling is enabled. If the installed app still has no file associations, reinstall it from the live site. If the uninstall dialog offers to clear site data, leave that box unchecked to keep your saved document and schema.

Use **Open file** or drag and drop in browsers without OS file handling. [Browser compatibility](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/file_handlers#browser_compatibility)

## Run locally

Run `npm start` with Node.js, then open http://localhost:4173. The browser bundle is included in `public`. To rebuild it after updating dependencies, run `npm ci` and `npm run build`.

## Deploy

Serve the `public` directory from any static host over HTTPS. The app also supports installation and offline use on localhost. Once the first online visit finishes, use **Install app** or your browser’s install command where available.

Run `npm run build` before publishing app changes. The build stamps `sw.js` with the package version and an asset fingerprint so browsers can detect a new deployment.

GitHub Pages serves the `gh-pages` branch. After committing changes to `public` on `main`, publish them with `git subtree push --prefix public origin gh-pages`.

## App updates

The version beside **JSON Viewer** identifies the build you’re running and links to its GitHub release notes.

JSON Studio checks for updates when it opens, regains focus, or comes back online. It also checks periodically while visible. When the update has downloaded, choose **Restart now** to reload with your current document and schema, or **Later** to keep working. A waiting update also takes effect after you close all open JSON Studio tabs and app windows and reopen the app.

The update becomes available when GitHub Pages serves the new build. Installations from before the update prompt was introduced may need one close and reopen. Chrome and Edge manage updates to operating-system file associations separately.
