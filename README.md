# API Table Studio

A Windows desktop app that calls any HTTP API, flattens the JSON response into a table, and exports it to CSV or JSON. No code, no account, no upload.

![Main window](docs/screenshots/main.png)

## Why

Getting JSON out of an API is easy. Turning it into something a human can scan, filter and hand to a spreadsheet is the slow part. Postman shows you raw JSON, Excel cannot call an endpoint, and the SaaS importers want your data on their servers.

API Table Studio does one thing: point it at an endpoint, get a table you can work with, export it.

## Features

- **Automatic flattening** — nested objects become `user.login`, object arrays become `labels[].name`, wrapper keys such as `data.list` are located without configuration.
- **Type-aware columns** — numbers get range filters, dates get a date picker and readable formatting, short repeated values get checkboxes. Free text, URLs and images stay display-only.
- **Column control** — resize by dragging the header edge, reorder by dragging in the column panel, hide what you do not need. Widths and order persist.
- **Row detail** — click a row to inspect its full JSON, useful for long fields.
- **Batch requests** — one parameter, many values, four requests in flight, merged into a single table with a source column.
- **Auto paginate** — walks `page` until a page comes back short or empty.
- **Variables** — define `{{host}}` and `{{token}}` once and reference them in the URL, params, headers and body.
- **cURL import** — paste a command from the browser network panel and the method, URL, headers and body are filled in.
- **Request history** — every request saved locally, starrable, click to restore and re-send.
- **Raw response** — collapsible JSON tree, original text, and response headers; copy or save the full body.
- **Export** — CSV or JSON, current view or all rows, comma / semicolon / tab, UTF-8 with BOM or GBK, blank or `NULL` for empty values.
- **Dark mode** — follows the system on first launch, remembered afterwards, including the window title bar.

## Requests do not go through a browser

The HTTP call is made by a native Rust client, so the browser same-origin policy does not apply. There is no CORS preflight, no mixed-content restriction, and no certificate annoyance. Endpoints that fail from a web page usually work here.

## Screenshots

| Request settings | Export |
| --- | --- |
| ![Settings](docs/screenshots/settings.png) | ![Export](docs/screenshots/export.png) |

![Dark mode](docs/screenshots/dark.png)

## Download

Prebuilt Windows x64 binaries live in [`release/`](release/):

| Build | File | Size | Notes |
| --- | --- | --- | --- |
| Installer | `ApiTableStudio-0.1.0-x64-setup.exe` | 2.4 MB | NSIS installer, adds a Start menu entry and an uninstaller |
| Portable | `ApiTableStudio-0.1.0-x64-portable.exe` | 5.5 MB | Single executable, nothing to install |

Both need the WebView2 runtime, which ships with Windows 10 and 11.

> Windows SmartScreen warns on first launch because the binaries are not code-signed. Choose **More info → Run anyway**.

## Tech stack

| Layer | Choice |
| --- | --- |
| Shell | Tauri 2 |
| Backend | Rust — `reqwest`, `serde_json`, `csv`, `encoding_rs` |
| Frontend | React 18, TypeScript, Vite |
| UI | Ant Design 5, `react-json-view-lite`, `react-resizable`, `@dnd-kit` |

## Getting started

Requires Node.js 18+ and a Rust toolchain.

```bash
npm install
npm run app:dev      # start Vite + Tauri in development
npm run app:build    # produce the installer under src-tauri/target/release/bundle
```

The Windows build produces both an NSIS installer and an MSI under `src-tauri/target/release/bundle/`.

## Project layout

```
src/                    React frontend
  App.tsx               main window, table, export
  components/           request settings drawer, key-value editor
  curl.ts               cURL command parser
src-tauri/
  src/lib.rs            Tauri commands: fetch, batch, paginate, image, export
  src/http.rs           HTTP client, JSON row extraction, header capture
  src/flatten.rs        JSON flattening and column type detection
  src/export.rs         CSV / JSON writers with encoding and delimiter options
```

## Limits

- JSON only. Server-rendered HTML pages have no JSON to read.
- Authenticated endpoints need a token or cookie supplied as a header.
- Requests carrying a timestamp or signature may not replay successfully.
- Anonymous endpoints are subject to their own per-IP rate limits.
- Auto refresh is throttled by the OS when the window is minimized.

## License

MIT