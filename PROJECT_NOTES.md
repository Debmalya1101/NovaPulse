# NovaPulse Desktop — Project Notes

Single source of project documentation. Keep this file updated with every change.

- **Source of the migration:** `c:\My-WorkSpace\PostMan Alt\api_client_v2.html` (single-file web app, v3.1). **Not modified.**
- **This project:** `c:\My-WorkSpace\NovaPulse-Desktop` — standalone Electron desktop app.
- **API-details folder (default):** `C:\Users\debmalya_dutta\Downloads\API Test` — configured in ONE place: [novapulse.config.json](novapulse.config.json).

---

## 1. Quick start

```powershell
cd c:\My-WorkSpace\NovaPulse-Desktop
npm.cmd install          # once (PowerShell blocks npm.ps1 on this machine -> use npm.cmd)
npm.cmd start            # builds offline assets (vendor + Tailwind) and launches the app
npm.cmd run dev          # launch without rebuilding assets
npm.cmd test             # unit tests (converter + file store), incl. a read-only check of the real API folder
npm.cmd run test:e2e     # end-to-end smoke test against a TEMP COPY of the API folder + local test server
npm.cmd run pack         # unpacked Windows build  -> dist\win-unpacked\NovaPulse.exe
npm.cmd run dist         # NSIS installer + portable .exe -> dist\
npm.cmd run dist:portable  # portable .exe only -> dist\NovaPulse <version>.exe
```

App icon: [Designer.png](Designer.png) (project root) — electron-builder converts it to the Windows icon of the .exe, portable and installer (`build.win.icon`); in development (`npm start`) the window uses it directly. Replace the file (square PNG, ≥ 256×256) and rebuild to change the icon.

If `node_modules\electron\dist\electron.exe` is missing after install (download blocked), run `node node_modules\electron\install.js`.

No browser, Live Server, local web server, backend or database is needed. Network is used only when you send a request.

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Renderer["Renderer (sandboxed, contextIsolation, no Node)"]
    UI["index.html + app.js<br/>(original UI/logic)"]
    SBX["sandbox.html iframe<br/>(pre/post scripts, opaque origin)"]
  end
  P["preload.js<br/>contextBridge: window.novapulse"]
  subgraph Main["Main process (Node)"]
    IPC["ipc.js<br/>(sender + input validation)"]
    HTTP["http.js<br/>net/session.fetch, SSE parser"]
    STORE["collections-store.js<br/>(API folder <-> collections)"]
    PM["postman.js<br/>(Postman v2.1 converter)"]
    ST["state-store.js<br/>(state.json)"]
    CFG["config.js<br/>(novapulse.config.json)"]
  end
  UI -- postMessage --> SBX
  UI --> P --> IPC
  IPC --> HTTP --> NET[("Your APIs<br/>(localhost etc.)")]
  IPC --> STORE --> PM
  STORE --> DIR[("API-details folder<br/>*.json (Postman v2.1)")]
  IPC --> ST --> DATA[("%APPDATA%/NovaPulse<br/>state.json")]
  CFG --> STORE
```

- The renderer is the original app's HTML/CSS/JS, split into files. Browser-only plumbing (localStorage, `fetch`/XHR, `EventSource`, `<a download>`, `prompt`/`confirm`, `navigator.clipboard`) now goes through `window.novapulse` (preload).
- **All network I/O happens in the main process** (`http.js`) via Chromium's network stack (`session.fetch`) → no CORS, system proxy + Windows certificate store honoured, forbidden-header restrictions of browsers don't apply. The renderer's CSP has `connect-src 'none'`.
- The UI is served from a custom privileged `app://novapulse/` protocol (not `file://`), with path-traversal protection.

### Project structure

```
NovaPulse-Desktop/
├─ package.json                 scripts, pinned devDependencies, electron-builder config
├─ novapulse.config.json        ★ central configuration (apiDetailsDir, ...)
├─ tailwind.config.js           theme: colours are the Ribbon tokens (CSS variables), no stock Tailwind palette
├─ .hallmark/backup-src/        copy of src (minus vendor), package.json and tailwind.config.js taken before the 2026-11-27 redesign (no git repo)
├─ PROJECT_NOTES.md             this file
├─ scripts/build-vendor.js      copies Monaco (min/vs) + fonts from node_modules into src/renderer/vendor
├─ src/
│  ├─ main/
│  │  ├─ main.js                lifecycle, window, app:// protocol, security handlers, menu, flush-on-close
│  │  ├─ config.js              config file resolution/expansion/update
│  │  ├─ ipc.js                 all IPC handlers (validated)
│  │  ├─ http.js                HTTP + SSE bridge
│  │  ├─ collections-store.js   reads/writes collection files, watcher, rename/trash
│  │  ├─ postman.js             lossless Postman v2.1 <-> NovaPulse model, environments (pure, unit-tested)
│  │  ├─ curl.js                curl command parser for import / paste (pure, unit-tested)
│  │  ├─ state-store.js         state.json, window-state.json, history.json, responses.json
│  │  └─ fs-util.js             atomic writes
│  ├─ preload/preload.js        contextBridge API (window.novapulse)
│  └─ renderer/
│     ├─ index.html             markup (dialogs, API-folder modal, shell), strict CSP
│     ├─ styles.css             Hallmark stamp + component styles (buttons, fields, tabs, modals, JSON/Monaco hosts), all colours via tokens
│     ├─ tokens.css / base.css  Hallmark Ribbon (two-in-the-morning) tokens (palette, metal, shadows, type, spacing, motion) and base rules; imported by styles.css
│     ├─ app.js                 original logic, ported (markup strings use the token classes + Material icons)
│     ├─ sandbox.html/.js       isolated script runner (pm API)
│     ├─ tailwind.input.css     Tailwind entry
│     └─ vendor/                GENERATED (git-ignored): tailwind.css, fonts, monaco
└─ test/
   ├─ unit/postman.test.js      node:test unit tests
   └─ e2e/smoke.main.js         Electron end-to-end smoke test (artifacts in test/e2e/.tmp, git-ignored)
```

---

## 3. Configuration

Single file: **`novapulse.config.json`**. This is the only place the API-details path is defined (code never hardcodes it).

| Key | Default | Meaning |
|---|---|---|
| `apiDetailsDir` | `C:\Users\debmalya_dutta\Downloads\API Test` | Folder with collection JSON files. `%ENV%`, `${ENV}` and a leading `~` are expanded. Empty → `Documents\NovaPulse\API Collections`. Created if missing. |
| `dataDir` | `""` → `%APPDATA%\NovaPulse` (Electron `userData`) | Where `state.json` (environments, globals, global headers, tabs, UI state), `window-state.json`, `history.json` (request history) and `responses.json` (restored response tabs) live. |
| `watchApiDir` | `true` | Reload collections automatically when files in the API folder change externally. |
| `requestTimeoutMs` | `1800000` (30 min) | Per-request timeout for HTTP and MCP calls (SSE streams have none). Configs still holding the old v3.1.0 default `120000` are upgraded to 30 min automatically on startup; any other value you set is respected. |
| `maxResponseMB` | `256` | Responses larger than this are stopped and reported (protects memory). |
| `scriptTimeoutMs` | `15000` | A pre/post script that keeps the script runner busy this long (e.g. an endless loop) is stopped. Waiting for `pm.sendRequest` doesn't count. |
| `insecureHosts` | `[]` | Hosts for which self-signed/invalid HTTPS certificates are accepted (`localhost`, `*.dev.local`, …). Every other host keeps full certificate checks. |
| `allowedUnsafePorts` | `[]` | Ports Chromium normally blocks (`ERR_UNSAFE_PORT`, e.g. 6000). Applied at startup → needs a restart (the app offers it). |
| `maxResponseTabs` | `20` | Oldest finished response tabs are closed beyond this. |
| `historyLimit` | `200` | Request history entries kept (`0` = history off). |
| `restoreResponses` | `true` | Restore response tabs after a restart (bodies up to 1 MB each, 20 MB total). |

All keys except `apiDetailsDir`/`dataDir` are editable in the app: header button **🛠️** (or *File → Settings…*, Ctrl+,). Saving writes them back to the active config file, keeping other keys.

**Which config file is used** (`config.js`):
1. `NOVAPULSE_CONFIG` environment variable, if set.
2. Development (`npm start`): `novapulse.config.json` in the project root.
3. Packaged: `novapulse.config.json` next to the `.exe` if present (portable override), otherwise `%APPDATA%\NovaPulse\novapulse.config.json`, seeded on first run from the bundled default.

The folder can also be changed in the app: header button **📂** → *Change Folder…* (writes `apiDetailsDir` back to the active config file, preserving other keys). *Help → About* and the 📂 modal show the active config path.

---

## 4. API-details folder integration

**Findings from analysing `C:\Users\debmalya_dutta\Downloads\API Test`:**
- Contains `ECLIPSE_GUI.json` (141 requests in folders BUB/MAC/…; 91 use `bearer {{TOKEN}}`; 52 raw-JSON bodies, some with CRLF inside the JSON strings; 1 `formdata`; 1 `Login` post-script that sets `TOKEN` via `pm.collectionVariables.set`) and `My_Workspace.json` (empty).
- They were written by the original app's 💾 *Save to disk* (`saveDisk` → `expItems`): Postman v2.1, one file per top-level collection, file name = collection name with non `[A-Za-z0-9_-]` chars replaced by `_`, `info._postman_id` = collection id, no item ids, URL as `url.raw` only, LF line endings.
- The original app only **wrote** there (manual button); it never read the folder back — collections lived in browser `localStorage` (`np31`).

**Now:**
- On startup the app reads every `*.json` in the folder (non-recursive). Each Postman collection = one top-level collection in the sidebar (🗂️ icon). Files that aren't valid collections are listed as warnings and **never modified, deleted, or overwritten** (their names are reserved).
- Every change (add/edit/move/duplicate/delete request or folder, rename, import, new collection) is saved automatically (300 ms debounce, plus flush on window close / reload) — only files whose content actually changed are written, atomically (temp file + rename).
- **Viewing requests never rewrites files** (verified on all 141 requests by the e2e test).
- New collection (sidebar footer *+ Collection*, context menu, import, dragging a folder to the top level) → new `<Name>.json`. Renaming a collection in the app renames its file (only if the name was changed in the app, never because another tool edited the JSON). Deleting a collection moves its file to the **Recycle Bin**, and only if the file on disk is still exactly what the app wrote.
- External edits (another editor, Postman export, git pull) are detected by a folder watcher and reloaded; the open request is reloaded only if its own file changed.
- Collection order, collapsed folders, open tabs and environments are UI/app state, stored in `state.json` — not in the API files.

**File format (Postman v2.1, still importable by Postman):**
- Standard fields: `info`, `item[]` (folders have `item`), `id` (standard Postman item id — added on first write so tabs survive restarts), `request.method/header/url{raw,query}/body/auth`, `event` (prerequest/test), `response`.
- Items without an id get a **deterministic** id (hash of file + position) so nothing is rewritten just to add ids.
- NovaPulse-only settings are stored in an optional per-request `_novapulse` block, **written only when non-default**:
  - `method`: `"MCP"`/`"SSE"` (Postman method is `POST`/`GET`)
  - `auth`: custom token prefix / header name (e.g. `ZenApiKey`, `X-Auth-Token`) and values of inactive auth types
  - `body`: inactive JSON/raw text (Postman holds only one raw text)
  - `url`: exact URL-bar text when query params exist
  - `mcpCfg`: MCP method/params/custom name
- Standard Postman fields always win over `_novapulse` hints (so external edits are respected).
- Postman data the UI doesn't edit is carried through untouched: descriptions, saved example `response`s, `protocolProfileBehavior`, URL path `variable`s, unsupported auth types (oauth2, …), unsupported body modes (file/graphql), folder/collection-level `auth`/`event`/`variable`, extra `info` keys.

**Migrating environments/globals/global headers from the old browser app** (they lived only in browser `localStorage`): open the old app in the browser, press F12 → Console → run `copy(localStorage.getItem('np31'))`, then in NovaPulse Desktop click 📥 Import and paste. Collections already present in the API folder are skipped (matched by id); environments are merged by name; globals and global headers are merged.

---

## 5. Existing features preserved

All features of `api_client_v2.html` v3.1 are kept with the same UI/UX:
- Collections tree: folders/subfolders, search (name/URL), collapse, drag & drop reorder/move with drop indicators, context menu (add request / MCP / subfolder, rename, duplicate, delete), request counter, resizable sidebar (width persisted).
- Request tabs (open/close/switch, restored on restart).
- Methods GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS + **MCP Call** + **SSE Stream**; colour-coded methods.
- URL bar with `{{variables}}`, Enter / Ctrl+Enter to send, Ctrl+S to save, Stop button.
- Params, Headers (with inherited-global-headers panel and badge), Body (None/JSON/Form Data/URL Encoded/Raw, Monaco editors; the JSON editors do not flag `{{var}}`), Auth (Token auth with prefix pills Bearer/Token/ZenApiKey/ApiKey/JWT/none + custom prefix, custom header name, live preview; Basic; API Key in header/query).
- Pre-request / post-response scripts: `pm.variables`, `pm.environment`, `pm.globals`, `pm.collectionVariables`, `pm.info.requestName`, `pm.response.{code,status,headers,responseTime,text(),json()}`, `pm.test`, `pm.expect(...).to.{equal,eql,be.a/above/below,not.equal,include,have.property/lengthOf/status}`, `console.*`.
- Environments (add/delete/switch) and global/collection variables.
- Global headers modal: quick presets, enable/disable, scope, copy as JSON, header & tab badges; request headers override globals.
- Response panel: status/time/size, response body in a read-only Monaco viewer (pretty-printed JSON with line numbers, code folding, expand/collapse-all button, JSON colours), text search with highlights and JSONPath filter, copy raw, headers table, test results, console, MCP stream view, resizable split.
- Binary responses (zip, office, pdf, images, …) detected and saved as files.
- MCP: connect (Streamable HTTP / SSE) with custom headers, server badge, tools/resources/prompts list, tool/resource/prompt execution modal, *Save as request*, MCP config tab with method list, custom method, params editor, request id, templates.
- Import (Postman v2.x collection or NovaPulse workspace JSON, file or paste), Export (Postman v2.1), 💾 save all collections to a chosen folder.
- Toasts, dark "nova" theme, fonts, layout.

---

## 6. New features (desktop edition)

- Native Windows desktop app (Electron), works fully offline; Tailwind, fonts and Monaco bundled locally (no CDN).
- Collections live in, and auto-sync with, the API-details folder; live reload on external changes.
- 📂 **API Details Folder** modal: current folder, loaded files, unreadable-file warnings, *Change Folder…*, *Open in Explorer*, *Reload from Disk*, *Show Config File*.
- *+ Collection* (sidebar footer and collection context menu), *Show File in Explorer* for collections.
- Form-data **file uploads** (File rows have a 📎 picker; file is read and sent by the main process).
- Global header scope **“Env: <name>”** now actually restricts a header to that environment.
- Postman dynamic variables `{{$guid}}`, `{{$randomUUID}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`; variable names may contain `-` and `.`.
- `pm.response.headers.get(name)` (case-insensitive), `pm.environment.unset`, `pm.globals.unset`.
- SSE Stream requests now send global headers, auth and query params (impossible with `EventSource`), show named events, response headers, and an *ENDED* state.
- MCP SSE transport follows the spec (GET stream → `endpoint` event → POST; responses delivered on the stream), with fallback to the old `<url>/message` behaviour.
- Binary responses: auto-saved to Downloads (like the browser did) + *Show in Folder* + *Save As…*.
- Window size/position remembered; single-instance lock (prevents two instances racing on the same files); app menu (File: open API/data folder, show config; View: reload F5, DevTools, zoom; Help: About).
- Configurable request timeout (default 30 min, see §3); no CORS limitations.
- **Response tabs** (one per request): every request gets its own response tab (method, name, status code / ERR / STOPPED / ENDED, spinner while running, ✕ to close). Re-sending reuses the request's tab; switching request tabs shows that request's response tab if it has one; clicking a response tab shows that response without changing the editor. Each tab keeps its own body (text model, scroll and fold state), headers, tests, console and MCP stream.
- **Concurrent requests**: a long-running request no longer blocks the app — open another request and send it while the first is still running. Send/Stop reflect the request open in the editor; Stop (or closing its response tab) aborts that request only. Requests are snapshotted at send time, so editing or switching tabs mid-flight can't change what is sent or which tab receives the result. Completion toasts include the request name.
- Live elapsed timer (⏳ 2m 05s) for running requests; durations ≥ 1 min shown as `Xm YYs`.
- In-app confirm/prompt dialogs (Enter/Esc).

### Added 2026-10-27

- **Edit conflicts are detected.** If a collection file was changed by another program (VS Code, git pull, …) while NovaPulse has unsaved edits to it, a dialog asks: *Keep mine* (overwrite the file) or *Use disk version* (discard the app's edits). Nothing is overwritten silently any more.
- **Save indicator** next to each collection in the sidebar: ✓ saved (hover = file + time), ⚠ red = save failed (hover = reason), ⚠ orange = conflict.
- **Large responses**: the Monaco viewer virtualises lines, so big bodies stay responsive. JSON up to 10M characters is pretty-printed; above that it is shown as received (with a note), and above 20M characters only the first 20M are displayed, with *Save to file…*; *Copy* still copies everything. Responses above `maxResponseMB` are refused with a clear error. At most `maxResponseTabs` response tabs are kept.
- **Scripts can't freeze the app**: pre/post scripts run in a Worker inside the sandbox; one that stays busy longer than `scriptTimeoutMs` is stopped ("Script stopped: busy for more than Ns") and the next script works normally. Scripts may use `await`.
- **`pm.sendRequest`** (Postman style: URL string or `{url, method, header, body:{mode:'raw'|'urlencoded'|'formdata'}}`, callback `(err, res)` or `await`). `{{variables}}` in it are resolved; the call goes through the main process like any request. Also `pm.variables.replaceIn()`, `.has()`.
- **Self-signed HTTPS** allowed per host (`insecureHosts`), and **unsafe ports** (`allowedUnsafePorts`).
- **Settings screen** (🛠️, Ctrl+,): timeout, max response size, script busy limit, response tabs, history size, restore responses, watch folder, TLS hosts, ports.
- **Request history** (sidebar *History* tab, Ctrl+H): every send with method, URL, status, time. Click = open the request; ↻ = send again (the version that was sent); ⧉ = save a copy as a new request; ✕ = remove; *Clear history*. Stored in `history.json` in the data folder; searchable with the sidebar search box.
- **cURL**: *cURL* button next to Send (Ctrl+Shift+C) copies the request as a bash curl command (variables, global headers and inherited auth resolved; scripts not run). Paste a curl command into the URL bar to fill the open request, or into *Import* to create a new one. Understands bash, Windows cmd (`^"`), `$'...'`, `-H -d --data-raw --data-urlencode -F -u -X -I -G -A -e -b --json`.
- **Response search**: box in the response header (Ctrl+F). Text search highlights matches (Enter / Shift+Enter = next / previous, opens collapsed JSON nodes). Starting with `$` runs a JSONPath filter, e.g. `$.items[*].id`, `$..name`, `$.items[?(@.status=='ok' && @.n>2)]`, `$[0:5]`.
- **Folder & collection settings** (right-click a folder/collection → *Settings*): auth (Token with custom prefix/header, Basic, API Key, No auth, Inherit), pre/post scripts, and collection variables. Saved in standard Postman fields of the collection file.
  - Requests now have **Auth → Inherit** (Postman's default: a request without its own auth in the file). The Auth tab shows where the inherited auth comes from. New requests default to *Inherit*.
  - Scripts run collection → folder(s) → request (pre and post), as in Postman.
  - Collection variables are initial values: precedence is collection variables < globals < active environment. `pm.collectionVariables.set` still stores the value with the globals (so files aren't rewritten by scripts).
  - Sidebar badges: 🔑 folder has auth, 📜 folder has scripts.
- **Path variables**: `/:id` segments in the URL get a *Path Variables* table on the Params tab; values support `{{variables}}`; saved as Postman `url.variable`.
- **Response tabs are restored** after a restart (`responses.json` in the data folder).
- **Keyboard shortcuts** (F1 or ⌨️ shows the list): Ctrl+Enter send, Ctrl+. stop, Ctrl+S save, Ctrl+N new request, Ctrl+W close tab, Ctrl+Tab / Ctrl+Shift+Tab switch tabs, Ctrl+L URL bar, Ctrl+Shift+C copy cURL, Ctrl+F find in response, Ctrl+Shift+F search collections, Ctrl+H history, Ctrl+, settings, Esc closes dialogs. *Help → Keyboard Shortcuts* in the menu.
- **Postman environment import/export**: ⚙️ Variables → *📥 Import* / *📤 Export* (and *Export globals*); environment files also work in the main *Import* dialog. Disabled values are skipped; an environment with the same name is merged.

---

## 7. Bugs / issues found and fixes

| # | Issue (original app unless noted) | Fix | Why |
|---|---|---|---|
| 1 | `esc()` didn't escape `"`/`'`; values like `{"a":"b"}` in header/param/variable inputs were truncated on render and then **saved truncated** | `esc()` escapes `& < > " '` | data corruption |
| 2 | `prompt()` is unsupported in Electron; `confirm()` causes input-focus loss on Windows | Promise-based in-app dialogs | required for desktop |
| 3 | Export lost query params (only `url.raw` without params), API-key auth, inactive data; custom token prefix exported as a hardcoded `{{token}}` header; SSE exported as invalid method | Lossless converter (`postman.js`) used for files and exports | round-trip fidelity |
| 4 | Importing Postman URLs with `url.query` duplicated params (raw already contained them) | Query split from raw when `url.query` is used | duplicate params |
| 5 | Form-data “File” type sent the path as text | Real multipart file upload + picker | feature didn't work |
| 6 | **XSS**: MCP server tool names/descriptions/enum values injected unescaped into HTML / inline `onclick` JSON | Escaped everywhere; items referenced by index | untrusted server data |
| 7 | Environment names unescaped in `<select>` | escaped | XSS/markup break |
| 8 | Global header scope “Env” had no effect | Scope bound to a named environment | broken feature |
| 9 | Global-headers and Variables modals discarded typed (unsaved) rows when adding/removing a row; `addVar` key collision could silently not add | Sync DOM → state before re-render; unique keys | lost edits |
| 10 | Invalid URL (`new URL` throw) escaped the try/catch → silent unhandled rejection | Inside try; error shown | no feedback |
| 11 | `startsWith('http')` treated hosts like `httpbin.org` as having a scheme; `localhost:8080` defaulted to https | `http://` for localhost/127.x/[::1], `https://` otherwise | wrong scheme |
| 12 | Basic auth `btoa` threw on non-Latin-1 characters | UTF-8 safe encoding | crash |
| 13 | Header overrides were case-sensitive (duplicate `Content-Type`/`Authorization`) | Case-insensitive merge | duplicate headers |
| 14 | MCP Call parsed params before the pre-script ran (pre-script variables ignored) | Pre-script first | wrong values |
| 15 | Requests could be dropped at the root level (became pseudo collections) | Only folders allowed at root | invalid tree / no file mapping |
| 16 | Loading a request without `body`/`auth` kept the previous request's editors → saved into the wrong request | Always reset fields | cross-request data leak |
| 17 | Renaming didn't refresh tab titles; Duplicate ignored unsaved edits of the active request | Fixed | stale UI |
| 18 | MCP Config/Stream tabs stayed selected after switching to a normal method | Switch back to Params/Body | stale UI |
| 19 | SSE Stream couldn't send headers/auth/params | Main-process SSE client | `EventSource` limitation |
| 20 | MCP SSE transport didn't implement the spec handshake | Implemented with fallback | interoperability |
| 21 | 📤 Export always exported the first collection | Exports the active request's collection | wrong data |
| 22 | Post-script errors in MCP calls weren't shown as a failed test | Unified with HTTP path | consistency |
| 23 | *(found during migration)* CodeMirror normalises CRLF → LF, so just viewing a request with CRLF in its body rewrote the collection file | Keep stored text when only line endings differ | no spurious writes |
| 24 | *(found during migration)* After an external edit of a collection name, the next save would rename the file | Rename only when renamed in the app | surprising file renames |
| 25 | *(found during migration)* Chromium `ERR_UNSAFE_PORT` for some ports | Documented (limitations) | — |
| 26 | *(user report)* Requests taking > 120 s failed with a timeout (local APIs with large data can take 20+ min) | Default timeout 30 min, old default migrated, message shows minutes and the config key; MCP SSE-transport waits use the same timeout (were 60/120 s) | long-running APIs |
| 27 | *(found while adding response tabs)* Pre/post scripts read `pm.info.requestName` and the form at completion time, so switching tabs during a request could run the wrong post-script | Request snapshot taken at send time | correctness with concurrent requests |
| 28 | Ctrl+Enter in the URL bar sent the request twice (URL-bar Enter handler + global shortcut; the second was ignored only because the first was still running) | URL-bar Enter ignores Ctrl/Cmd | duplicate send |
| 29 | The "file(s) could not be read" warning repeated on every external reload | Shown only when the set of unreadable files changes or on an explicit reload | noise |
| 30 | Saving a NovaPulse request with auth "None" removed `auth` from the file, which Postman reads as *inherit* | "None" is written as `{"type":"noauth"}`; *Inherit* is a separate choice | Postman compatibility |
| 31 | A write error on one collection file aborted saving all the others | Errors are collected per file and shown; other files are still saved | partial saves |

Removed: the `file://` origin warning banner and `python -m http.server` hint — irrelevant in the desktop app (no web server needed).

---

## 8. Security (Electron)

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`; minimal `contextBridge` API, no Electron objects exposed, listeners return unsubscribe functions.
- Every IPC handler checks the sender is the app's top-level frame at `app://novapulse/`; inputs validated (URL scheme limited to http/https so `file://` can't be fetched; file names validated against path traversal).
- CSP: `default-src 'none'`, scripts only from the app (`'unsafe-inline'` is required for the original inline `on*` handlers; no `eval` in the main page), `connect-src 'none'` (renderer has no network).
- User scripts (pre/post) run in a **sandboxed iframe** (`sandbox="allow-scripts"`, opaque origin, own CSP) with no access to `window.novapulse`, the app DOM, Node, or the network. Variable changes are returned as operations and applied by the app. (Imported collections can contain scripts; they can no longer reach app APIs.) The code itself runs in a Worker started by that iframe (inherits its CSP: no network), watched by a ping/pong watchdog. `pm.sendRequest` is the only way out: the request is relayed to the app and performed by the main process (http/https only), and only while that script run is active.
- Navigation, new windows, `<webview>`, permission requests (camera, notifications, …) and implicit downloads are denied.
- API requests use a separate in-memory session partition (`novapulse-http`): no cookies/cache persisted, isolated from the UI. Certificate checks can only be relaxed per host via `insecureHosts` (certificate verify proc on that partition only).
- Single-instance lock.

---

## 9. Important technical decisions

- **Keep the original JS** (global functions + inline handlers) instead of refactoring to modules, to preserve behaviour 1:1; changes are surgical and listed above.
- **Postman v2.1 as the on-disk format** (what the folder already contains) + optional `_novapulse` extension instead of a private format → files stay importable by Postman and diff-friendly.
- **Main-process HTTP via Chromium (`session.fetch`)** instead of Node's undici: honours Windows proxy settings and certificate store (corporate networks), and mirrors browser behaviour of the original.
- **Deterministic ids** for items without ids → no mass rewrite of existing files on first launch.
- **Folder/collection settings as model fields** (`auth`, `preScript`, `testScript`, `vars`) derived from the Postman fields; on save they are written back only when they differ from what the file had, so untouched files stay byte-identical.
- **Conflict detection** compares the file on disk with what NovaPulse last read/wrote before every write; on external change the app asks the main process to serialise its own copy and compares it with the previous file content to know whether it really had unsaved edits.
- **Atomic writes** + write-only-when-changed + Recycle Bin for deletions + foreign-file protection + "empty list never wipes the folder" guard.
- **App state (environments, globals, global headers, tabs, UI)** in `state.json` in the data dir — not in the API folder (it's not API detail and differs per machine). Configurable via `dataDir`.
- Tailwind compiled at build time (v3.4, same major as the CDN build) instead of the CDN runtime compiler.
- No runtime npm dependencies: everything the renderer needs is copied into `src/renderer/vendor` at build time.
- **`electronDist: node_modules/electron/dist`** in the builder config: packaging reuses the Electron runtime already installed by npm instead of re-downloading and unzipping the 158 MB Electron archive (that unzip step hung on this machine).

---

## 10. Dependencies (all devDependencies, pinned)

| Package | Version | Purpose |
|---|---|---|
| electron | 44.6.0 | runtime |
| electron-builder | 26.15.3 | Windows packaging (NSIS + portable, x64) |
| tailwindcss | 3.4.19 | compile the original Tailwind classes to `vendor/tailwind.css` |
| monaco-editor | 0.58.0 | JSON/raw/script editors and the response viewer (AMD build `min/vs` copied to `vendor/monaco`, about 17 MB, loads lazily; workers start from blob URLs, so the CSP has `worker-src 'self' blob:` and `font-src data:`) |
| @fontsource/instrument-sans | 5.3.0 | Instrument Sans 400–500 (display: brand, titles, response figures), offline |
| @fontsource/figtree | 5.3.0 | Figtree 400–500 (UI body and labels), offline |
| @fontsource/jetbrains-mono | 5.3.0 | JetBrains Mono 400–500 (URLs, JSON, code), offline |
| @fontsource/material-symbols-outlined | 5.3.9 | Material Symbols Outlined icon font (ligatures, one woff2), offline |

Toolchain used: Node 26.12.1, npm 11.20.0, Windows (originally built with Node 24.11.1 / npm 11.6.2). System Node only runs the build/test tooling; the app itself runs on the Node bundled inside Electron, so upgrading system Node doesn't change the app runtime.

---

## 11. Testing

- `npm.cmd test` — 15 unit tests: lossless round-trip, standard Postman output, MCP/SSE mapping, disabled bodies, external edits win, unknown Postman data preserved, deterministic & sanitised ids, workspace import, **real API folder** files load/re-serialise without losing requests (read-only), file store (no-op saves, rename, trash, foreign files, empty-list guard), conflict detection + forced overwrite, inherit/noauth + folder auth/scripts/variables write-back, path variables, Postman environments, curl parsing (bash, cmd, `$'...'`, form, basic auth, urlencoded).
- `npm.cmd run test:e2e` — launches the real app on a temp copy of the API folder with a local test server: boot & offline assets, all requests loaded, unreadable file reported/untouched, browsing all requests doesn't modify files, full request (pre-script var in URL/body, global header, env-scoped header filtering, custom auth prefix, post-script tests, collection variable), script sandbox isolation, persistence to the collection file and `state.json`, quote-safe inputs, form-data upload, binary download, stop/abort, connection-error display, timeout, response tabs/concurrency, SSE, MCP (both transports, XSS escaping), variables modal, create/rename/delete collection files, root-drop guard, external file change reload, conflict dialog (keep mine / use disk), save indicator, inherited collection auth + folder scripts + collection & path variables, `pm.sendRequest`, endless-loop script stopped, large response + text search + JSONPath, size limit, copy/import cURL, history + re-send, restored response tabs, Postman environment import, settings saved, TLS host allow-list, restart prompt for ports, keyboard shortcuts, history/responses files written on close.
- Latest results (2026-11-27, after the Ribbon redesign): unit 15/15, e2e 68/68. Screenshot of the run is saved in `test/e2e/.tmp/run-*/screenshot.png`; `.hallmark/shot.js` (run with `node_modules\.bin\electron.cmd .hallmark\shot.js`) writes 16 screens (main, tabs, every modal, menu, toasts) to `.hallmark/shots/`.
- Packaging: `npm.cmd run pack` produced `dist\win-unpacked\NovaPulse.exe`; verified it launches (title *NovaPulse ⚡ API & MCP Client*), loads a copy of the API folder, closes gracefully with `state.json` flushed, and leaves the collection file byte-identical.
- The real API folder was never written by any test (unit test reads it; e2e and packaged checks use temp copies).

---

## 12. Known limitations

- Pre/post scripts: Postman subset (no `require`, no `pm.cookies`, no `pm.iterationData`). `pm.sendRequest` doesn't add global headers or auth automatically.
- No cookie jar (same as the original's cross-origin browser requests).
- Chromium-blocked “unsafe” ports (e.g. 1, 7, 9, 21–25, 6000, 6665–6669) fail with `ERR_UNSAFE_PORT` unless listed in Settings → *Allow unsafe ports* (restart needed).
- Self-signed/invalid HTTPS certificates are rejected unless the host is listed in Settings (`insecureHosts`).
- Folder/collection auth types other than Token/Basic/API Key/No auth (oauth2, digest, …) and GraphQL/file bodies are preserved in files but not sent/editable.
- Collection variables can be edited per collection; Postman folder-level variables are preserved but not used.
- Only top-level `*.json` in the API folder are read (no sub-folders).
- Credentials typed into auth fields (e.g. basic password, tokens) are stored in plain text in the collection files, as before. Prefer `{{variables}}`.
- No code signing configured (Windows SmartScreen may warn).
- `npm run dist` (NSIS installer + portable): on 2026-10-07 electron-builder stalled after downloading `nsis-resources` (extraction stall, likely AV/policy). With the cache now populated, `npm run dist:portable` built `dist\NovaPulse 3.1.0.exe` (≈ 101 MB) on 2026-10-27. If it stalls again, pre-populate `%LOCALAPPDATA%\electron-builder\Cache` or use the unpacked build (`npm run pack`). electron-builder may not print a final "done" line — check `dist\` for the .exe.
- Don't run two electron-builder processes at once — they deadlock on the shared cache.
- Restored response tabs keep bodies up to 1 MB (20 MB in total); MCP stream entries and binary contents are not restored (the saved file path is).
- Response search marks at most 2000 matches; the JSONPath filter supports a common subset (no functions or script expressions).
- Disconnecting MCP no longer stops unrelated *SSE Stream* requests (the original stopped the single global stream).
- Old browser `localStorage` data isn't migrated automatically (see §4 for the one-step manual import).

## 13. Future improvements

- Cookie jar per environment.
- Secret variables encrypted with Electron `safeStorage` instead of plain text in collection files.
- Multiple simultaneous MCP connections; reading sub-folders of the API folder; light theme.
- Replace inline event handlers with delegated listeners to drop `'unsafe-inline'` from the CSP.

---

## 14. Change log

- **2026-10-07** — Initial migration: project scaffold, main/preload/renderer split, API-folder sync, HTTP/SSE bridge, sandboxed scripts, offline assets, unit + e2e tests, packaging config, fixes #1–#25.
- **2026-10-07** — Packaging verified (`pack`), `electronDist` added; NSIS/portable build stall documented.
- **2026-10-07** — Request timeout 120 s → 30 min (with config migration); per-request response tabs with concurrent requests, live elapsed timer; e2e extended to 42 checks.
- **2026-10-27** — System Node upgraded to 26.12.1 (npm 11.20.0): no code changes needed; `build:assets`, unit 10/10 and e2e 42/42 verified.
- **2026-10-27** — Edit-conflict detection, per-collection save indicator, large-response handling + size limit + tab cap, scripts in a Worker with busy watchdog, `pm.sendRequest`, per-host self-signed TLS, unsafe ports, Settings screen, request history, cURL copy/paste/import, response text search + JSONPath filter, folder/collection auth/scripts/variables + Auth *Inherit*, path variables, restored response tabs, keyboard shortcuts, Postman environment import/export; fixes #28–#31. Unit 15/15, e2e 68/68.
- **2026-10-27** — App icon from `Designer.png` (exe, portable, installer, dev window); `npm run dist:portable` script; portable build verified with the new icon.
- **2026-11-27** — New logo in the Console theme: an N drawn as a route from an amber request node to a cool-blue response node that sends out two pulse rings, on a graphite tile (`build/icon.svg` → `build/icon.png` via `npm run build:icon`). Used for the exe/installer/portable icon (and so the shortcuts), the dev window icon and the top-bar mark. `Designer.png` is no longer referenced.
- **2026-11-27** — UI redesign with the Hallmark *Console* theme (graphite dark; amber = request side and primary action, cool blue = response side; Host Grotesk + Atkinson Hyperlegible Mono; hairline panels, no gradients/glass/glow). Emoji and glyph icons replaced by Material Symbols (`<i class="ms" data-i="name">`, the name sits in a data attribute so it never enters `textContent`). Tests summary text is now "N passed" / "N failed" (e2e assertions for that and for the old palette/font updated). Fonts: Inter and JetBrains Mono removed, Host Grotesk, Atkinson Hyperlegible Mono and Material Symbols added. Behaviour, ids and handlers unchanged.
- **2026-11-27** — Full redesign with the Hallmark *Ribbon* theme, two-in-the-morning colourway (blue-black night, one amber lit signal, aluminium parts lit from above, generated grain tile set as `--grain` by `initGrain()` in app.js). Fonts: Instrument Sans (display), Figtree (UI), JetBrains Mono (code); Host Grotesk and Atkinson Hyperlegible Mono removed. Recomposed: the sidebar, request and response areas are three rounded panels on the night ground; top-bar buttons grouped into machined clusters; sidebar tabs are a segmented switch with a metal cap; request/response tabs are pressed pills; the URL, method and Send sit in one recessed bed; the response reading is status, time and size as levels (figure over label); resizers are metal grips. Behaviour, ids and handlers unchanged; the only e2e edit is the font-load check now naming Figtree. Backup of the Console UI in `.hallmark/backup-console`, old screenshots in `.hallmark/shots-console`.
- **2026-12-18** — Notifications redesigned so they are not missed. Toasts stay top-right at the original compact size (max 420 px) with: a filled status icon, a title (Success / Failed / Warning / Info), the message at 16px, a tinted background with a glowing status-coloured edge, a close button and a countdown bar. Success and info stay 5 s, warnings 8 s, errors stay until dismissed. A toast waits while the pointer is on it and while the window is unfocused (the timer starts when you come back), identical messages replace each other, and at most 5 are shown. `toast(msg,type)` is unchanged.
- **2026-12-17** — Monaco in every code or JSON field: besides the request editors, the folder/collection pre and post scripts, the MCP connection headers (JSON) and the import box (JSON or curl, coloured by what is pasted) are now Monaco editors (`Ed.fsPre`, `Ed.fsTest`, `Ed.mcpH`, `Ed.imp`; heights `.mo-sm/.mo-md/.mo-lg`). The plain lists (insecure hosts, ports) stay textareas.
- **2026-12-17** — JSON editor and viewer rebuilt on the Monaco Editor (CodeMirror removed). Request editors (JSON body, raw body, pre/post scripts, MCP params) are Monaco instances in the Ribbon theme (colours read from the CSS tokens at startup, JetBrains Mono, resizable height, find widget, folding). The `{{var}}` placeholders are never flagged in JSON (validation is off), scripts only report syntax errors. The response Body is one shared read-only Monaco viewer with a text model per response tab: pretty-printed JSON with folding (the expand/collapse button folds to the first level), search highlights via the filter box (a match inside a folded block unfolds it), and a JSONPath filter that shows its result in the same viewer. Replaced: the clickable JSON tree and its 1 MB cutoff (*Show as JSON tree* is gone); inline JSON in MCP tool results and stream entries is now highlighted text without folding. Ctrl+Enter, Ctrl+L, Ctrl+H, Ctrl+. and F1 keep their app meaning inside editors; Ctrl+F is the Monaco find in request editors and the response filter in the viewer. If Monaco cannot load, the editors fall back to plain text fields. e2e: response text is read through `respText()` and the large-response check now expects the formatted viewer (69 checks).
- **2026-11-27** — Response strip while sending: the Status / Time / Size strip now shows from the moment a request starts. Time is a live counter in ms (updated every 100 ms, switching to `1m 05s` past a minute); Status and Size show a pulsing hourglass (`.pending`) until the response arrives. Previously the whole strip stayed hidden until the status existed, and the counter only ticked in whole seconds.
- **2026-11-27** — Custom tooltips: the native `title` popup is replaced by a themed tooltip (`initTips()` in app.js, `.tip` in styles.css). While the pointer (380 ms delay) or keyboard focus is on an element its `title` is parked in `data-tip` and restored on leave, so existing `title` attributes and `el.title = ...` keep working; a trailing shortcut such as `(Ctrl+,)` is shown as a key chip; the tip flips above near the bottom edge and clamps to the window. The "Headers +N" badge (`.gh-badge`) is now circular and the globe icon in "Inherited global headers" is aligned (it was a `display: block` label ignoring `flex`).
- **2026-11-27** — Dropdowns and response dashboard polish: every `select.inp` uses Chromium's customizable select (`appearance: base-select`, `::picker(select)`), so the open list is a themed panel with pill options instead of the native blue popup; the HTTP method list colours each method like the sidebar (GET/SSE green, POST/MCP cool, DELETE red, HEAD/OPTIONS muted) and groups MCP. The response reading is now one compact strip (status, time, size as small figures with inline labels, hairline dividers) instead of the large levels.
