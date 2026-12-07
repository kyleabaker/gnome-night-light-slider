# GNOME Night Light Slider — Exhaustive Security, Architecture & EGO Quality Audit

- **Extension UUID:** `gnome-night-light-slider@kyleabaker.github.com`
- **Declared `shell-version`:** `["49", "50", "51"]` (`metadata.json:7`)
- **Declared `version`:** `2` (`metadata.json:8`) / `"1.0.0"` (`package.json:3`)
- **Audit Scope:** Full repository single-pass adversarial security, GNOME Shell lifecycle, `extensions.gnome.org` (EGO) compliance, fuzzing/edge-case, DRY architecture, and documentation review.
- **API Grounding Note:** `package.json:28` pins `@girs/gnome-shell` at `^50.0.4`, while `metadata.json:7` declares support for GNOME Shell `49`, `50`, and `51`. Any external GNOME Shell, GJS, GTK4, or Libadwaita behavior after March 2026 not directly provable from the repository files is explicitly annotated with `[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`.

---

## 1. Executive Threat Model & Attack Surface Map

### 1.1 Process Context & Trust Boundaries

GNOME Shell extensions do **not** run in a sandbox: `extension.js` and all modules under `src/` (except `prefs.js`) execute directly inside the privileged `gnome-shell` Wayland compositor / X11 window manager JS context (`GJS`). Inside `gnome-shell`, extension code has full access to `global.stage`, Clutter input events, `Main.panel`, `Gio.DBus.system`, `Gio.DBus.session`, filesystem APIs, and subprocess spawning with the user's full session credentials. Conversely, `prefs.js` executes out-of-process inside the `org.gnome.Extensions` / `gjs` GTK4 preferences host process, communicating with the compositor exclusively via `GSettings` (`dconf`).

| Boundary ID | Source (Lower Trust / External) | Destination (Privileged Sink) | Crossing Mechanism | Code Locations |
| :--- | :--- | :--- | :--- | :--- |
| **TB-1** | System D-Bus service `org.freedesktop.GeoClue2` (`geoclue` daemon + network/Wi-Fi/ModemManager location providers) | `gnome-shell` compositor JS heap, main loop, and `journald` | System D-Bus proxy calls (`GetClientAsync`, `call_sync`, `StartAsync`, `Location`, `Latitude`, `Longitude`) | `src/utils/geoClueLocation.js:60-120`, `src/utils/colorSettings.js:86-108` |
| **TB-2** | Unprivileged user-session processes / `prefs.js` / `dconf` database (`org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider`) | `gnome-shell` Quick Settings UI (`St.Label`, `St.DrawingArea`) and `logger` | `Gio.Settings` reads and `changed::*` signal callbacks | `extension.js:65-98`, `src/models/nlsQuickMenuToggle.js:89-92, 232-255`, `src/models/nlsQuickSettingsItem.js:82-100, 356-362`, `src/utils/colorSettings.js:128-145` |
| **TB-3** | Desktop/daemon `GSettings` schemas (`org.gnome.settings-daemon.plugins.color`, `org.gnome.system.location`, `org.gnome.desktop.interface`) | `gnome-shell` Cairo canvas math, schedule parser, and `Theme` color lookup | `Gio.Settings` (`get_boolean`, `get_uint`, `get_double`, `get_string`, `set_boolean`, `set_uint`, `bind`) | `src/models/nlsQuickMenuToggle.js:87-99, 204-229, 358-360, 413-416`, `src/models/nlsQuickSettingsItem.js:80, 350-355, 427, 440`, `src/utils/colorSettings.js:149-207`, `src/utils/theme.js:237-247` |
| **TB-4** | `gnome-shell` compositor (`NlsQuickMenuToggle`) | User session process execution & URI handler dispatch (`gnome-control-center`) | `Gio.AppInfo.launch_default_for_uri_async` and `Gio.AppInfo.create_from_commandline` | `src/models/nlsQuickMenuToggle.js:305-331` |
| **TB-5** | Extension runtime & `logger` | System journal (`systemd-journald`) readable by journal-privileged local groups / support logs | `console.log`, `console.debug`, `console.info`, `console.warn`, `console.error` | `src/utils/logger.js:47-87`, `src/utils/colorSettings.js:91-93, 172-174`, `tools/logs:7` |
| **TB-6** | GitHub API / npm registry / GitHub Actions tags (developer & user workstations / CI) | Local shell & release pipeline (`contents: write`) | `curl \| jq \| xargs` install snippet, `ncu -u`, mutable Action tags | `README.md:19-23`, `tools/update:7-16`, `tools/build:3`, `.github/workflows/ci.yaml:14-37`, `.github/workflows/release.yaml:16-57` |

### 1.2 Complete Entry Point Inventory

- **D-Bus Interfaces & Signals:**
  - Outbound System D-Bus (`Gio.DBus.system`) to `org.freedesktop.GeoClue2`:
    - `/org/freedesktop/GeoClue2/Manager` -> `org.freedesktop.GeoClue2.Manager.GetClient` (`src/utils/geoClueLocation.js:63-69`)
    - Dynamic `clientPath` -> `org.freedesktop.DBus.Properties.Set` (`DesktopId = 'org.gnome.Shell'`) via synchronous `Gio.DBus.system.call_sync` (`src/utils/geoClueLocation.js:73-87`)
    - Dynamic `clientPath` -> `org.freedesktop.GeoClue2.Client.Start` and `Location` property (`src/utils/geoClueLocation.js:90-99`)
    - Dynamic `locationPath` -> `org.freedesktop.GeoClue2.Location` (`Latitude`, `Longitude` properties) (`src/utils/geoClueLocation.js:106-115`)
  - Inbound D-Bus exports: **None** (no custom D-Bus service exported).
- **`GSettings` Schemas & Keys Read/Written:**
  - Extension schema `org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider`:
    - `enable-logging` (`b`), `invert-slider` (`b`), `status-automatic-active` (`s`), `status-automatic-inactive` (`s`), `status-custom-active` (`s`), `status-custom-inactive` (`s`) (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:7-49`, `extension.js:65-98`, `prefs.js:69-185`, `src/settings/data.js:42-75`, `src/models/nlsQuickMenuToggle.js:89-92, 232-255`, `src/models/nlsQuickSettingsItem.js:82-100, 356-362, 406-410`, `src/utils/colorSettings.js:128-145`).
  - System schema `org.gnome.settings-daemon.plugins.color`:
    - `night-light-enabled` (`b`, read/write/bound), `night-light-temperature` (`u`, read/write), `night-light-schedule-automatic` (`b`, read), `night-light-schedule-from` (`d`, read), `night-light-schedule-to` (`d`, read) (`src/models/nlsQuickMenuToggle.js:87, 94-99, 109-110, 204-229, 358-360, 413-416`, `src/models/nlsQuickSettingsItem.js:80, 350-355, 427, 440`, `src/utils/colorSettings.js:149-207`).
  - System schema `org.gnome.system.location`:
    - `enabled` (`b`, read) (`src/utils/colorSettings.js:161-162`).
  - System schema `org.gnome.desktop.interface`:
    - `accent-color` (`s`, read) (`src/utils/theme.js:237-240`).
- **Filesystem Reads/Writes:**
  - Synchronous compiled GSettings schema directory read via `Gio.SettingsSchemaSource.new_from_directory(schemaDir.get_path() || '', ...)` (`src/models/nlsQuickSettingsItem.js:82-90`).
  - No other direct runtime file reads/writes in JS modules.
- **Process / URI Spawning (`Gio.AppInfo` / `Gio.Subprocess` / `GLib.spawn_*`):**
  - `Gio.AppInfo.launch_default_for_uri_async('gnome-control-center://display', ...)` (`src/models/nlsQuickMenuToggle.js:310-327`).
  - `Gio.AppInfo.create_from_commandline('gnome-control-center display', 'Display Settings', Gio.AppInfoCreateFlags.NONE)` + `appInfo.launch([], context)` (`src/models/nlsQuickMenuToggle.js:318-325`).
  - Zero `Gio.Subprocess` or `GLib.spawn_*` calls in runtime JS.
- **HTTP / WebSocket (`Soup`), Environment Variables, Window Titles, Notifications, Clipboard:**
  - **None** in runtime JS (`Soup`, `GLib.getenv`, `Meta.Window`, `Main.messageTray`, and `St.Clipboard` are never imported or referenced).
- **`prefs.js` IPC:**
  - Out-of-process GTK4/Adw UI (`prefs.js:44-267`) mutating the extension `GSettings` keys via `src/settings/data.js:42-75`, observed asynchronously in `gnome-shell` over `dconf` `changed::*` signals.

### 1.3 Session Mode Exposure (`metadata.json`)

`metadata.json:1-9` omits `"session-modes"`, so GNOME Shell defaults the extension strictly to `["user"]`:

```json
{
  "name": "GNOME Night Light Slider",
  "description": "Add a slider for Night Light temperature to the Quick Settings menu.",
  "url": "https://github.com/kyleabaker/gnome-night-light-slider",
  "uuid": "gnome-night-light-slider@kyleabaker.github.com",
  "settings-schema": "org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider",
  "shell-version": ["49", "50", "51"],
  "version": 2
}
```

**Lock-Screen (`unlock-dialog`) Evaluation:**
Because `"unlock-dialog"` is **not** declared, GNOME Shell automatically invokes `extension.disable()` whenever the screen locks (transitioning `user` -> `unlock-dialog`) and invokes `extension.enable()` when unlocked (`unlock-dialog` -> `user`). **However**, our audit proved that **five distinct artifacts survive `disable()` and execute or remain resident during `unlock-dialog` while the screen is locked**:
1. **Orphan `GLib.timeout_add_seconds` GeoClue retry callbacks** (`src/models/nlsQuickMenuToggle.js:118-135`), which continue firing up to 35+ seconds after `disable()` and invoke synchronous `Gio.DBus.system.call_sync` on the lock-screen compositor thread (`[HIGH-01]`, `[HIGH-02]`).
2. **Started, unstopped GeoClue2 `Client` objects** bound to `gnome-shell`'s `Gio.DBus.system` bus connection claiming `DesktopId = 'org.gnome.Shell'` (`src/utils/geoClueLocation.js:69-98`), keeping hardware/network geolocation active while locked and multiplying by up to 4 leaked clients on every lock/unlock cycle (`[HIGH-01]`).
3. **Overwritten `GLib.idle_add` callbacks** in `NlsSystemIndicator._tryReplaceStockToggle()` (`src/models/nlsSystemIndicator.js:121-135`), which survive `GLib.Source.remove(this._initId)` if lock/disable occurs during startup polling (`[HIGH-03]`).
4. **Module-global `_cachedGeoclueLocation` and `_isEnabled` logger flag** (`src/utils/colorSettings.js:39`, `src/utils/logger.js:29`), retaining exact GPS coordinates in memory and keeping `journald` logging active during `unlock-dialog` (`[HIGH-04]`).
5. **Detached-lifecycle `Theme._accentProvider` `St.Widget`** permanently parented onto `global.stage` (`src/utils/theme.js:58, 68-80`) (`[MED-01]`).

---

## 2. Adversarial Security Audit (Attacker's Perspective)

### 2.1 Injection & Command Execution Surface

- **Dynamic Code Evaluation (`eval`, `new Function`, dynamic `import()`):** None present across the codebase.
- **Pango Markup Injection (`St.Label`):** Audited all `St.Label` assignments (`src/models/nlsQuickMenuToggle.js:121, 138, 149, 198, 221, 246, 262, 339, 400, 425`). All assignments write to `.text` (plain text) rather than `clutter_text.set_markup(...)`, neutralizing Pango XML/markup injection from user/GSettings template strings.
- **CSS Injection:** `stylesheet.css` is static; inline `.set_style(...)` / `style:` strings (`src/models/nlsQuickMenuToggle.js:157`, `src/models/nlsQuickSettingsItem.js:109`) contain hardcoded literals only.
- **Template Placeholder Replacement (`src/utils/colorSettings.js:72-76`):** `formatTemplate` uses `/\{(\w+)\}/g` (linear-time, ReDoS-safe regex) and guards property lookup with `Object.hasOwn(values, key)`, neutralizing `{__proto__}` / `{constructor}` substitution on template placeholders.
- **Command-Line App Launch & `$PATH` Resolution (`src/models/nlsQuickMenuToggle.js:318-325`):** In the fallback path of "Display Settings", `Gio.AppInfo.create_from_commandline('gnome-control-center display', ...)` resolves a bare executable name (`gnome-control-center`) via the compositor's `$PATH` rather than activating the canonical `.desktop` entry (`gnome-display-panel.desktop` via `Shell.AppSystem`), lacks a `Gio.Cancellable`, lacks a `Main.sessionMode.allowSettings` check, and invokes `appInfo.launch([], context)` outside any `try/catch` inside an async callback (`[MED-09]`).

### 2.2 Auth, Privilege & Boundary Bypasses

- **Privileged GeoClue2 `DesktopId = 'org.gnome.Shell'` Impersonation & Location Preference Bypass (`src/utils/geoClueLocation.js:73-87`, `src/models/nlsQuickMenuToggle.js:118-135`):**
  In GeoClue2 (`/etc/geoclue/geoclue.conf`), `org.gnome.Shell` is configured as a privileged system agent exempted from per-app authorization prompts when called from the `gnome-shell` process. Because extensions share `gnome-shell`'s PID and `Gio.DBus.system` connection, `getGeoclueLocation()` claims `DesktopId = 'org.gnome.Shell'` and calls `client.StartAsync()` **unconditionally on `enable()`** — even when the user has disabled `org.gnome.system.location` (`enabled = false`) or disabled `night-light-schedule-automatic` (`[HIGH-01]`).
- **GPS Coordinate Leakage to System Logs (`src/utils/colorSettings.js:91-93, 172-174`):**
  Whenever `enable-logging` is `true` (which any unprivileged process running under the user UID can silently toggle via `gsettings`, or which users enable when running `tools/logs`), exact latitude and longitude coordinates are logged to `systemd-journald` every 30 seconds (`[HIGH-04]`).

### 2.3 Malformed & Hostile Inputs

- **Prototype Property Collision on `ACCENT_COLOR_MAP` (`src/utils/theme.js:245`):**
  `ACCENT_COLOR_MAP[colorKey]` lacks `Object.hasOwn(ACCENT_COLOR_MAP, colorKey)`. Writing `'toString'`, `'valueOf'`, or `'constructor'` to `/org/gnome/desktop/interface/accent-color` in `dconf` returns `Function` instead of a 4-tuple array, throwing `TypeError` during iterable destructuring inside the Cairo `repaint` signal handler (`src/models/nlsQuickSettingsItem.js:303`) and bypassing `cr.$dispose()` at line 338 (`[HIGH-06]`).
- **Null/Undefined GeoClue Coordinates Poisoning Location Cache (`src/utils/geoClueLocation.js:112-115` -> `src/utils/colorSettings.js:89-97`):**
  If `LocationProxy` property reads return `null`/`undefined` (e.g., TOCTOU race when GeoClue rotates Location objects or D-Bus policy denies property reads), `{ lat: null, lon: null }` is truthy, poisoning `_cachedGeoclueLocation`, halting startup retries, and causing `calculateSunTimes(null, null)` (`src/utils/sunCalculator.js:35-36`) to silently compute Null Island (`0°N, 0°E`) sunrise/sunset shifted by local timezone (`[MED-10]`).
- **Unclamped Numeric `GSettings` Values (`night-light-temperature`, `night-light-schedule-from`, `night-light-schedule-to`):**
  - `night-light-temperature` (`uint32` without schema `<range>`): Values outside `[1700, 4700]` (such as standard daylight `6500` or `UINT32_MAX`) produce unbounded `this._value` in `Temperature.normalize()` (`src/utils/temperature.js:48-51`), rendering the Cairo thumb off-canvas (`src/models/nlsQuickSettingsItem.js:277-278`) (`[MED-05]`).
  - `night-light-schedule-from` / `to` (`double` without schema `<range>`): `NaN`, `Infinity`, or values outside `[0, 24)` bypass `try/catch` in `src/utils/colorSettings.js:197-206` and render `"Turns on in NaNm"` or negative minutes (`[MED-10]`).
- **Unbounded Multi-Line Template Strings (`status-*-*`):**
  Oversized strings or thousands of `\n` characters stored in `status-automatic-active` (etc.) are assigned unclipped to `St.Label.text` (`src/models/nlsQuickMenuToggle.js:137-144, 246`), causing synchronous Pango multi-line layout and oversized GPU texture allocation inside Quick Settings (`[MED-11]`).

### 2.4 Race Conditions & Async Lifecycle Flaws

- **Blocking Synchronous System D-Bus Calls Inside `async` Function (`src/utils/geoClueLocation.js:63-110`):**
  Despite being `async`, `getGeoclueLocation()` executes four synchronous D-Bus operations (`new ManagerProxy`, `Gio.DBus.system.call_sync` with `-1` timeout, `new ClientProxy`, `new LocationProxy`) on the compositor main thread (`[HIGH-02]`).
- **Post-`disable()` Async Callback & Timer Execution (`src/models/nlsQuickMenuToggle.js:118-135`):**
  `tryInitLocation()` neither accepts a `Gio.Cancellable` nor stores the `GLib.timeout_add_seconds` source ID at line 129, allowing recursive timers to schedule *after* `disable()` has completed (`[HIGH-01]`).
- **Exponential `GLib.idle_add` Race (`src/models/nlsSystemIndicator.js:121-135`):**
  Resetting `this._initId = 0` inside the idle callback prior to calling `_tryReplaceStockToggle()` while also returning `GLib.SOURCE_CONTINUE` doubles active idle sources every tick (`2^N`) and orphans prior source IDs (`[HIGH-03]`).
- **Self-Cancelling 30-Second Timer Leaving Stale Source ID (`src/models/nlsQuickMenuToggle.js:257-270`):**
  Returning `GLib.SOURCE_REMOVE` when `this._pauseTimeoutId` is active permanently kills status updates and leaves `this._timeoutId` pointing to a freed GLib source ID (`[MED-02]`).
- **Pause State Clobbering on Re-Entry & Lock/Disable (`src/models/nlsQuickMenuToggle.js:352-361, 435-440`):**
  Switching pause buttons overwrites `_originalStateBeforePause` with `false`; locking the screen during a pause destroys the timer without restoring `night-light-enabled` (`[MED-03]`).

### 2.5 Vulnerability Chaining Analysis

#### Chain A: Unconditional GeoClue Activation -> Privileged `org.gnome.Shell` Claim & Client Leak -> Lock-Screen Persistence -> Continuous GPS Journaling (**Severity: HIGH**)
1. **Hop 1 (`src/models/nlsQuickMenuToggle.js:118-135`):** On every `enable()` (login and every screen unlock), `NlsQuickMenuToggle._init()` calls `void tryInitLocation()` unconditionally without checking `org.gnome.system.location` (`enabled`) or `night-light-schedule-automatic`.
2. **Hop 2 (`src/utils/geoClueLocation.js:63-98`):** `getGeoclueLocation()` binds to `org.freedesktop.GeoClue2` on `Gio.DBus.system`, sets `DesktopId` to `'org.gnome.Shell'` (`src/utils/geoClueLocation.js:78-82`) — inheriting `gnome-shell`'s privileged system-agent GeoClue whitelist — and invokes `client.StartAsync()` (`src/utils/geoClueLocation.js:97`). Because `Stop()`/`DeleteClient()` are never called and initial cold-boot `client.Location` is `'/'` (`src/utils/geoClueLocation.js:100`), up to 4 active GeoClue clients are leaked per `enable()` cycle.
3. **Hop 3 (`src/models/nlsQuickMenuToggle.js:128-133` & `extension.js:110-125`):** When the user locks the screen (`disable()`), the untracked `GLib.timeout_add_seconds` at `src/models/nlsQuickMenuToggle.js:129` is not cancelled and `logger.setEnabled(false)` is not called in `extension.js:110-125`. Retry callbacks fire while `unlock-dialog` is active, stalling the lock-screen main thread via `call_sync` (`src/utils/geoClueLocation.js:73-87`) and populating module-global `_cachedGeoclueLocation` (`src/utils/colorSettings.js:39`).
4. **Hop 4 (`extension.js:68-77`, `src/utils/colorSettings.js:91-93, 172-174`, `src/models/nlsQuickMenuToggle.js:257-266`):** Any local process under the user's UID can flip `enable-logging` to `true` via `gsettings` (or the user enables it for debugging via `tools/logs:7`), causing full-precision `lat`/`lon` coordinates to be written to `systemd-journald` every 30 seconds, exposing physical geolocation to local journal readers (`adm`/`systemd-journal`/`wheel`) and shared support logs.

#### Chain B: Premature `_initId` Reset -> `2^N` Idle Fan-Out -> Incomplete `destroy()` -> Disposed Actor Insertion (**Severity: HIGH**)
1. **Hop 1 (`src/models/nlsSystemIndicator.js:121-125`):** During shell startup when `quickSettings._nightLight` is not yet ready, the `GLib.idle_add` callback zeroes `this._initId = 0` (`line 123`) before calling `this._tryReplaceStockToggle()` (`line 125`).
2. **Hop 2 (`src/models/nlsSystemIndicator.js:121-134`):** `_tryReplaceStockToggle()` sees `!this._initId === true` (`line 121`), allocates a second `GLib.idle_add` overwriting `this._initId`, and returns `false` (`line 137`), whereupon the outer callback returns `GLib.SOURCE_CONTINUE` (`line 130`), exponentially doubling active idle callbacks (`1 -> 2 -> 4 -> 8 -> 16 -> 32`) with all prior source IDs lost.
3. **Hop 3 (`src/models/nlsSystemIndicator.js:143-167` -> `87-109`):** If `disable()` runs before `_retryCount` hits 50, `GLib.Source.remove(this._initId)` (`line 145`) cancels only the latest source while `this.quickSettingsItems.forEach((item) => item.destroy())` (`line 165`) disposes `this.quickToggle`. Surviving orphaned idle callbacks subsequently execute `this._stockParent.insert_child_at_index(this.quickToggle, stockIndex)` (`lines 105-108`) with a destroyed Clutter actor, triggering GObject/Clutter memory-safety critical assertions or compositor crash.

#### Chain C: Unvalidated `dconf` Accent Key -> Prototype Collision -> Cairo `repaint` Throw -> Native `cairo_t` Leak (**Severity: HIGH**)
1. **Hop 1 (`src/utils/theme.js:237-247`):** When earlier theme tiers fall through (e.g., before CSS theme load or in custom themes), `Theme.getThemeAccentColorFallbacks()` reads `interfaceSettings.get_string('accent-color')` (`line 240`) and checks `ACCENT_COLOR_MAP[colorKey]` (`line 245`) without `Object.hasOwn`. A `dconf` value of `'toString'` or `'constructor'` resolves to `Function` and is returned.
2. **Hop 2 (`src/models/nlsQuickSettingsItem.js:302-304`):** On keyboard focus, the `St.DrawingArea` `repaint` callback runs `const [r, g, b, a] = Theme.getThemeAccentColor(this);` (`line 303`), throwing `TypeError: Theme.getThemeAccentColor(...) is not iterable`.
3. **Hop 3 (`src/models/nlsQuickSettingsItem.js:220, 338`):** Because `const cr = area.get_context();` (`line 220`) is not wrapped in `try / finally`, execution aborts before `cr.$dispose()` (`line 338`), leaking native Cairo contexts on every repaint cycle.

#### Chain D: Unregistered URI -> Uncancelled Async Fallback -> `$PATH` Command-Line Launch & Uncaught `GError` (**Severity: MEDIUM**)
1. **Hop 1 (`src/models/nlsQuickMenuToggle.js:310-316`):** Clicking "Display Settings" calls `Gio.AppInfo.launch_default_for_uri_async('gnome-control-center://display', null, null, ...)` with an unregistered URI scheme and no `Gio.Cancellable`, deterministically entering the async `catch` block (`line 317`).
2. **Hop 2 (`src/models/nlsQuickMenuToggle.js:318-325`):** Even if `disable()` / screen lock occurred while the async URI lookup was in flight (no `Main.sessionMode.allowSettings` guard), the callback constructs `Gio.AppInfo.create_from_commandline('gnome-control-center display', ...)` — resolving bare `gnome-control-center` via `$PATH` — and calls `appInfo.launch([], context)` (`line 324`) outside any `try/catch`, throwing an unhandled exception in the GJS main loop when `gnome-control-center` is unavailable.

---

## 3. Fuzzing & Edge-Case Input Analysis

### 3.1 High-Risk Fuzzing Targets & Malformed Input Classes

| Target Function & Location | Why Fuzz-Worthy | Concrete Malformed Input Classes to Test |
| :--- | :--- | :--- |
| `formatTemplate(template, values)` (`src/utils/colorSettings.js:72-76`) & `ColorSettings.getNightLightScheduleStatus(colorSettings, extensionSettings)` (`src/utils/colorSettings.js:117-251`) | Interpolates user-modifiable `GSettings` template strings with computed schedule deltas from external `double` keys (`night-light-schedule-from`/`to`) and GeoClue cache. | 1. Prototype keys: `"{__proto__}"`, `"{constructor}"`, `"{toString}"`, `"{valueOf}"`.<br>2. Boundary lengths & layout bombs: `""`, `"   "`, `"\0"`, `"\n".repeat(10000)`, `"A".repeat(1_048_576)`, nested `"{time{time}}"` and `"{time}".repeat(50000)`.<br>3. Malformed UTF-8 / astral / RTL bidi overrides (`\u202E`, lone surrogates `\uD800`).<br>4. Hostile schedule doubles: `NaN`, `Infinity`, `-Infinity`, `-0`, `-720.5`, `1e308`, `start === end` (`18.0004` vs `18.0` near `0.001` threshold). |
| `calculateSunTimes(latitude, longitude, date)` (`src/utils/sunCalculator.js:33-103`) | Trigonometric solar ephemeris calculation feeding directly into UI countdown arithmetic; sensitive to poles, International Date Line, equinox RA wrap, and JS negative `%` remainder. | 1. Numeric extremes: `NaN`, `Infinity`, `-Infinity`, `-0`, `null`, `undefined`, `"90"`, `{}`.<br>2. Geographic boundaries: exact poles (`±90`), polar circle transitions (`±66.56`, `±67.3`, `±74.3`), IDL (`±180`, `179.9999`), Null Island (`0, 0`).<br>3. Temporal boundaries: invalid `new Date(NaN)`, leap day (`2024-02-29`), Dec 31 leap year (`dayOfYear = 366`), DST spring-forward/fall-back days, vernal equinox (`March 20-21`) & Equation-of-Time minimum (`Nov 3`). |
| `Temperature.normalize(temp, inverted)` & `Temperature.denormalize(value, inverted)` (`src/utils/temperature.js:48-63`) | Maps unsigned 32-bit `GSettings` integers (`0..4294967295`) to normalized `[0, 1]` Cairo coordinates and back to `set_uint()`. | 1. Out-of-band `uint32` temperatures: `0`, `1`, `1000`, `1699`, `4701`, `6500`, `10000`, `4294967295` (`UINT32_MAX`).<br>2. Non-finite / hostile JS values: `NaN`, `Infinity`, `-Infinity`, `-1`, `1.5`, `-1e9`.<br>3. Round-trip drift & monotonicity invariants for both `inverted = false` and `inverted = true`. |
| `getGeoclueLocation()` (`src/utils/geoClueLocation.js:60-120`) | Deserializes D-Bus object paths (`o`) and floating-point properties (`d`) from system service `org.freedesktop.GeoClue2`. | 1. Object paths: `""`, `"/"`, non-existent/rotated path `"/org/freedesktop/GeoClue2/Location/99999"` (TOCTOU disappearance).<br>2. Property anomalies: `{ Latitude: null, Longitude: null }`, `{ Latitude: NaN, Longitude: Infinity }`, out-of-range `{ Latitude: 999, Longitude: -999 }`.<br>3. Rapid D-Bus timeout / error floods during retry backoff. |
| `Theme.getThemeAccentColorFallbacks(contextWidget)` (`src/utils/theme.js:110-254`) | Evaluates 5 fallback tiers including untrusted string lookup in `ACCENT_COLOR_MAP` and dynamic stage widget inspection. | 1. `contextWidget = undefined` / `null` / `{}`.<br>2. `accent-color` strings: `"toString"`, `"constructor"`, `"__proto__"`, `""`, `"unknown-theme"`.<br>3. `St.Settings.accent_color` unmapped enum integers (`-1`, `9`, `999`, `NaN`). |
| `updateValueFromEvent` & `key-press-event` (`src/models/nlsQuickSettingsItem.js:116-200`) | High-frequency input handler translating stage coordinates and key symbols into `dconf` `set_uint` writes. | 1. Zero/negative widget allocation (`_cachedWidth = 0`, `width = 4 < padding * 2`).<br>2. Rapid 1,000 Hz `motion-event` bursts and off-actor `button-release-event` drops.<br>3. Key repeat floods (`KEY_Left`, `KEY_Right`, `KEY_Home`, `KEY_End`) when `_value` was initialized out-of-range. |

### 3.2 Standalone Defensive GJS Fuzzing & Property-Testing Harness

The standalone GJS ES module script below (`tests/fuzz-pure-modules.js`, runnable headlessly via `gjs -m tests/fuzz-pure-modules.js` in CI without an active GNOME Shell session) fuzzes `sunCalculator.js`, `temperature.js`, and `colorSettings.js` (with an adversarial `Gio.Settings` double) and asserts strict invariants (`0 <= hour <= 24`, `0 <= norm <= 1`, `1700 <= kelvin <= 4700`, zero `NaN` substrings, and zero prototype leaks):

```js
#!/usr/bin/env -S gjs -m
'use strict';

import GLib from 'gi://GLib';
import { calculateSunTimes } from '../src/utils/sunCalculator.js';
import { Temperature } from '../src/utils/temperature.js';
import { ColorSettings } from '../src/utils/colorSettings.js';

/** Deterministic xorshift32 PRNG for reproducible CI fuzzing */
class Rng {
  constructor(seed = 0x5eedcafe) {
    this.state = seed >>> 0;
  }
  nextUint32() {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state;
  }
  nextFloat(min = 0, max = 1) {
    return min + (this.nextUint32() / 0xffffffff) * (max - min);
  }
  pick(arr) {
    return arr[this.nextUint32() % arr.length];
  }
}

const rng = new Rng(20261129);
let failures = 0;

function check(condition, msg) {
  if (!condition) {
    failures++;
    printerr(`[FUZZ FAIL] ${msg}`);
  }
}

// 1. Fuzz calculateSunTimes across polar, IDL, equinox, and hostile types
const edgeNums = [
  0, -0, 90, -90, 66.56, -66.56, 67.3, 74.3, 180, -180, 179.999,
  Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
  Number.MAX_VALUE, -Number.MAX_VALUE, null, undefined, '90', {},
];

for (let i = 0; i < 5000; i++) {
  const lat = i < 500 ? rng.pick(edgeNums) : rng.nextFloat(-120, 120);
  const lon = i < 500 ? rng.pick(edgeNums) : rng.nextFloat(-240, 240);
  const ts = i % 20 === 0 ? Number.NaN : rng.nextFloat(-8.64e12, 8.64e12);
  const res = calculateSunTimes(/** @type {any} */ (lat), /** @type {any} */ (lon), new Date(ts));

  check(
    Number.isFinite(res.sunrise) && res.sunrise >= 0 && res.sunrise <= 24,
    `calculateSunTimes sunrise out of [0,24]: ${res.sunrise} for lat=${lat}, lon=${lon}, ts=${ts}`
  );
  check(
    Number.isFinite(res.sunset) && res.sunset >= 0 && res.sunset <= 24,
    `calculateSunTimes sunset out of [0,24]: ${res.sunset} for lat=${lat}, lon=${lon}, ts=${ts}`
  );
}

// 2. Fuzz Temperature.normalize / denormalize across full uint32 & hostile floats
const tempInputs = [
  0, 1, 1000, 1699, 1700, 2700, 4700, 4701, 6500, 10000, 0xffffffff,
  Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -500,
];
for (let i = 0; i < 2000; i++) {
  const t = i < tempInputs.length ? tempInputs[i] : rng.nextUint32();
  for (const inv of [false, true]) {
    const norm = Temperature.normalize(t, inv);
    check(
      Number.isFinite(norm) && norm >= 0 && norm <= 1,
      `Temperature.normalize(${t}, ${inv}) escaped [0,1]: ${norm}`
    );
    const denorm = Temperature.denormalize(norm, inv);
    check(
      Number.isInteger(denorm) && denorm >= 1700 && denorm <= 4700,
      `Temperature.denormalize(${norm}, ${inv}) escaped [1700,4700]: ${denorm}`
    );
  }
}

// 3. Fuzz ColorSettings.getNightLightScheduleStatus with hostile mock GSettings
const hostileTemplates = [
  '', '   ', '{__proto__}', '{constructor}', '{toString}', '{time}',
  '{time}'.repeat(1000), 'Line1\nLine2\n'.repeat(500), '\0\uD800\u202E{time}',
];
const hostileHours = [
  0, 6, 18, 24, -100, 48.5, 18.0001, Number.NaN,
  Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308,
];

for (let i = 0; i < 1000; i++) {
  const enabled = rng.pick([true, false]);
  const automatic = rng.pick([true, false]);
  const fromHr = rng.pick(hostileHours);
  const toHr = rng.pick(hostileHours);
  const tpl = rng.pick(hostileTemplates);

  const mockColorSettings = {
    get_boolean: (k) => (k === 'night-light-enabled' ? enabled : automatic),
    get_double: (k) => (k === 'night-light-schedule-from' ? fromHr : toHr),
  };
  const mockExtSettings = {
    settings_schema: { has_key: () => true },
    get_string: () => tpl,
  };

  const out = ColorSettings.getNightLightScheduleStatus(
    /** @type {any} */ (mockColorSettings),
    /** @type {any} */ (mockExtSettings)
  );
  check(typeof out === 'string', `Output not string: ${typeof out}`);
  check(!out.includes('NaN'), `Output contains NaN: "${out}" (from=${fromHr}, to=${toHr})`);
  check(!out.includes('Infinity'), `Output contains Infinity: "${out}"`);
  check(!/-\d+m/.test(out), `Output contains negative minutes: "${out}" (from=${fromHr}, to=${toHr})`);
}

if (failures > 0) {
  printerr(`Fuzz suite uncovered ${failures} invariant violations.`);
  imports.system.exit(1);
}
print('All fuzz invariants passed.');
GLib.idle_add(GLib.PRIORITY_DEFAULT, () => GLib.SOURCE_REMOVE);
```

---

## 4. Consolidated Findings by Severity

### CRITICAL

**None identified (0 Critical findings).**
All code paths were audited for arbitrary command execution (`GLib.spawn_*`, `Gio.Subprocess`), dynamic code evaluation (`eval`, `new Function`, dynamic `import()`), Pango markup injection (`set_markup`), custom D-Bus service exposure, and lock-screen (`unlock-dialog`) authentication bypass. None are present; `metadata.json` omits `session-modes` (defaulting to `["user"]`), and all `St.Label` updates assign plain `.text`. The highest-severity issues are the **6 HIGH** findings documented below.

---

### HIGH

#### `[HIGH-01]` Unstopped GeoClue2 System Bus Clients, Privileged `org.gnome.Shell` Identity Claim, and Post-`disable()` Retry Timers Active on Lock Screen

- **ID & Title:** `[HIGH-01] Unstopped GeoClue2 System Bus Clients, Privileged org.gnome.Shell Identity Claim, and Post-disable() Retry Timers Active on Lock Screen`
- **Location:** `src/utils/geoClueLocation.js:31-58`, `src/utils/geoClueLocation.js:60-103`, `src/models/nlsQuickMenuToggle.js:118-135`, `src/utils/colorSettings.js:39`
- **Verbatim Evidence:**
```js
// src/utils/geoClueLocation.js:73-102
    Gio.DBus.system.call_sync(
      'org.freedesktop.GeoClue2',
      clientPath,
      'org.freedesktop.DBus.Properties',
      'Set',
      new GLib.Variant('(ssv)', [
        'org.freedesktop.GeoClue2.Client',
        'DesktopId',
        new GLib.Variant('s', 'org.gnome.Shell'),
      ]),
      null,
      Gio.DBusCallFlags.NONE,
      -1,
      null
    );

    // @ts-ignore
    const client = new ClientProxy(
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      clientPath
    );

    // Start location updates safely now that DesktopId is set
    await client.StartAsync();

    const locationPath = client.Location;
    if (!locationPath || locationPath === '/') {
      return null;
    }
```
```js
// src/models/nlsQuickMenuToggle.js:118-135
      const tryInitLocation = async (retries = 3, delaySec = 5) => {
        const success = await ColorSettings.updateLocationCache(() => {
          if (this._statusLabel && this._settings && !this._pauseTimeoutId) {
            this._statusLabel.text = ColorSettings.getNightLightScheduleStatus(
              this._settings,
              this._extensionSettings
            );
          }
        });

        if (!success && retries > 0) {
          GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delaySec, () => {
            void tryInitLocation(retries - 1, delaySec * 2);
            return GLib.SOURCE_REMOVE;
          });
        }
      };
      void tryInitLocation();
```
```js
// src/utils/colorSettings.js:39
let _cachedGeoclueLocation = null;
```
- **Mechanism & Impact:**
  1. **Authorization Boundary & Preference Bypass:** `tryInitLocation()` runs unconditionally on every `enable()` without checking `org.gnome.system.location` (`enabled`) or `night-light-schedule-automatic`. Because extensions execute inside the `gnome-shell` process, setting `DesktopId` to `'org.gnome.Shell'` leverages GNOME Shell's privileged system-agent entry in `/etc/geoclue/geoclue.conf` to start hardware/Wi-Fi/network geolocation even when the user disabled Location Services or Automatic Night Light.
  2. **Permanent System Daemon Resource & Tracking Leak:** `GeoClueManagerInterface` (`src/utils/geoClueLocation.js:31-38`) omits `DeleteClient` and `GeoClueClientInterface` (`lines 40-46`) omits `Stop`. Every `GetClientAsync()` + `StartAsync()` allocates a new started client on `org.freedesktop.GeoClue2` bound to `gnome-shell`'s lifetime `Gio.DBus.system` connection and **never stops or deletes it** — even after reading coordinates or on `disable()`. Because `client.Location` is `'/'` immediately after `StartAsync()` on cold boot, up to 4 active GeoClue clients leak on login plus up to 4 more on every screen lock/unlock cycle.
  3. **Post-`disable()` / Lock-Screen Execution:** `GLib.timeout_add_seconds` at `src/models/nlsQuickMenuToggle.js:129` discards its source ID and lacks cancellation, so pending awaits and retry timers continue firing for up to 35+ seconds after `disable()` (including during `unlock-dialog` lock screen), while `_cachedGeoclueLocation` (`src/utils/colorSettings.js:39`) is never cleared. (Forms Hops 1–3 of **Chain A**.)
- **Remediation:**
  1. Gate GeoClue queries strictly on `night-light-enabled`, `night-light-schedule-automatic`, and `org.gnome.system.location` `enabled === true`.
  2. Pass a `Gio.Cancellable` stored on the component and cancelled in `destroy()`/`disable()`, store the retry `GLib.timeout_add_seconds` source ID and remove it in `destroy()`, and clear `_cachedGeoclueLocation` in `disable()`.
  3. Always call `StopAsync()` and `manager.DeleteClientAsync(clientPath)` in a `finally` block once coordinates are read or cancelled:
```diff
--- a/src/utils/geoClueLocation.js
+++ b/src/utils/geoClueLocation.js
@@ -34,12 +34,16 @@ const GeoClueManagerInterface = `
     <method name="GetClient">
       <arg type="o" name="client" direction="out"/>
     </method>
+    <method name="DeleteClient">
+      <arg type="o" name="client" direction="in"/>
+    </method>
   </interface>
 </node>`;
 
 const GeoClueClientInterface = `
 <node>
   <interface name="org.freedesktop.GeoClue2.Client">
     <method name="Start"/>
+    <method name="Stop"/>
     <property name="Location" type="o" access="read"/>
   </interface>
 </node>`;
```
(See `[HIGH-02]` below for the complete fully-async, cancellable `getGeoclueLocation(cancellable)` implementation with `StopAsync` + `DeleteClientAsync` teardown.)

---

#### `[HIGH-02]` Synchronous System D-Bus Calls Blocking the Mutter Compositor Main Thread

- **ID & Title:** `[HIGH-02] Synchronous System D-Bus Calls Blocking the Mutter Compositor Main Thread`
- **Location:** `src/utils/geoClueLocation.js:63-67`, `src/utils/geoClueLocation.js:73-87`, `src/utils/geoClueLocation.js:90-94`, `src/utils/geoClueLocation.js:106-110`
- **Verbatim Evidence:**
```js
// src/utils/geoClueLocation.js:63-110
    const manager = new ManagerProxy(
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      '/org/freedesktop/GeoClue2/Manager'
    );

    const [clientPath] = await manager.GetClientAsync();

    // Use call_sync to synchronously and reliably set DesktopId
    // BEFORE starting the client.
    Gio.DBus.system.call_sync(
      'org.freedesktop.GeoClue2',
      clientPath,
      'org.freedesktop.DBus.Properties',
      'Set',
      new GLib.Variant('(ssv)', [
        'org.freedesktop.GeoClue2.Client',
        'DesktopId',
        new GLib.Variant('s', 'org.gnome.Shell'),
      ]),
      null,
      Gio.DBusCallFlags.NONE,
      -1,
      null
    );

    // @ts-ignore
    const client = new ClientProxy(
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      clientPath
    );

    // Start location updates safely now that DesktopId is set
    await client.StartAsync();

    const locationPath = client.Location;
    if (!locationPath || locationPath === '/') {
      return null;
    }

    // Read Latitude and Longitude from the Location object
    // @ts-ignore
    const location = new LocationProxy(
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      locationPath
    );
```
- **Mechanism & Impact:**
  All four operations above execute **synchronously on the GNOME Shell compositor main thread**:
  1. `new ManagerProxy(bus, name, path)` without an async callback invokes `Gio.DBusProxy.init_sync`.
  2. `Gio.DBus.system.call_sync(..., -1, null)` blocks with the default 25-second D-Bus timeout and no cancellable.
  3. `new ClientProxy(bus, name, clientPath)` invokes `Gio.DBusProxy.init_sync`.
  4. `new LocationProxy(bus, name, locationPath)` invokes `Gio.DBusProxy.init_sync`.
  If `geoclue.service` is D-Bus-activated on a slow disk/network or hangs during polkit/ModemManager startup, the entire Wayland/X11 compositor freezes (dropping all pointer, keyboard, and frame updates for up to 25 seconds per call × 4 calls × 4 retry attempts). Synchronous D-Bus calls in `gnome-shell` are also an immediate EGO review rejection.
- **Remediation:**
  Wrap proxy creation in async `new Proxy(bus, name, path, callback, cancellable)` helpers, replace `call_sync` with `Gio.DBus.system.call` (async Promise with `Gio.Cancellable` and explicit timeout, e.g., `5000` ms), validate finite numeric coordinates, and always tear down the client in `finally`:
```js
function createProxyAsync(ProxyClass, bus, name, objectPath, cancellable) {
  return new Promise((resolve, reject) => {
    new ProxyClass(
      bus,
      name,
      objectPath,
      (proxy, error) => {
        if (error) reject(error);
        else resolve(proxy);
      },
      cancellable,
      Gio.DBusProxyFlags.NONE
    );
  });
}

export async function getGeoclueLocation(cancellable = null) {
  let manager = null;
  let client = null;
  let clientPath = null;
  try {
    manager = await createProxyAsync(
      ManagerProxy,
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      '/org/freedesktop/GeoClue2/Manager',
      cancellable
    );
    [clientPath] = await manager.GetClientAsync();

    await Gio.DBus.system.call(
      'org.freedesktop.GeoClue2',
      clientPath,
      'org.freedesktop.DBus.Properties',
      'Set',
      new GLib.Variant('(ssv)', [
        'org.freedesktop.GeoClue2.Client',
        'DesktopId',
        new GLib.Variant('s', 'org.gnome.Shell'),
      ]),
      null,
      Gio.DBusCallFlags.NONE,
      5000,
      cancellable
    );

    client = await createProxyAsync(
      ClientProxy,
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      clientPath,
      cancellable
    );
    await client.StartAsync();

    const locationPath = client.Location;
    if (!locationPath || locationPath === '/') return null;

    const location = await createProxyAsync(
      LocationProxy,
      Gio.DBus.system,
      'org.freedesktop.GeoClue2',
      locationPath,
      cancellable
    );
    const lat = location.Latitude;
    const lon = location.Longitude;
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon)
    ) {
      return null;
    }
    return { lat, lon };
  } catch (e) {
    if (!cancellable?.is_cancelled()) {
      logger.error('GeoClue lookup failed:', e);
    }
    return null;
  } finally {
    try {
      if (client) await client.StopAsync();
    } catch {
      // Ignore cleanup error if service vanished
    }
    try {
      if (manager && clientPath) await manager.DeleteClientAsync(clientPath);
    } catch {
      // Ignore cleanup error if client already removed
    }
  }
}
```

---

#### `[HIGH-03]` Exponential `GLib.idle_add` Source Multiplication (`2^N`) and Post-`disable()` Use-After-Destroy in `NlsSystemIndicator._tryReplaceStockToggle()`

- **ID & Title:** `[HIGH-03] Exponential GLib.idle_add Source Multiplication (2^N) and Post-disable() Use-After-Destroy in NlsSystemIndicator._tryReplaceStockToggle()`
- **Location:** `src/models/nlsSystemIndicator.js:115-138`, `src/models/nlsSystemIndicator.js:143-167`
- **Verbatim Evidence:**
```js
// src/models/nlsSystemIndicator.js:115-137
      // Stop polling after 50 attempts (~50 idle cycles)
      if (this._retryCount >= 50) {
        return false;
      }
      this._retryCount++;

      if (!this._initId) {
        this._initId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          this._initId = 0;

          if (this._tryReplaceStockToggle()) {
            return GLib.SOURCE_REMOVE;
          }

          if (this._retryCount < 50) {
            return GLib.SOURCE_CONTINUE;
          }

          return GLib.SOURCE_REMOVE;
        });
      }

      return false;
```
```js
// src/models/nlsSystemIndicator.js:143-147
    destroy() {
      if (this._initId) {
        GLib.Source.remove(this._initId);
        this._initId = 0;
      }
```
- **Mechanism & Impact:**
  When `quickSettings._nightLight` is not yet available during startup:
  1. `_init()` registers Idle Source #1 (`this._initId = id1`).
  2. When Idle Source #1 fires, line 123 sets `this._initId = 0` **before** calling `this._tryReplaceStockToggle()` at line 125.
  3. Inside `_tryReplaceStockToggle()`, `if (!this._initId)` (`line 121`) evaluates to `true`, spawning **Idle Source #2** and overwriting `this._initId = id2`.
  4. Control returns to Idle Source #1, which checks `if (this._retryCount < 50)` (`line 129`) and returns `GLib.SOURCE_CONTINUE` — keeping Idle Source #1 alive while its ID is permanently lost!
  5. Active idle sources double every tick (`1 -> 2 -> 4 -> 8 -> 16 -> 32`), exhausting all 50 retries in ~6 idle ticks. If `disable()`/`destroy()` runs mid-flight, `GLib.Source.remove(this._initId)` cancels only one source; the orphaned idle callbacks fire after `this.quickToggle` has been destroyed (`line 165`), calling `this._stockParent.insert_child_at_index(this.quickToggle, stockIndex)` (`lines 105-108`) with a disposed Clutter actor (**Chain B**).
- **Remediation:**
  Separate the one-shot replacement attempt from idle scheduling so only a single `GLib.idle_add` source exists at any time, and zero `this._initId` **only** on `GLib.SOURCE_REMOVE`:
```diff
--- a/src/models/nlsSystemIndicator.js
+++ b/src/models/nlsSystemIndicator.js
@@ -80,7 +80,7 @@ export const NlsSystemIndicator = GObject.registerClass(
      * Try to locate and replace the stock night light toggle.
      * @returns {boolean} true if successful, false if stock toggle is not yet available.
      */
-    _tryReplaceStockToggle() {
+    _attemptReplaceOnce() {
       const quickSettings = Main.panel.statusArea?.quickSettings;
       this._stockNightLight = quickSettings?._nightLight;
 
@@ -112,26 +112,25 @@ export const NlsSystemIndicator = GObject.registerClass(
           }
         }
       }
+      return false;
+    }
 
-      // Stop polling after 50 attempts (~50 idle cycles)
-      if (this._retryCount >= 50) {
-        return false;
+    _tryReplaceStockToggle() {
+      if (this._attemptReplaceOnce()) {
+        return true;
       }
-      this._retryCount++;
 
       if (!this._initId) {
         this._initId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
-          this._initId = 0;
-
-          if (this._tryReplaceStockToggle()) {
+          this._retryCount++;
+          if (this._attemptReplaceOnce() || this._retryCount >= 50) {
+            this._initId = 0;
             return GLib.SOURCE_REMOVE;
           }
-
-          if (this._retryCount < 50) {
-            return GLib.SOURCE_CONTINUE;
-          }
-
-          return GLib.SOURCE_REMOVE;
+          return GLib.SOURCE_CONTINUE;
         });
       }
 
       return false;
     }
```

---

#### `[HIGH-04]` Plaintext GPS Coordinates (`lat`, `lon`) Logged Repeatedly to `systemd-journald` and Logger State Retained After `disable()`

- **ID & Title:** `[HIGH-04] Plaintext GPS Coordinates (lat, lon) Logged Repeatedly to systemd-journald and Logger State Retained After disable()`
- **Location:** `src/utils/colorSettings.js:91-93`, `src/utils/colorSettings.js:172-174`, `extension.js:68-77`, `extension.js:110-125`, `src/utils/logger.js:29`
- **Verbatim Evidence:**
```js
// src/utils/colorSettings.js:91-93
        logger.log(
          `GeoClue: Location cache successfully updated to (lat: ${loc.lat}, lon: ${loc.lon})`
        );
```
```js
// src/utils/colorSettings.js:172-174
              logger.log(
                `Using dynamic sun times from coordinates (lat: ${_cachedGeoclueLocation.lat}, lon: ${_cachedGeoclueLocation.lon}) -> Sunset: ${start.toFixed(2)}, Sunrise: ${end.toFixed(2)}`
              );
```
```js
// extension.js:110-125
  disable() {
    logger.debug('Extension disabled');

    if (this._settings && this._settingsHandlers.length > 0) {
      for (const handlerId of this._settingsHandlers) {
        this._settings.disconnect(handlerId);
      }
      this._settingsHandlers = [];
    }
    this._settings = null;

    if (this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }
  }
```
- **Mechanism & Impact:**
  When `enable-logging` is `true` — either enabled by the user while running `tools/logs` (`journalctl /usr/bin/gnome-shell -f`) to report a bug, or toggled silently by any unprivileged user-session process via `gsettings` — exact high-precision latitude and longitude coordinates are written to persistent `systemd-journald` logs on startup and every 30 seconds thereafter (`src/models/nlsQuickMenuToggle.js:257-266`). Furthermore, `extension.js:110-125` never resets `logger.setEnabled(false)` on `disable()`, leaving `_isEnabled = true` (`src/utils/logger.js:29`) across lock-screen transitions (**Chain A, Hop 4**).
- **Remediation:**
  Never log raw GPS coordinates (`lat`, `lon`); log only boolean availability and computed sunset/sunrise hours, and call `logger.setEnabled(false)` at the end of `disable()`:
```diff
--- a/src/utils/colorSettings.js
+++ b/src/utils/colorSettings.js
@@ -89,9 +89,7 @@ export class ColorSettings {
       if (loc) {
         _cachedGeoclueLocation = loc;
-        logger.log(
-          `GeoClue: Location cache successfully updated to (lat: ${loc.lat}, lon: ${loc.lon})`
-        );
+        logger.debug('GeoClue: Location cache updated.');
         if (typeof onUpdated === 'function') {
           onUpdated();
         }
@@ -170,7 +168,7 @@ export class ColorSettings {
               start = sunTimes.sunset;
               end = sunTimes.sunrise;
-              logger.log(
-                `Using dynamic sun times from coordinates (lat: ${_cachedGeoclueLocation.lat}, lon: ${_cachedGeoclueLocation.lon}) -> Sunset: ${start.toFixed(2)}, Sunrise: ${end.toFixed(2)}`
+              logger.debug(
+                `Using dynamic sun times -> Sunset: ${start.toFixed(2)}, Sunrise: ${end.toFixed(2)}`
               );
             } else {
```
```diff
--- a/extension.js
+++ b/extension.js
@@ -122,5 +122,6 @@ export default class NightLightSliderGnomeExtension extends Extension {
       this._indicator.destroy();
       this._indicator = null;
     }
+    logger.setEnabled(false);
   }
 }
```

---

#### `[HIGH-05]` Unhandled Exception in `NlsQuickSettingsItem` Schema Loading Crashes `enable()` on System-Wide Installations

- **ID & Title:** `[HIGH-05] Unhandled Exception in NlsQuickSettingsItem Schema Loading Crashes enable() on System-Wide Installations`
- **Location:** `src/models/nlsQuickSettingsItem.js:82-100`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickSettingsItem.js:82-100
      const schemaDir = extension?.dir.get_child('schemas');
      let schemaSource = null;
      if (schemaDir) {
        schemaSource = Gio.SettingsSchemaSource.new_from_directory(
          schemaDir.get_path() || '',
          Gio.SettingsSchemaSource.get_default(),
          false
        );
      }
      const schema = schemaSource?.lookup(EXTENSION_SCHEMA_ID, true);
      if (schema) {
        this._extensionSettings = new Gio.Settings({
          settings_schema: schema,
        });
      } else {
        this._extensionSettings = new Gio.Settings({
          schema_id: EXTENSION_SCHEMA_ID,
        });
      }
```
- **Mechanism & Impact:**
  `Gio.File.prototype.get_child('schemas')` is a pure path-construction call that **always** returns a truthy `Gio.File` instance whenever `extension?.dir` exists, regardless of whether `schemas/gschemas.compiled` exists on disk. On distribution-packaged / system-wide installations (`/usr/share/gnome-shell/extensions/...`) where schemas are installed centrally under `/usr/share/glib-2.0/schemas/` rather than inside the extension directory, `Gio.SettingsSchemaSource.new_from_directory(...)` throws an uncaught `GLib.FileError` (`Failed to open file ".../schemas/gschemas.compiled"`), completely crashing `enable()` and leaving `extension.js:65-98` listeners leaked without `disable()` running. Even on local installs, it performs redundant synchronous disk I/O on every `enable()` / screen unlock despite `extension.getSettings()` already existing.
- **Remediation:**
  Replace the manual `Gio.SettingsSchemaSource.new_from_directory` block with `extension.getSettings()` (matching `extension.js:65` and `src/models/nlsQuickMenuToggle.js:89-92`):
```diff
--- a/src/models/nlsQuickSettingsItem.js
+++ b/src/models/nlsQuickSettingsItem.js
@@ -35,8 +35,6 @@ import { Theme } from '../utils/theme.js';
 
 const COLOR_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
 const TEMPERATURE_KEY = 'night-light-temperature';
-const EXTENSION_SCHEMA_ID =
-  'org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider';
 
 const VALUE_DEFAULT = 0.5;
 const CACHED_WIDTH_DEFAULT = 200;
@@ -79,25 +77,10 @@ export const NlsQuickSettingsItem = GObject.registerClass(
       /** @type {Gio.Settings} */
       this._colorSettings = new Gio.Settings({ schema_id: COLOR_SCHEMA });
 
-      const schemaDir = extension?.dir.get_child('schemas');
-      let schemaSource = null;
-      if (schemaDir) {
-        schemaSource = Gio.SettingsSchemaSource.new_from_directory(
-          schemaDir.get_path() || '',
-          Gio.SettingsSchemaSource.get_default(),
-          false
-        );
-      }
-      const schema = schemaSource?.lookup(EXTENSION_SCHEMA_ID, true);
-      if (schema) {
-        this._extensionSettings = new Gio.Settings({
-          settings_schema: schema,
-        });
-      } else {
-        this._extensionSettings = new Gio.Settings({
-          schema_id: EXTENSION_SCHEMA_ID,
-        });
-      }
+      this._extensionSettings =
+        extension && typeof extension.getSettings === 'function'
+          ? extension.getSettings()
+          : null;
```

---

#### `[HIGH-06]` Unguarded Cairo Context (`cr.$dispose()`) Paired with Prototype Property Collision in `Theme.getThemeAccentColorFallbacks()` Causes Repaint Crash & Native Resource Leak

- **ID & Title:** `[HIGH-06] Unguarded Cairo Context (cr.$dispose()) Paired with Prototype Property Collision in Theme.getThemeAccentColorFallbacks() Causes Repaint Crash & Native Resource Leak`
- **Location:** `src/models/nlsQuickSettingsItem.js:217-339`, `src/utils/theme.js:237-250`
- **Verbatim Evidence:**
```js
// src/utils/theme.js:237-247
      const interfaceSettings = new Gio.Settings({
        schema_id: 'org.gnome.desktop.interface',
      });
      const themeAccentColor = interfaceSettings.get_string('accent-color');
      // Assert that this string is a valid key of ACCENT_COLOR_MAP
      const colorKey = /** @type {keyof typeof ACCENT_COLOR_MAP} */ (
        themeAccentColor
      );
      if (colorKey && ACCENT_COLOR_MAP[colorKey]) {
        return ACCENT_COLOR_MAP[colorKey];
      }
```
```js
// src/models/nlsQuickSettingsItem.js:217-221 & 302-339
      this._drawingArea.connect('repaint', (area) => {
        const [width, height] = area.get_surface_size();
        this._cachedWidth = width;
        const cr = area.get_context();
        if (!cr) return;
        // ...
        if (hasKeyboardFocus) {
          const [r, g, b, a] = Theme.getThemeAccentColor(this);
          cr.setSourceRGBA(r, g, b, a);
          // ...
        }

        cr.$dispose();
      });
```
- **Mechanism & Impact:**
  In `Theme.getThemeAccentColorFallbacks()`, `ACCENT_COLOR_MAP[colorKey]` (`src/utils/theme.js:245`) checks truthiness on a standard `Object` without `Object.hasOwn(ACCENT_COLOR_MAP, colorKey)`. Any prototype key written to `/org/gnome/desktop/interface/accent-color` in `dconf` (such as `'toString'`, `'valueOf'`, or `'constructor'`) evaluates to a truthy `Function` and is returned instead of a `number[]` tuple (`ACCENT_ENUM_MAP[accentEnum]` at `src/utils/theme.js:227` has the same unguarded lookup). When `NlsQuickSettingsItem` repaints with keyboard focus, `const [r, g, b, a] = Theme.getThemeAccentColor(this)` (`src/models/nlsQuickSettingsItem.js:303`) throws `TypeError: ... is not iterable`. Because `area.get_context()` (`line 220`) is not wrapped in `try / finally`, `cr.$dispose()` (`line 338`) is skipped on every exception, leaking native `cairo_t` contexts inside the compositor (**Chain C**).
- **Remediation:**
  Guard both `ACCENT_COLOR_MAP` and `ACCENT_ENUM_MAP` with `Object.hasOwn`, guard minimal surface dimensions (`width <= 0 || height <= 0`), and wrap all Cairo drawing in `try { ... } finally { cr.$dispose(); }`:
```diff
--- a/src/utils/theme.js
+++ b/src/utils/theme.js
@@ -224,7 +224,7 @@ export class Theme {
       if (typeof St?.Settings?.get === 'function') {
         const stSettings = St.Settings.get();
         const accentEnum = stSettings.accent_color;
-        if (accentEnum !== undefined && ACCENT_ENUM_MAP[accentEnum]) {
+        if (accentEnum !== undefined && Object.hasOwn(ACCENT_ENUM_MAP, accentEnum)) {
           return ACCENT_ENUM_MAP[accentEnum];
         }
       }
@@ -242,7 +242,7 @@ export class Theme {
       const colorKey = /** @type {keyof typeof ACCENT_COLOR_MAP} */ (
         themeAccentColor
       );
-      if (colorKey && ACCENT_COLOR_MAP[colorKey]) {
+      if (colorKey && Object.hasOwn(ACCENT_COLOR_MAP, colorKey)) {
         return ACCENT_COLOR_MAP[colorKey];
       }
     } catch {
```
```diff
--- a/src/models/nlsQuickSettingsItem.js
+++ b/src/models/nlsQuickSettingsItem.js
@@ -219,7 +219,12 @@ export const NlsQuickSettingsItem = GObject.registerClass(
         this._cachedWidth = width;
         const cr = area.get_context();
         if (!cr) return;
-
+        try {
+          if (width <= 0 || height <= 0) return;
           // ... existing Cairo drawing operations ...
-
-        cr.$dispose();
+        } finally {
+          cr.$dispose();
+        }
       });
```

---

### MEDIUM

#### `[MED-01]` Permanent `global.stage` Actor Leak (`Theme._accentProvider`) Surviving `disable()` and Lock Screen (`EGO Blocker`)

- **ID & Title:** `[MED-01] Permanent global.stage Actor Leak (Theme._accentProvider) Surviving disable() and Lock Screen (EGO Blocker)`
- **Location:** `src/utils/theme.js:56-80`, `extension.js:110-125`
- **Verbatim Evidence:**
```js
// src/utils/theme.js:56-80
export class Theme {
  /** @type {St.Widget | null} */
  static _accentProvider = null;

  static getThemeAccentColor(contextWidget) {
    try {
      // Lazily create a hidden dummy widget on first call
      if (!Theme._accentProvider) {
        Theme._accentProvider = new St.Widget({
          style_class: 'night-light-accent-provider',
          visible: false, // Hidden from view, but still processed by shell
        });

        // CRITICAL: The widget MUST be attached to the stage hierarchy
        // so GNOME Shell's CSS engine computes its theme node.
        const stage = contextWidget?.get_stage?.() || global.stage;
        if (stage) {
          stage.add_child(Theme._accentProvider);
        }
      }
```
- **Mechanism & Impact:**
  `Theme._accentProvider` is added directly to `global.stage` and is **never** destroyed or removed in `disable()` (nor does `Theme` expose a `destroy()` method). Additionally, if `stage` is temporarily unavailable on the first call, `Theme._accentProvider` remains non-null and permanently unparented so subsequent calls never attach it. Leaving stage actors attached after `disable()` violates EGO lifecycle rules and `AGENTS.md` ("DOM Detachment").
- **Remediation:**
  Add `static destroy()` on `Theme`, re-check `Theme._accentProvider.get_parent()` if initially unparented, and invoke `Theme.destroy()` in `extension.js:disable()`:
```diff
--- a/src/utils/theme.js
+++ b/src/utils/theme.js
@@ -58,6 +58,13 @@ export class Theme {
   /** @type {St.Widget | null} */
   static _accentProvider = null;
 
+  static destroy() {
+    if (Theme._accentProvider) {
+      Theme._accentProvider.destroy();
+      Theme._accentProvider = null;
+    }
+  }
+
   static getThemeAccentColor(contextWidget) {
     try {
       // Lazily create a hidden dummy widget on first call
@@ -66,11 +73,11 @@ export class Theme {
           style_class: 'night-light-accent-provider',
           visible: false, // Hidden from view, but still processed by shell
         });
+      }
 
-        const stage = contextWidget?.get_stage?.() || global.stage;
+      if (!Theme._accentProvider.get_parent()) {
+        const stage = contextWidget?.get_stage?.() || global.stage;
         if (stage) {
           stage.add_child(Theme._accentProvider);
         }
       }
```
And in `extension.js:124` (inside `disable()`): call `Theme.destroy();`.

---

#### `[MED-02]` 30-Second Schedule Status Timer Permanently Self-Terminates During Any Temporary Pause and Leaves a Dangling `GSource` ID

- **ID & Title:** `[MED-02] 30-Second Schedule Status Timer Permanently Self-Terminates During Any Temporary Pause and Leaves a Dangling GSource ID`
- **Location:** `src/models/nlsQuickMenuToggle.js:257-270`, `src/models/nlsQuickMenuToggle.js:441-444`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickMenuToggle.js:257-270
      this._timeoutId = GLib.timeout_add_seconds(
        GLib.PRIORITY_DEFAULT,
        30,
        () => {
          if (this._statusLabel && this._settings && !this._pauseTimeoutId) {
            this._statusLabel.text = ColorSettings.getNightLightScheduleStatus(
              this._settings,
              this._extensionSettings
            );
            return GLib.SOURCE_CONTINUE;
          }
          return GLib.SOURCE_REMOVE;
        }
      );
```
```js
// src/models/nlsQuickMenuToggle.js:441-444
      if (this._timeoutId) {
        GLib.Source.remove(this._timeoutId);
        this._timeoutId = null;
      }
```
- **Mechanism & Impact:**
  Whenever a user activates any pause button (`5m`, `15m`, `30m`, `1h`), `this._pauseTimeoutId` becomes non-null. On the next 30-second tick, `!this._pauseTimeoutId` (`line 261`) is `false`, so the callback returns `GLib.SOURCE_REMOVE` (`line 268`) without setting `this._timeoutId = null`. Consequently:
  1. After the pause finishes, the 30-second schedule countdown timer is permanently dead for the remainder of the session.
  2. `this._timeoutId` retains a freed GLib source ID; calling `GLib.Source.remove(this._timeoutId)` in `destroy()` (`line 442`) emits `GLib-CRITICAL: Source ID ... was not found` or removes an unrelated timer if GLib recycled the integer ID.
- **Remediation:**
  Skip the status update while paused (returning `GLib.SOURCE_CONTINUE`), and only return `GLib.SOURCE_REMOVE` (after zeroing `this._timeoutId = null`) if the widget has been torn down:
```diff
--- a/src/models/nlsQuickMenuToggle.js
+++ b/src/models/nlsQuickMenuToggle.js
@@ -258,14 +258,18 @@ export const NlsQuickMenuToggle = GObject.registerClass(
         GLib.PRIORITY_DEFAULT,
         30,
         () => {
-          if (this._statusLabel && this._settings && !this._pauseTimeoutId) {
+          if (!this._statusLabel || !this._settings) {
+            this._timeoutId = null;
+            return GLib.SOURCE_REMOVE;
+          }
+          if (!this._pauseTimeoutId) {
             this._statusLabel.text = ColorSettings.getNightLightScheduleStatus(
               this._settings,
               this._extensionSettings
             );
-            return GLib.SOURCE_CONTINUE;
           }
-          return GLib.SOURCE_REMOVE;
+          return GLib.SOURCE_CONTINUE;
         }
       );
```

---

#### `[MED-03]` Temporary Pause Corrupts User's `night-light-enabled` State on Duration Switch and Across Screen Lock / `disable()`

- **ID & Title:** `[MED-03] Temporary Pause Corrupts User's night-light-enabled State on Duration Switch and Across Screen Lock / disable()`
- **Location:** `src/models/nlsQuickMenuToggle.js:352-361`, `src/models/nlsQuickMenuToggle.js:435-440`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickMenuToggle.js:352-361
    _startPause(totalSeconds, selectedBtn) {
      if (this._pauseTimeoutId) {
        GLib.Source.remove(this._pauseTimeoutId);
        this._pauseTimeoutId = null;
      }

      this._originalStateBeforePause =
        this._settings?.get_boolean(ENABLE_KEY) || false;
      this._settings?.set_boolean(ENABLE_KEY, false);
```
```js
// src/models/nlsQuickMenuToggle.js:435-440
    destroy() {
      if (this._pauseTimeoutId) {
        GLib.Source.remove(this._pauseTimeoutId);
        this._pauseTimeoutId = null;
      }
```
- **Mechanism & Impact:**
  1. **Switching Pause Durations:** When Night Light is active (`true`) and the user clicks `5m`, `ENABLE_KEY` is set to `false` (`line 360`). If the user then clicks `15m` while still paused, `_startPause()` removes `_pauseTimeoutId` first (`lines 353-356`) and then re-reads `this._settings.get_boolean(ENABLE_KEY)` (`line 359`) — which is now `false` — overwriting `this._originalStateBeforePause = false`. When the `15m` pause expires, Night Light stays permanently `false`.
  2. **Locking Screen During Pause:** Locking the screen triggers `disable()` -> `destroy()`, which deletes `_pauseTimeoutId` (`lines 436-439`) without restoring `_originalStateBeforePause`, leaving the user's system-wide `night-light-enabled` GSetting stuck at `false`.
- **Remediation:**
  Capture `_originalStateBeforePause` **only** when transitioning from unpaused -> paused, and restore `_originalStateBeforePause` in `destroy()` if a pause was active:
```diff
--- a/src/models/nlsQuickMenuToggle.js
+++ b/src/models/nlsQuickMenuToggle.js
@@ -350,13 +350,15 @@ export const NlsQuickMenuToggle = GObject.registerClass(
      * @param {St.Button} selectedBtn
      */
     _startPause(totalSeconds, selectedBtn) {
+      const wasAlreadyPaused = this._pauseTimeoutId !== null;
       if (this._pauseTimeoutId) {
         GLib.Source.remove(this._pauseTimeoutId);
         this._pauseTimeoutId = null;
       }
 
-      this._originalStateBeforePause =
-        this._settings?.get_boolean(ENABLE_KEY) || false;
+      if (!wasAlreadyPaused) {
+        this._originalStateBeforePause =
+          this._settings?.get_boolean(ENABLE_KEY) || false;
+      }
       this._settings?.set_boolean(ENABLE_KEY, false);
```
```diff
--- a/src/models/nlsQuickMenuToggle.js
+++ b/src/models/nlsQuickMenuToggle.js
@@ -436,6 +438,10 @@ export const NlsQuickMenuToggle = GObject.registerClass(
       if (this._pauseTimeoutId) {
         GLib.Source.remove(this._pauseTimeoutId);
         this._pauseTimeoutId = null;
+        this._settings?.set_boolean(
+          ENABLE_KEY,
+          this._originalStateBeforePause || false
+        );
       }
```

---

#### `[MED-04]` Clutter Actor Reparenting Order Causes `clutter_actor_insert_child_below` Assertion and Stock Night Light Visibility Desync

- **ID & Title:** `[MED-04] Clutter Actor Reparenting Order Causes clutter_actor_insert_child_below Assertion and Stock Night Light Visibility Desync`
- **Location:** `src/models/nlsSystemIndicator.js:52-64`, `src/models/nlsSystemIndicator.js:83-113`, `src/models/nlsSystemIndicator.js:149-156`, `extension.js:101-104`
- **Verbatim Evidence:**
```js
// src/models/nlsSystemIndicator.js:52-63
      this.quickToggle = new NlsQuickMenuToggle(extension);
      // FIXME: pushing this.quickToggle generates a warning. Removing it breaks quickSettings toggle. Warning:
      // clutter_actor_insert_child_below: assertion 'child->priv->parent == NULL' failed
      this.quickSettingsItems.push(this.quickToggle);

      this._stockNightLight = null;
      this._stockParent = null;
      this._initId = 0;
      this._retryCount = 0;

      // Attempt immediate replacement, with fallback polling if shell is still starting up
      this._tryReplaceStockToggle();
```
```js
// extension.js:101-104
    if (!this._indicator && Main.panel.statusArea.quickSettings) {
      this._indicator = new NlsSystemIndicator(this);
      Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }
```
```js
// src/models/nlsSystemIndicator.js:149-156
      if (this._stockNightLight) {
        const stockActor = this._stockNightLight.quickSettingsItems?.[0];
        if (stockActor) {
          stockActor.visible = true;
        }
        this._stockNightLight.visible = true;
        this._stockNightLight = null;
      }
```
- **Mechanism & Impact:**
  1. **Root Cause of Clutter Critical Assertion:** `new NlsSystemIndicator(this)` calls `this._tryReplaceStockToggle()` inside `_init()` **before** `extension.js:103` calls `addExternalIndicator(this._indicator)`. `_tryReplaceStockToggle()` parents `this.quickToggle` into `quickSettings._grid` (`lines 105-108`). Immediately afterward, `addExternalIndicator` attempts `this._grid.insert_child_below(this.quickToggle, ...)` expecting `parent == NULL`, triggering `clutter_actor_insert_child_below: assertion 'child->priv->parent == NULL' failed`.
  2. **Stock Visibility Desync:** Whenever `org.gnome.SettingsDaemon.Color` updates (including when the user drags this extension's slider!), GNOME Shell's internal `_nightLight._sync()` re-evaluates `.visible` on both the top-panel `_nightLight` indicator and `stockActor`, causing **duplicate Night Light buttons** to appear simultaneously unless `notify::visible` is suppressed. Conversely, `destroy()` (`lines 152, 154`) unconditionally sets `.visible = true` even when Night Light was off or hardware-unsupported.
- **Remediation:**
  Call `addExternalIndicator(this._indicator)` **before** invoking `this._indicator.replaceStockToggle()`, reorder within `_stockParent` via `set_child_at_index`, suppress `notify::visible` while enabled, and restore via `_stockNightLight._sync?.()` (or saved prior booleans) on `destroy()`:
```diff
--- a/extension.js
+++ b/extension.js
@@ -101,6 +101,7 @@ export default class NightLightSliderGnomeExtension extends Extension {
     if (!this._indicator && Main.panel.statusArea.quickSettings) {
       this._indicator = new NlsSystemIndicator(this);
       Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
+      this._indicator.startStockReplacement();
     }
   }
```
And inside `NlsSystemIndicator`: remove `this._tryReplaceStockToggle()` from `_init()`, rename it `startStockReplacement()`, use `this._stockParent.set_child_at_index(this.quickToggle, stockIndex)` when `this.quickToggle.get_parent() === this._stockParent`, save `_prevStockVisible` / `_prevActorVisible` (plus a `connectObject('notify::visible', ...)` guard), and restore those saved states or call `this._stockNightLight._sync?.()` in `destroy()`.

---

#### `[MED-05]` Unclamped Temperature Normalization/Denormalization Renders Slider Thumb Off-Canvas and Desynchronizes Keyboard Stepping

- **ID & Title:** `[MED-05] Unclamped Temperature Normalization/Denormalization Renders Slider Thumb Off-Canvas and Desynchronizes Keyboard Stepping`
- **Location:** `src/utils/temperature.js:48-63`, `src/models/nlsQuickSettingsItem.js:174-198`, `src/models/nlsQuickSettingsItem.js:277-278`, `src/models/nlsQuickSettingsItem.js:440-449`
- **Verbatim Evidence:**
```js
// src/utils/temperature.js:48-63
  static normalize(temp, inverted = false) {
    const ratio = (temp - this.MIN_TEMP) / this.TEMP_RANGE;
    return inverted ? ratio : 1 - ratio;
  }

  static denormalize(value, inverted = false) {
    const val = inverted ? value : 1 - value;
    return Math.round(val * this.TEMP_RANGE + this.MIN_TEMP);
  }
```
```js
// src/models/nlsQuickSettingsItem.js:277-278 & 440-443
        const thumbX =
          padding + (1.0 - (this._value ?? VALUE_DEFAULT)) * usableWidth;
// ...
      const temperature = this._colorSettings.get_uint(TEMPERATURE_KEY);
      if (!temperature) return;

      const val = Temperature.normalize(temperature, this._isInverted());
```
- **Mechanism & Impact:**
  `org.gnome.settings-daemon.plugins.color` defines `night-light-temperature` as an unconstrained `uint32` (`0..4294967295`; GNOME's own neutral daylight value is `6500`, and power users often configure `1000`–`6500` via `gsettings`). Because `Temperature.normalize()` neither validates finiteness nor clamps to `[0, 1]`:
  - At `6500K`, `this._value` becomes `1.6` (or `-0.6`), drawing `thumbX` far outside the rounded slider track (`line 278`).
  - Pressing `KEY_Right` (`Math.max(0, this._value - 0.05)`, `line 185`) requires 12 keypresses before the thumb enters `[0, 1]`.
  - Calling `Temperature.denormalize()` with non-finite or out-of-range inputs produces `NaN` or negative integers unsuitable for `set_uint()`.
- **Remediation:**
```diff
--- a/src/utils/temperature.js
+++ b/src/utils/temperature.js
@@ -46,8 +46,12 @@ export class Temperature {
    * @returns {number}
    */
   static normalize(temp, inverted = false) {
-    const ratio = (temp - this.MIN_TEMP) / this.TEMP_RANGE;
+    if (typeof temp !== 'number' || !Number.isFinite(temp)) {
+      return 0.5;
+    }
+    const clamped = Math.max(this.MIN_TEMP, Math.min(this.MAX_TEMP, temp));
+    const ratio = (clamped - this.MIN_TEMP) / this.TEMP_RANGE;
     return inverted ? ratio : 1 - ratio;
   }
 
   static denormalize(value, inverted = false) {
+    const safeVal =
+      typeof value === 'number' && Number.isFinite(value)
+        ? Math.max(0, Math.min(1, value))
+        : 0.5;
-    const val = inverted ? value : 1 - value;
+    const val = inverted ? safeVal : 1 - safeVal;
     return Math.round(val * this.TEMP_RANGE + this.MIN_TEMP);
   }
```

---

#### `[MED-06]` Slider Inversion Logic Triple-Negates `invert-slider`, Reversing Documented Schema Behavior

- **ID & Title:** `[MED-06] Slider Inversion Logic Triple-Negates invert-slider, Reversing Documented Schema Behavior`
- **Location:** `src/models/nlsQuickSettingsItem.js:131-132`, `src/models/nlsQuickSettingsItem.js:277-278`, `src/models/nlsQuickSettingsItem.js:406-410`, `src/utils/temperature.js:48-63`, `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:12-18`
- **Verbatim Evidence:**
```xml
<!-- schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:12-18 -->
    <key type="b" name="invert-slider">
      <default>false</default>
      <summary>Invert Slider Direction</summary>
      <description>
        Invert slider behavior so sliding right increases redshift.
      </description>
    </key>
```
```js
// src/models/nlsQuickSettingsItem.js:406-410
    _isInverted() {
      return this._extensionSettings
        ? !this._extensionSettings?.get_boolean('invert-slider')
        : true;
    }
```
- **Mechanism & Impact:**
  Direction inversion is applied **three times**:
  1. `updateValueFromEvent` (`line 132`) and `thumbX` (`line 278`) invert stage X via `1.0 - val` (left = `1.0`, right = `0.0`).
  2. `Temperature.denormalize` (`src/utils/temperature.js:61`) computes `inverted ? value : 1 - value`.
  3. `_isInverted()` (`line 408`) **negates** `get_boolean('invert-slider')`!
  Consequently, when `invert-slider` is `false` (default), `_isInverted()` returns `true`, so sliding right (`this._value = 0.0`) yields `1700K` (maximum redshift). When the user enables `invert-slider = true` — explicitly documented in `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:16` as *"Invert slider behavior so sliding right increases redshift"* — `_isInverted()` returns `false`, making sliding right yield `4700K` (**decreasing** redshift, opposite to the schema specification).
- **Remediation:**
  Eliminate the triple negation: store `_value` directly as left-to-right progress `[0.0 .. 1.0]`, make `_isInverted()` return `Boolean(this._extensionSettings?.get_boolean('invert-slider'))` without `!`, and update `gschema.xml` description so default (`false`: cool-left `4700K` / 0% redshift -> warm-right `1700K` / 100% redshift, matching standard GNOME Display Settings) and `invert-slider` (`true`: warm-left `1700K` / 100% redshift -> cool-right `4700K` / 0% redshift) match 1-to-1.

---

#### `[MED-07]` Missing Pointer Grab Leaves Slider Stuck in Dragging Mode (`_dragging = true`) When Released Outside Widget

- **ID & Title:** `[MED-07] Missing Pointer Grab Leaves Slider Stuck in Dragging Mode (_dragging = true) When Released Outside Widget`
- **Location:** `src/models/nlsQuickSettingsItem.js:141-162`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickSettingsItem.js:141-162
      this._drawingArea.connect('button-press-event', (actor, event) => {
        this._dragging = true;
        this._clicked = true;
        this.grab_key_focus();
        this.remove_style_pseudo_class('focus');
        this._drawingArea?.queue_repaint();
        updateValueFromEvent(actor, event);
        return Clutter.EVENT_STOP;
      });

      this._drawingArea.connect('motion-event', (actor, event) => {
        if (this._dragging) {
          updateValueFromEvent(actor, event);
          return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
      });

      this._drawingArea.connect('button-release-event', () => {
        this._dragging = false;
        return Clutter.EVENT_STOP;
      });
```
- **Mechanism & Impact:**
  `button-press-event` sets `this._dragging = true` without acquiring a Clutter pointer grab (`global.stage.grab(this._drawingArea)`). If the user presses down on the 28px slider, moves the pointer vertically outside `_drawingArea`, and releases the mouse button, `_drawingArea` never receives `button-release-event`. `this._dragging` stays permanently `true`, so any subsequent unclicked hover motion over `_drawingArea` mutates Night Light temperature.
- **Remediation:**
  Acquire `this._grab = global.stage.grab(this._drawingArea)` on `button-press-event`, dismiss `this._grab?.dismiss()` on `button-release-event` and in `destroy()`, and verify `(event.get_state() & Clutter.ModifierType.BUTTON1_MASK)` during `motion-event`:
```diff
--- a/src/models/nlsQuickSettingsItem.js
+++ b/src/models/nlsQuickSettingsItem.js
@@ -140,6 +140,8 @@ export const NlsQuickSettingsItem = GObject.registerClass(
 
       this._drawingArea.connect('button-press-event', (actor, event) => {
         this._dragging = true;
+        this._grab?.dismiss();
+        this._grab = global.stage.grab(actor);
         this._clicked = true;
         this.grab_key_focus();
         this.remove_style_pseudo_class('focus');
@@ -157,6 +159,8 @@ export const NlsQuickSettingsItem = GObject.registerClass(
 
       this._drawingArea.connect('button-release-event', () => {
         this._dragging = false;
+        this._grab?.dismiss();
+        this._grab = null;
         return Clutter.EVENT_STOP;
       });
```
(Also call `this._grab?.dismiss(); this._grab = null;` in `destroy()`.)

---

#### `[MED-08]` Unthrottled `dconf` Writes and Gamma LUT Updates on Every `motion-event` During Slider Drag

- **ID & Title:** `[MED-08] Unthrottled dconf Writes and Gamma LUT Updates on Every motion-event During Slider Drag`
- **Location:** `src/models/nlsQuickSettingsItem.js:134-138`, `src/models/nlsQuickSettingsItem.js:151-157`, `src/models/nlsQuickSettingsItem.js:415-428`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickSettingsItem.js:415-428
    _onSliderChanged() {
      if (
        this._value === null ||
        this._value === undefined ||
        this._syncing ||
        !this._colorSettings
      )
        return;
      const temperature = Temperature.denormalize(
        this._value,
        this._isInverted()
      );
      this._colorSettings.set_uint(TEMPERATURE_KEY, temperature);
    }
```
- **Mechanism & Impact:**
  High-polling-rate mice (1,000–8,000 Hz) generate hundreds of sub-pixel `motion-event` notifications per second. Every distinct float `this._value` invokes `_colorSettings.set_uint(...)`, even when `Temperature.denormalize()` rounds to the same integer Kelvin, and floods `dconf-service` and `gsd-color` (which recomputes and pushes hardware gamma/CTM LUTs over Mutter D-Bus on every key change).
- **Remediation:**
  Skip redundant writes when `temperature === this._lastWrittenTemp` and coalesce rapid drag updates to ~30–60 Hz (`GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, ...)` cleaned up in `destroy()`):
```diff
--- a/src/models/nlsQuickSettingsItem.js
+++ b/src/models/nlsQuickSettingsItem.js
@@ -424,6 +424,9 @@ export const NlsQuickSettingsItem = GObject.registerClass(
       const temperature = Temperature.denormalize(
         this._value,
         this._isInverted()
       );
-      this._colorSettings.set_uint(TEMPERATURE_KEY, temperature);
+      if (this._colorSettings.get_uint(TEMPERATURE_KEY) !== temperature) {
+        this._colorSettings.set_uint(TEMPERATURE_KEY, temperature);
+      }
     }
```

---

#### `[MED-09]` Uncancelled Async Fallback in "Display Settings" Uses Unregistered URI, Bare `$PATH` Command Line, Uncaught `launch()`, and Lacks `allowSettings` Guard

- **ID & Title:** `[MED-09] Uncancelled Async Fallback in "Display Settings" Uses Unregistered URI, Bare $PATH Command Line, Uncaught launch(), and Lacks allowSettings Guard`
- **Location:** `src/models/nlsQuickMenuToggle.js:305-331`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickMenuToggle.js:305-331
      this._settingsAction = this.menu.addAction(_('Display Settings'), () => {
        Main.panel.statusArea.quickSettings?.menu.close();
        Main.overview.hide();

        try {
          Gio.AppInfo.launch_default_for_uri_async(
            'gnome-control-center://display',
            null,
            null,
            (_source, result) => {
              try {
                Gio.AppInfo.launch_default_for_uri_finish(result);
              } catch {
                let appInfo = Gio.AppInfo.create_from_commandline(
                  'gnome-control-center display',
                  'Display Settings',
                  Gio.AppInfoCreateFlags.NONE
                );
                let context = global.create_app_launch_context(0, -1);
                appInfo.launch([], context);
              }
            }
          );
        } catch (/** @type {any} */ e) {
          logger.error(`Failed to launch settings panel: ${e.message}`);
        }
      });
```
- **Mechanism & Impact:**
  1. Upstream GNOME does not register a `gnome-control-center://` URI handler, so `launch_default_for_uri_async` reliably fails into the async `catch` branch.
  2. No `Gio.Cancellable` is passed (`line 313`) and `Main.sessionMode.allowSettings` is not checked before spawning.
  3. `Gio.AppInfo.create_from_commandline('gnome-control-center display', ...)` resolves bare `gnome-control-center` through `$PATH` rather than GNOME Shell's `Shell.AppSystem` `.desktop` database.
  4. `appInfo.launch([], context)` (`line 324`) runs inside an async callback **outside** the outer `try/catch` (`line 309`); if `gnome-control-center` is missing, it throws an unhandled `GLib.Error` into the GJS main loop (**Chain D**).
- **Remediation:**
  Use GNOME Shell's built-in `QuickMenuToggle` / `PopupMenu.addSettingsAction` (`this.menu.addSettingsAction(_('Display Settings'), 'gnome-display-panel.desktop')`), which natively checks `Main.sessionMode.allowSettings`, hides the action when settings are disallowed, and launches the `.desktop` entry via `Shell.AppSystem` without `$PATH` command-line parsing:
```diff
--- a/src/models/nlsQuickMenuToggle.js
+++ b/src/models/nlsQuickMenuToggle.js
@@ -305,27 +305,8 @@ export const NlsQuickMenuToggle = GObject.registerClass(
-      this._settingsAction = this.menu.addAction(_('Display Settings'), () => {
-        Main.panel.statusArea.quickSettings?.menu.close();
-        Main.overview.hide();
-
-        try {
-          Gio.AppInfo.launch_default_for_uri_async(
-            'gnome-control-center://display',
-            null,
-            null,
-            (_source, result) => {
-              try {
-                Gio.AppInfo.launch_default_for_uri_finish(result);
-              } catch {
-                let appInfo = Gio.AppInfo.create_from_commandline(
-                  'gnome-control-center display',
-                  'Display Settings',
-                  Gio.AppInfoCreateFlags.NONE
-                );
-                let context = global.create_app_launch_context(0, -1);
-                appInfo.launch([], context);
-              }
-            }
-          );
-        } catch (/** @type {any} */ e) {
-          logger.error(`Failed to launch settings panel: ${e.message}`);
-        }
-      });
+      this._settingsAction = this.menu.addSettingsAction(
+        _('Display Settings'),
+        'gnome-display-panel.desktop'
+      );
```

---

#### `[MED-10]` Schedule Status Ignores Master `night-light-enabled` Switch and Produces `NaNm` / Negative Minutes on Malformed Doubles, Null GeoClue Coordinates, or Polar Sun

- **ID & Title:** `[MED-10] Schedule Status Ignores Master night-light-enabled Switch and Produces NaNm / Negative Minutes on Malformed Doubles, Null GeoClue Coordinates, or Polar Sun`
- **Location:** `src/utils/colorSettings.js:89-97`, `src/utils/colorSettings.js:149-242`, `src/utils/geoClueLocation.js:112-115`, `src/utils/sunCalculator.js:47-49`, `src/utils/sunCalculator.js:85-96`
- **Verbatim Evidence:**
```js
// src/utils/colorSettings.js:149-150 & 196-236
      enabled = colorSettings.get_boolean(ENABLE_KEY);
      automatic = colorSettings.get_boolean(AUTOMATIC_KEY);
      // ...
        try {
          start = colorSettings.get_double(START_KEY);
        } catch {
          // Keep default if key read fails
        }
      // ...
      const active =
        start < end
          ? currentHours >= start && currentHours < end
          : currentHours >= start || currentHours < end;

      let diffHours = (active ? end : start) - currentHours;
      if (diffHours < 0) diffHours += 24;

      const totalMinutes = Math.round(diffHours * 60);
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
```
```js
// src/utils/sunCalculator.js:47-49 & 85-96
  const start = new Date(date.getFullYear(), 0, 0);
  const diff = date.getTime() - start.getTime();
  const dayOfYear = Math.floor(diff / (1000 * 60 * 60 * 24));
  // ...
    if (Number.isNaN(cosH) || cosH > 1) return isSunrise ? 6.0 : 18.0;
    if (cosH < -1) return isSunrise ? 0.0 : 24.0;
  // ...
    let UT = (T - lngHour + 24) % 24;
    const tzOffsetHours = -date.getTimezoneOffset() / 60;

    return (UT + tzOffsetHours + 24) % 24;
```
- **Mechanism & Impact:**
  1. **Master Enable Ignored (`src/utils/colorSettings.js:149, 223-242`):** When `night-light-enabled` is `false` in automatic or custom schedule mode, `enabled` is ignored — displaying `"Turns off at sunrise (in 6h 15m)"` at night when Night Light is **already off**, or `"Turns on at sunset (in 2h 10m)"` when Night Light is disabled and will not turn on.
  2. **Unvalidated Schedule Doubles (`src/utils/colorSettings.js:197-235`):** `night-light-schedule-from`/`to` have no `<range>` in `gsettings-desktop-schemas`. `NaN`, `Infinity`, or values `< -24` / `> 48` produce `"Turns on in NaNm"` or negative minutes (`"Turns on in -5280m"`).
  3. **Null GeoClue Property Poisoning (`src/utils/geoClueLocation.js:112-115` -> `src/utils/colorSettings.js:89`):** Unvalidated `{ lat: null, lon: null }` passes `if (loc)`, poisoning `_cachedGeoclueLocation` and computing Null Island `(0°N, 0°E)` sun times.
  4. **Solar Math Edge Bugs (`src/utils/sunCalculator.js:47-49, 85-96`):**
     - `dayOfYear` uses local `getTime()` across DST transitions, shifting `diff / 86400000` by `-1h` in summer so `Math.floor` is off by `-1` day throughout DST (use `Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)`).
     - JavaScript `%` is remainder, not Euclidean modulo: at high latitudes near the International Date Line around early November (`T - lngHour < -24`, e.g., `lat = 74.3, lon = 180`, Nov 3 -> `T - lngHour = -24.22`), `(T - lngHour + 24) % 24` evaluates negative (`-0.22`), and if `UT + tzOffsetHours + 24 < 0`, `calcTime` returns a negative hour.
     - Polar Day returns `{ sunrise: 0.0, sunset: 24.0 }`, causing `src/utils/colorSettings.js:228` to report a daily midnight sunset during 24-hour Arctic summer daylight.
- **Remediation:**
  1. If `!enabled`, return `resolveTemplate('fallback', 'inactive')` (e.g., `'Night Light disabled'`) before computing schedule transitions.
  2. Sanitize `start` and `end`: `const normHour = (h, def) => (typeof h === 'number' && Number.isFinite(h) ? ((h % 24) + 24) % 24 : def);`.
  3. In `sunCalculator.js`, compute `dayOfYear` with `Date.UTC(...)` and normalize hours via `const mod24 = (x) => ((x % 24) + 24) % 24;`.

---

#### `[MED-11]` Unbounded Multi-Line Status Template Strings Can Overflow Quick Settings Layout and Stall Pango Rendering

- **ID & Title:** `[MED-11] Unbounded Multi-Line Status Template Strings Can Overflow Quick Settings Layout and Stall Pango Rendering`
- **Location:** `src/utils/colorSettings.js:128-145`, `src/models/nlsQuickMenuToggle.js:137-144`, `prefs.js:234-248`
- **Verbatim Evidence:**
```js
// src/utils/colorSettings.js:128-137
    const resolveTemplate = (category, state) => {
      const prefKey = `status-${category}-${state}`;
      if (extensionSettings) {
        try {
          if (extensionSettings.settings_schema?.has_key(prefKey)) {
            const customVal = extensionSettings.get_string(prefKey);
            if (customVal && customVal.trim() !== '') {
              return customVal;
            }
          }
```
```js
// src/models/nlsQuickMenuToggle.js:137-144
      this._statusLabel = new St.Label({
        text: ColorSettings.getNightLightScheduleStatus(
          this._settings,
          this._extensionSettings
        ),
        style_class: 'popup-menu-item-subtitle nls-status-lbl',
        x_align: Clutter.ActorAlign.START,
      });
```
- **Mechanism & Impact:**
  Neither `resolveTemplate()` nor `this._statusLabel` nor `prefs.js:addEntryRow()` enforces a maximum character length, strips control/newline characters (`\r`, `\n`, `\0`), or enables Pango single-line ellipsization. Writing a multi-kilobyte or multi-thousand-line string to `status-automatic-active` expands the Quick Settings popup off-screen (pushing system power/network controls out of reach) and forces synchronous large-surface Pango/Cogl texture rasterization on the compositor main thread.
- **Remediation:**
  Normalize whitespace and clamp template length (e.g., 160 chars) in `resolveTemplate`, and enable single-line ellipsization on `_statusLabel`:
```diff
--- a/src/utils/colorSettings.js
+++ b/src/utils/colorSettings.js
@@ -131,8 +131,9 @@ export class ColorSettings {
         try {
           if (extensionSettings.settings_schema?.has_key(prefKey)) {
             const customVal = extensionSettings.get_string(prefKey);
-            if (customVal && customVal.trim() !== '') {
-              return customVal;
+            const sanitized = customVal?.replace(/[\r\n\0]+/g, ' ').trim();
+            if (sanitized) {
+              return sanitized.slice(0, 160);
             }
           }
         } catch {
```
And in `src/models/nlsQuickMenuToggle.js:144` (import `Pango from 'gi://Pango'`):
```js
this._statusLabel.clutter_text.single_line_mode = true;
this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
```

---

#### `[MED-12]` Extension `.zip` Archive Bundles 760 KB of `assets/` Screenshots and `README.md` (`EGO Rejection Blocker`)

- **ID & Title:** `[MED-12] Extension .zip Archive Bundles 760 KB of assets/ Screenshots and README.md (EGO Rejection Blocker)`
- **Location:** `tools/Makefile:30`, `tools/Makefile:105-110`, `tools/build-deprecated:53`
- **Verbatim Evidence:**
```makefile
# tools/Makefile:30 & 105-110
DIST_FILES := assets schemas src extension.js LICENSE metadata.json prefs.js README.md stylesheet.css
...
zip: build
	@$(call log_info, "Creating zip package...")
	(cd "$(DIST_DIR)" && $(ZIP) -r "$(ZIPNAME)" . >/dev/null)
```
```bash
# tools/build-deprecated:53
DIST_PATHS=("assets" "schemas" "src" "extension.js" "LICENSE" "metadata.json" "prefs.js" "README.md")
```
- **Mechanism & Impact:**
  1. `tools/Makefile:30` packages `assets/` (`screenshot-01.png`, `screenshot-02.png`, `screenshot-03.png` = **760,763 bytes**, or **84%** of the 904 KB archive) and `README.md` into the distributable `.zip`. EGO review rules forbid bundling repository screenshots, `README.md`, and non-runtime assets inside extension archives.
  2. `tools/build-deprecated:53` additionally omits `stylesheet.css`, producing a broken unstyled package if executed, and should be deleted.
- **Remediation:**
  Remove `assets` and `README.md` from `DIST_FILES` (or replace custom `zip -r` with `gnome-extensions pack --extra-source=src --extra-source=LICENSE --force`), and delete `tools/build-deprecated`:
```diff
--- a/tools/Makefile
+++ b/tools/Makefile
@@ -27,7 +27,7 @@ GNOME_EXTENSIONS := gnome-extensions
 METADATA := metadata.json
 DIST_DIR := ./dist
 SCHEMAS_DIR := schemas
-DIST_FILES := assets schemas src extension.js LICENSE metadata.json prefs.js README.md stylesheet.css
+DIST_FILES := schemas src extension.js LICENSE metadata.json prefs.js stylesheet.css
```

---

#### `[MED-13]` Dead GSettings Unbind Code Due to `void` Return of `Gio.Settings.prototype.bind()`

- **ID & Title:** `[MED-13] Dead GSettings Unbind Code Due to void Return of Gio.Settings.prototype.bind()`
- **Location:** `src/models/nlsQuickMenuToggle.js:69-70`, `src/models/nlsQuickMenuToggle.js:94-99`, `src/models/nlsQuickMenuToggle.js:450-453`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickMenuToggle.js:94-99
      this._binding = this._settings.bind(
        ENABLE_KEY,
        this,
        'checked',
        Gio.SettingsBindFlags.DEFAULT
      );
```
```js
// src/models/nlsQuickMenuToggle.js:450-453
      if (this._binding) {
        this._binding.unbind();
        this._binding = null;
      }
```
- **Mechanism & Impact:**
  Unlike `GObject.Object.prototype.bind_property()` (which returns a `GBinding` instance), `Gio.Settings.prototype.bind()` (`g_settings_bind` in GIO) returns **`void` (`undefined`)** in GJS. Consequently, `this._binding` is permanently `undefined`, `if (this._binding)` at line 450 never executes, and the GSettings-to-property binding on `this.checked` remains active after `destroy()` until GJS garbage collection finalizes the underlying GObject wrapper.
- **Remediation:**
  Remove `this._binding` and invoke `Gio.Settings.unbind(this, 'checked')` explicitly in `destroy()`:
```diff
--- a/src/models/nlsQuickMenuToggle.js
+++ b/src/models/nlsQuickMenuToggle.js
@@ -67,8 +67,6 @@ export const NlsQuickMenuToggle = GObject.registerClass(
 
       this._extension = extension;
-      /** @type {any} */
-      this._binding = null;
       /** @type {any} */
       this._settingsConnections = [];
@@ -91,7 +89,7 @@ export const NlsQuickMenuToggle = GObject.registerClass(
           ? extension.getSettings()
           : null;
 
-      this._binding = this._settings.bind(
+      this._settings.bind(
         ENABLE_KEY,
         this,
         'checked',
@@ -447,10 +445,7 @@ export const NlsQuickMenuToggle = GObject.registerClass(
         this.menu.close();
       }
 
-      if (this._binding) {
-        this._binding.unbind();
-        this._binding = null;
-      }
+      Gio.Settings.unbind(this, 'checked');
```

---

### LOW

#### `[LOW-01]` Untracked Signal Connections, Optional-Chaining `undefined` Handler IDs, and Uncleared References in `destroy()`

- **ID & Title:** `[LOW-01] Untracked Signal Connections, Optional-Chaining undefined Handler IDs, and Uncleared References in destroy()`
- **Location:** `src/models/nlsQuickMenuToggle.js:103-113`, `src/models/nlsQuickMenuToggle.js:179-185`, `src/models/nlsQuickMenuToggle.js:210-228`, `src/models/nlsQuickMenuToggle.js:239-253`, `src/models/nlsQuickMenuToggle.js:435-503`, `src/models/nlsQuickSettingsItem.js:141-217`, `src/models/nlsQuickSettingsItem.js:499`, `src/models/nlsSystemIndicator.js:143-167`
- **Verbatim Evidence:**
```js
// src/models/nlsQuickMenuToggle.js:103-113
      if (this.menu._headerIcon) {
        this.menu._headerIcon.reactive = true;
        this.menu._headerIcon.set_track_hover(true);
        this.menu._headerIcon.connect('button-release-event', () => {
          if (!this._settings) return Clutter.EVENT_PROPAGATE;

          const current = this._settings.get_boolean(ENABLE_KEY);
          this._settings.set_boolean(ENABLE_KEY, !current);
          return Clutter.EVENT_STOP;
        });
      }
```
```js
// src/models/nlsQuickMenuToggle.js:210-212 & 239-241
        this._settingsConnections.push(
          this._settings?.connect(`changed::${key}`, () => {
// ...
          this._extensionSettingsConnections.push(
            this._extensionSettings?.connect(`changed::${key}`, () => {
```
```js
// src/models/nlsQuickSettingsItem.js:499-500
      this._colorSettings = undefined;
      this._extensionSettings = null;
```
- **Mechanism & Impact:**
  1. `this.menu._headerIcon.connect(...)` (`src/models/nlsQuickMenuToggle.js:106`, also relying on private `_headerIcon`), `btn.connect('clicked', ...)` (`src/models/nlsQuickMenuToggle.js:179`), and 7 actor signal connections in `src/models/nlsQuickSettingsItem.js:141, 151, 159, 165, 203, 210, 217` do not store signal IDs or use `connectObject(..., this)`.
  2. `this._settingsConnections.push(this._settings?.connect(...))` (`src/models/nlsQuickMenuToggle.js:210-211`) pushes `undefined` if `this._settings` is nullish, causing `disconnect(undefined)` to throw.
  3. `nlsQuickMenuToggle.js:destroy()` leaves `this._extension`, `this._settingsAction`, `this._pauseButtons`, and `this._activePauseButton` non-null; `nlsSystemIndicator.js:destroy()` leaves `this.quickToggle` and `this._extension` non-null; `src/models/nlsQuickSettingsItem.js:499` assigns `undefined` instead of `null` (violating its own `@type {Gio.Settings}` annotation at line 79).
- **Remediation:**
  Use GNOME Shell's `connectObject(..., this)` / `disconnectObject(this)` idiom across GObjects and actors, guard `if (this._settings)` before `.push()`, and null out all remaining fields in `destroy()`.

---

#### `[LOW-02]` Redundant Triple `Gio.Settings` Instantiation, Duplicate Template Signal Listeners, and Repeated Fallback Allocations

- **ID & Title:** `[LOW-02] Redundant Triple Gio.Settings Instantiation, Duplicate Template Signal Listeners, and Repeated Fallback Allocations`
- **Location:** `extension.js:65, 80-98`, `src/models/nlsQuickMenuToggle.js:89-92, 232-255`, `src/models/nlsQuickSettingsItem.js:82-100`, `src/utils/colorSettings.js:161`, `src/utils/theme.js:124, 152, 237-239`
- **Verbatim Evidence:**
```js
// extension.js:87-98
    for (const key of templateKeys) {
      this._settingsHandlers.push(
        this._settings.connect(`changed::${key}`, () => {
          if (
            this._indicator &&
            typeof this._indicator.updateStatus === 'function'
          ) {
            this._indicator.updateStatus();
          }
        })
      );
    }
```
```js
// src/models/nlsQuickMenuToggle.js:232-255
      if (this._extensionSettings) {
        [
          'status-automatic-active',
          'status-automatic-inactive',
          'status-custom-active',
          'status-custom-inactive',
        ].forEach((key) => {
          this._extensionSettingsConnections.push(
            this._extensionSettings?.connect(`changed::${key}`, () => {
              // ... calls ColorSettings.getNightLightScheduleStatus(...)
```
```js
// src/utils/colorSettings.js:161
const locSettings = new Gio.Settings({ schema: LOCATION_SCHEMA });
```
```js
// src/utils/theme.js:124, 152, 237-239
themeContext = new St.ThemeContext();
// ...
if (typeof contextWidget.get_theme_node === 'function') {
// ...
const interfaceSettings = new Gio.Settings({
  schema_id: 'org.gnome.desktop.interface',
});
```
- **Mechanism & Impact:**
  1. Three separate `Gio.Settings` instances are created for the extension schema (`extension.js:65`, `src/models/nlsQuickMenuToggle.js:91`, `src/models/nlsQuickSettingsItem.js:93-99`), and **both** `extension.js:87-98` and `src/models/nlsQuickMenuToggle.js:232-255` subscribe to the exact same four `changed::status-*` signals — running `getNightLightScheduleStatus()` twice per preference keystroke.
  2. `src/utils/colorSettings.js:161` uses the deprecated `schema:` property (deprecated since GLib 2.32 in favor of `schema_id:` or `settings_schema:`) and allocates a new `Gio.Settings` object every 30 seconds.
  3. `src/utils/theme.js:124` allocates `new St.ThemeContext()`, `line 237` allocates `new Gio.Settings(...)` inside `repaint` fallbacks, and `line 152` omits optional chaining (`contextWidget?.get_theme_node`).
- **Remediation:**
  Pass the single `this._settings` instance from `extension.js` down to child components, delete the duplicate `templateKeys` listener loop in `extension.js:80-98` (keep it in `NlsQuickMenuToggle` only), replace `new Gio.Settings({ schema: LOCATION_SCHEMA })` with `settings_schema: schemaObj` from `schemaSource.lookup(LOCATION_SCHEMA, true)`, remove `new St.ThemeContext()`, and use `contextWidget?.get_theme_node`.

---

#### `[LOW-03]` Fragile Internal `Adw.HeaderBar` Tree Scraping, Retained Closed-Window Widget References, Missing Accessibility/Row Activation, and Untranslated UI in `prefs.js`

- **ID & Title:** `[LOW-03] Fragile Internal Adw.HeaderBar Tree Scraping, Retained Closed-Window Widget References, Missing Accessibility/Row Activation, and Untranslated UI in prefs.js`
- **Location:** `prefs.js:45-61`, `prefs.js:77-130`, `prefs.js:146-196`, `prefs.js:206-224`, `prefs.js:257-266`, `src/models/nlsQuickMenuToggle.js:163-166, 400`, `metadata.json:1-9`
- **Verbatim Evidence:**
```js
// prefs.js:187-194 & 257-266
    const content = window.get_content();
    const header = content
      ? /** @type {Adw.HeaderBar | null} */ (
          this.findWidgetByType(content, Adw.HeaderBar)
        )
      : null;
    if (header) header.pack_start(button);
// ...
  findWidgetByType(parent, type) {
    for (const child of parent) {
      if (child instanceof type) return child;

      /** @type {Gtk.Widget | null} */
      const match = this.findWidgetByType(child, type);
      if (match) return match;
    }
    return null;
  }
```
```js
// prefs.js:206-222
  addBooleanSwitch(group, labelText, settingItem) {
    const gtkSwitch = new Gtk.Switch({ hexpand: true, halign: Gtk.Align.END });
    gtkSwitch.set_active(settingItem.get());
    gtkSwitch.set_valign(Gtk.Align.CENTER);

    gtkSwitch.connect('state-set', (sw) => {
      const newval = sw.get_active();
      if (newval != settingItem.get()) {
        settingItem.set(newval);
      }
    });

    const row = Adw.ActionRow.new();
    row.set_title(labelText);
    row.add_suffix(gtkSwitch);
    group.add(row);
```
- **Mechanism & Impact:**
  1. Walking `window.get_content()` to locate an internal `Adw.HeaderBar` relies on private Libadwaita widget topology and places an unlabeled `edit-clear` icon button (`prefs.js:147-148`, missing `tooltip_text` and accessible label) that wipes custom templates with one accidental click.
  2. `Prefs` (`prefs.js:45-61`) stores six GTK widget pointers on `this` without clearing them on `window.connect('close-request', ...)`.
  3. `prefs.js:151-152` hardcodes `.set(false)` instead of `settings.reset('enable-logging')` / `settings.reset('invert-slider')`.
  4. `addBooleanSwitch` (`prefs.js:206-224`) omits `row.set_activatable_widget(gtkSwitch)` (breaking row click and keyboard activation), uses loose `!=` (`line 213`), and lacks two-way `Gio.Settings.bind` (`Adw.SwitchRow` replaces the entire method cleanly).
  5. `prefs.js` (`lines 77, 81, 83, 88, 94, 102, 104, 109, 115, 121, 127`) and `src/models/nlsQuickMenuToggle.js:163-166, 400` contain hardcoded English strings without `this.gettext()` / `_()`, and `metadata.json` omits `"gettext-domain"`.
- **Remediation:**
  Use `Adw.SwitchRow` + `settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT)`, move the Reset button into a dedicated `Adw.PreferencesGroup` row with `settings.reset(...)` for all 6 keys and `tooltip_text` / accessible label, avoid storing GTK widgets on `this`, and wrap all user-facing strings in `_()` with `"gettext-domain"` set in `metadata.json`.

---

#### `[LOW-04]` CI/CD, Packaging, Version Metadata, and Developer Script Hardening Gaps

- **ID & Title:** `[LOW-04] CI/CD, Packaging, Version Metadata, and Developer Script Hardening Gaps`
- **Location:** `.github/workflows/release.yaml:16-57`, `.github/workflows/ci.yaml:14-40`, `README.md:19-23, 35`, `package.json:38-40`, `tools/update:7-16`, `tools/build:3`, `metadata.json:7-8`
- **Verbatim Evidence:**
```yaml
# .github/workflows/release.yaml:39-50
      - name: Get UUID and Version
        id: meta
        run: |
          UUID=$(jq -r .uuid metadata.json)
          VERSION=$(jq -r .version metadata.json)
          echo "uuid=$UUID" >> $GITHUB_OUTPUT
          echo "version=$VERSION" >> $GITHUB_OUTPUT

      - name: Create GitHub Release
        id: create_release
        uses: softprops/action-gh-release@v3
```
```bash
# README.md:19-23 & 35
curl -s https://api.github.com/repos/kyleabaker/gnome-night-light-slider/releases/latest \
| jq -r '.assets[] | select(.name | endswith(".zip")) | .browser_download_url' \
| xargs curl -L -o extension.zip \
&& gnome-extensions install --force extension.zip \
&& rm extension.zip
# ...
- **Fedora:** `sudo dnf make gcc glib2 zip jq npm`
```
```json
// package.json:38-40
  "dependencies": {
    "npm-check-updates": "^23.1.1"
  }
```
- **Mechanism & Impact:**
  1. `.github/workflows/release.yaml:48` runs third-party `softprops/action-gh-release@v3` by mutable major tag under `permissions: contents: write`, and `lines 43-44` write unquoted variables to `$GITHUB_OUTPUT`. Similarly, `.github/workflows/ci.yaml:34` invokes `make -f tools/Makefile`, whose `format` prerequisite (`tools/Makefile:73`) runs `prettier --write` during CI rather than read-only `--check`.
  2. `README.md:19-23` omits `-fsSL --proto '=https' --tlsv1.2` and `head -n 1`, and `README.md:35` has a broken Fedora command (`sudo dnf make ...` missing `install`).
  3. `package.json:38-40` lists `npm-check-updates` under runtime `dependencies` instead of `devDependencies`, and `./tools/build` (`tools/build:3`) unconditionally invokes `./tools/update` (`ncu -u`, mutating `package.json` across major semver versions on local builds).
  4. `metadata.json:7-8` lists `"shell-version": ["49", "50", "51"]` and `"version": 2`. EGO rejects extensions declaring unreleased GNOME Shell versions prior to beta/RC availability, and auto-manages integer `version` (`version-name` is preferred for human-readable releases) `[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`.
- **Remediation:**
  Pin GitHub Actions to full 40-char commit SHAs, quote `"$GITHUB_OUTPUT"` writes, add a non-mutating `ci` Makefile target (`prettier --check` + `eslint`), move `npm-check-updates` to `devDependencies`, remove `./tools/update` from `tools/build`, add `install` to the Fedora `dnf` command and `-fsSL` to `curl` in `README.md`, and verify `"51"` eligibility against EGO's supported shell versions at submission time.

---

## 5. GNOME Shell Best Practices & EGO Compliance

### 5.1 Lifecycle & Resource Cleanup Audit (`enable()` / `disable()`)

Every resource allocated during `enable()` was traced through `disable()` and component `destroy()` methods:

| Resource Category | Allocation Site (`file:line`) | Teardown Site (`file:line`) | EGO / Lifecycle Verdict |
| :--- | :--- | :--- | :--- |
| Extension `GSettings` + `enable-logging` & 4 template `changed::*` signals | `extension.js:65, 71-77, 87-98` | `extension.js:113-119` | **PASS** (Disconnected & nulled; however, `changed::status-*` duplicates `src/models/nlsQuickMenuToggle.js:232-255` — `[LOW-02]`). |
| Module-global `logger` enabled flag (`_isEnabled`) | `extension.js:68, 73`, `src/utils/logger.js:29` | *Missing in `extension.js:110-125`* | **FAIL (`[HIGH-04]`)** — Remains `true` after `disable()` / during `unlock-dialog`. |
| Quick Settings external indicator (`NlsSystemIndicator`) | `extension.js:102-103` | `extension.js:121-124`, `src/models/nlsSystemIndicator.js:143-167` | **PARTIAL (`[MED-04]`, `[LOW-01]`)** — Destroyed, but reparents `quickToggle` before `addExternalIndicator` (Clutter assertion) and leaves `this.quickToggle` / `this._extension` non-null. |
| Stock `_nightLight` & `stockActor` `.visible` override | `src/models/nlsSystemIndicator.js:87-93` | `src/models/nlsSystemIndicator.js:149-156` | **FAIL (`[MED-04]`)** — Forces `.visible = true` unconditionally on teardown even if Night Light is unsupported/off; lacks `notify::visible` sync guard while active. |
| Stock toggle replacement `GLib.idle_add` (`this._initId`) | `src/models/nlsSystemIndicator.js:122-134` | `src/models/nlsSystemIndicator.js:144-147` | **FAIL (`[HIGH-03]`)** — Premature `this._initId = 0` + `SOURCE_CONTINUE` spawns `2^N` concurrent idle callbacks with overwritten IDs that survive `disable()`. |
| `Gio.Settings.bind` (`night-light-enabled` <-> `checked`) | `src/models/nlsQuickMenuToggle.js:94-99` | `src/models/nlsQuickMenuToggle.js:450-453` | **FAIL (`[MED-13]`)** — `Gio.Settings.prototype.bind()` returns `void` (`undefined`); `this._binding.unbind()` is dead code and never calls `Gio.Settings.unbind(this, 'checked')`. |
| `this.menu._headerIcon` `button-release-event` | `src/models/nlsQuickMenuToggle.js:106-112` | *Relies on `super.destroy()` (`line 502`)* | **WARN (`[LOW-01]`)** — Untracked signal ID & touches private `_headerIcon` property. |
| Startup GeoClue `GLib.timeout_add_seconds` retry timer & async promise | `src/models/nlsQuickMenuToggle.js:118-135` | *None* | **FAIL (`[HIGH-01]`)** — Source ID discarded; no `Gio.Cancellable`; fires after `disable()` / on lock screen. |
| System `org.freedesktop.GeoClue2` `Client` session | `src/utils/geoClueLocation.js:69, 90-97` | *None (`Stop` / `DeleteClient` missing)* | **FAIL (`[HIGH-01]`)** — Up to 4 started GeoClue clients leaked per `enable()` cycle on `Gio.DBus.system`. |
| Module-global `_cachedGeoclueLocation` | `src/utils/colorSettings.js:39, 90` | *None* | **FAIL (`[HIGH-01]`)** — Coordinates persist in compositor RAM after `disable()`. |
| 4 pause `St.Button` `clicked` signals | `src/models/nlsQuickMenuToggle.js:179-185` | Destroyed via `this._pauseBox.destroy()` (`line 480`) | **WARN (`[LOW-01]`)** — Signal IDs untracked; `this._pauseButtons` & `this._activePauseButton` not nulled. |
| Color & extension `GSettings` `changed::*` signals in toggle | `src/models/nlsQuickMenuToggle.js:204-255` | `src/models/nlsQuickMenuToggle.js:455-467` | **PASS** (Disconnected & arrays cleared; guard `.push` against optional-chaining `undefined`). |
| 30-second schedule refresh `GLib.timeout_add_seconds` (`this._timeoutId`) | `src/models/nlsQuickMenuToggle.js:257-270` | `src/models/nlsQuickMenuToggle.js:441-444` | **FAIL (`[MED-02]`)** — Returns `SOURCE_REMOVE` during pause without clearing `this._timeoutId`, leaving dangling `GSource` ID for `GLib.Source.remove`. |
| 1-second pause countdown `GLib.timeout_add_seconds` (`this._pauseTimeoutId`) | `src/models/nlsQuickMenuToggle.js:375-387` | `src/models/nlsQuickMenuToggle.js:436-439` | **FAIL (`[MED-03]`)** — Removed in `destroy()`, **but** fails to restore `_originalStateBeforePause` to `night-light-enabled`. |
| Async URI launch (`launch_default_for_uri_async`) | `src/models/nlsQuickMenuToggle.js:310-327` | *No `Gio.Cancellable` (`null` at `line 313`)* | **FAIL (`[MED-09]`)** — Callback can fire after `disable()` and execute uncaught `appInfo.launch()`. |
| Slider `Gio.Settings` signals (`_colorSettings`, `_extensionSettings`) | `src/models/nlsQuickSettingsItem.js:349-363` | `src/models/nlsQuickSettingsItem.js:456-463` | **PASS** (Disconnected & cleared). |
| `St.Settings` `notify::accent-color` & `St.ThemeContext` `changed` | `src/models/nlsQuickSettingsItem.js:368-375, 389-393` | `src/models/nlsQuickSettingsItem.js:465-492` | **PASS** (Disconnected on global singletons & nulled). |
| Cairo context (`area.get_context()`) | `src/models/nlsQuickSettingsItem.js:220` | `src/models/nlsQuickSettingsItem.js:338` | **FAIL (`[HIGH-06]`)** — `cr.$dispose()` not inside `finally`, leaked on any repaint exception. |
| `Theme._accentProvider` hidden `St.Widget` on `global.stage` | `src/utils/theme.js:58, 69-79` | *None* | **FAIL (`[MED-01]`)** — Permanently attached to `global.stage` across `disable()` — guaranteed EGO rejection. |
| `Gio.FileMonitor` / Keybindings / Monkey-patched prototypes | *None used* | *N/A* | **PASS** — Zero prototype monkey-patching or global keybindings. |

#### 5.1.1 Important GIO Binding Detail on `this._binding` (`src/models/nlsQuickMenuToggle.js:94-99` & `450-453`)

Look closely at `src/models/nlsQuickMenuToggle.js:94-99` and `450-453`:
```js
// src/models/nlsQuickMenuToggle.js:94-99
      this._binding = this._settings.bind(
        ENABLE_KEY,
        this,
        'checked',
        Gio.SettingsBindFlags.DEFAULT
      );
// ...
// src/models/nlsQuickMenuToggle.js:450-453
      if (this._binding) {
        this._binding.unbind();
        this._binding = null;
      }
```
In GIO (`g_settings_bind`), `Gio.Settings.prototype.bind(key, object, property, flags)` has C return type **`void`** (`undefined` in GJS — unlike `GObject.Object.prototype.bind_property()`, which returns a `GBinding` with `.unbind()`)! Thus `this._binding` is **always `undefined`**, `if (this._binding)` at line 450 is dead code that never executes, and unbinding actually requires `Gio.Settings.unbind(this, 'checked')`! While GIO automatically cleans up `g_settings_bind` when `this` (`GObject`) is finalized, until GJS garbage-collects the JS wrapper, `this._settings` can still push updates to `this.checked` unless `Gio.Settings.unbind(this, 'checked')` is explicitly called in `destroy()`.

### 5.2 Process Isolation (`extension.js` vs `prefs.js`)

- **Shell Process (`extension.js`, `src/models/*`, `src/utils/*`):** Imports only `gi://Clutter`, `gi://Gio`, `gi://GLib`, `gi://GObject`, `gi://St`, `cairo`, and `resource:///org/gnome/shell/*`. Zero `gi://Gtk`, `gi://Gdk`, or `gi://Adw` imports.
- **Preferences Process (`prefs.js`, `src/settings/data.js`):** Imports only `gi://Adw`, `gi://Gtk`, `gi://Gio`, and `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`. Zero `gi://St`, `gi://Clutter`, `gi://Meta`, `gi://Shell`, or `resource:///org/gnome/shell/ui/*` imports.
- **Verdict:** **PASS** — Strict GTK4/Clutter process isolation is respected.

### 5.3 Main Thread Health

All synchronous blocking operations on the Mutter/GNOME Shell compositor main thread:
1. `new ManagerProxy(...)` (`src/utils/geoClueLocation.js:63-67`) — Synchronous system D-Bus proxy initialization (`[HIGH-02]`).
2. `Gio.DBus.system.call_sync(...)` (`src/utils/geoClueLocation.js:73-87`) — Synchronous system D-Bus method call with `-1` (25s) timeout (`[HIGH-02]`).
3. `new ClientProxy(...)` (`src/utils/geoClueLocation.js:90-94`) — Synchronous system D-Bus proxy initialization (`[HIGH-02]`).
4. `new LocationProxy(...)` (`src/utils/geoClueLocation.js:106-110`) — Synchronous system D-Bus proxy initialization (`[HIGH-02]`).
5. `Gio.SettingsSchemaSource.new_from_directory(...)` (`src/models/nlsQuickSettingsItem.js:85-89`) — Synchronous disk open/mmap of `gschemas.compiled` on every `enable()` (`[HIGH-05]`).

### 5.4 ESM, Stylesheet & Modern GJS Idioms

- **Base Classes & ESM:** Properly uses `export default class ... extends Extension` (`extension.js:49`) and `export default class Prefs extends ExtensionPreferences` (`prefs.js:44`) with standard `gi://` and `resource:///` ES module specifiers.
- **Redundant `'use strict';` Directive:** Present at line 24 of all 11 `.js` files; harmless in ES modules (which are implicitly strict), though `AGENTS.md:43` misdocuments it as `'strict';`.
- **Stylesheet Custom St Extensions (`stylesheet.css:3, 19-29`):** Uses `-st-accent-color`, `-st-accent-fg-color`, and `st-darken(-st-accent-color, ...)`, which are native GNOME Shell `St` CSS extensions introduced in GNOME 47+ and valid for GNOME 49/50 (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]` for GNOME 51).
- **Deprecated GIO Construct Property:** `new Gio.Settings({ schema: LOCATION_SCHEMA })` at `src/utils/colorSettings.js:161` uses deprecated `schema` instead of `schema_id` (`[LOW-02]`).

---

## 6. DRY Methodology, Maintainability & Architecture

### 6.1 Exhaustive Inventory of Duplicated Code Blocks

1. **Repeated Schedule Status Guard & Label Assignment (6 occurrences in `src/models/nlsQuickMenuToggle.js`):**
   - `src/models/nlsQuickMenuToggle.js:120-125` (inside `tryInitLocation` callback)
   - `src/models/nlsQuickMenuToggle.js:220-226` (inside `this._settings` `changed::*` listener)
   - `src/models/nlsQuickMenuToggle.js:241-251` (inside `this._extensionSettings` `changed::*` listener)
   - `src/models/nlsQuickMenuToggle.js:261-266` (inside 30-second `GLib.timeout_add_seconds` callback)
   - `src/models/nlsQuickMenuToggle.js:338-343` (inside `updateStatus()`)
   - `src/models/nlsQuickMenuToggle.js:424-429` (inside `_cancelPause()`)
   *Refactor:* Call `this.updateStatus()` from all five internal call sites instead of repeating the 6-line block.

2. **Repeated Status Template GSettings Key Lists (4 occurrences across 4 files):**
   - `extension.js:80-85`
   - `src/models/nlsQuickMenuToggle.js:233-238`
   - `src/settings/data.js:50-55`
   - `prefs.js:154-157`
   *Refactor:* Export `TEMPLATE_SETTING_KEYS` and `ALL_EXTENSION_SETTING_KEYS` from a shared constants module (`src/settings/keys.js`) safe for both Shell and Prefs processes (zero `St`/`Gtk` imports).

3. **Repeated System Color Schema & Key Constants (3 occurrences across 3 files):**
   - `src/models/nlsQuickMenuToggle.js:39-40` (`COLOR_SCHEMA`, `ENABLE_KEY`)
   - `src/models/nlsQuickSettingsItem.js:36-37` (`COLOR_SCHEMA`, `TEMPERATURE_KEY`)
   - `src/utils/colorSettings.js:32-35` (`ENABLE_KEY`, `AUTOMATIC_KEY`, `START_KEY`, `END_KEY`)

4. **Repeated Defensive Clutter Parent-Detachment Boilerplate (6 occurrences across 3 files — 5 of which run on brand-new unparented actors):**
   - `src/models/nlsSystemIndicator.js:100-103` (`this.quickToggle.get_parent()`)
   - `src/models/nlsQuickMenuToggle.js:188-191` (`btn.get_parent()` on newly created `new St.Button`)
   - `src/models/nlsQuickMenuToggle.js:277-283` (`addSafely` called 5 times at `lines 285-289` on newly created widgets)
   - `src/models/nlsQuickMenuToggle.js:292-296` (`this._sliderSection.actor.get_parent()`)
   - `src/models/nlsQuickMenuToggle.js:300-302` (`separator.actor.get_parent()`)
   - `src/models/nlsQuickSettingsItem.js:342-345` (`this._drawingArea.get_parent()`)
   *Note:* These defensive checks were added as symptoms of the root-cause reparenting order bug in `NlsSystemIndicator` (`[MED-04]`). Once `addExternalIndicator` runs prior to `set_child_at_index`, newly instantiated child widgets never have unexpected parents.

5. **Repeated `stage` & `St.ThemeContext` Lookup Boilerplate (3 occurrences across 2 files):**
   - `src/models/nlsQuickSettingsItem.js:380-396` (connecting `themeContext.connect('changed', ...)`)
   - `src/models/nlsQuickSettingsItem.js:474-492` (disconnecting `themeContext` in `destroy()`)
   - `src/utils/theme.js:112-126` (resolving `themeContext` in `getThemeAccentColorFallbacks`)
   *Refactor:* Extract `Theme.getThemeContext(actor)` or use `themeContext.connectObject('changed', () => ..., this)` and `themeContext.disconnectObject(this)`.

6. **Repeated `gettext` Fallback Binding (2 occurrences):**
   - `src/models/nlsQuickMenuToggle.js:57-60`
   - `src/models/nlsQuickSettingsItem.js:61-64`

7. **Repeated 4-Arc Cairo Rounded Rectangle Path Construction (2 occurrences in `src/models/nlsQuickSettingsItem.js`):**
   - `src/models/nlsQuickSettingsItem.js:244-274` (gradient bar path)
   - `src/models/nlsQuickSettingsItem.js:306-335` (keyboard focus ring path)

8. **Repeated Conditional Console Wrapper Bodies (5 occurrences in `src/utils/logger.js`):**
   - `src/utils/logger.js:47-50` (`log`), `55-58` (`debug`), `63-66` (`info`), `71-74` (`warn`), `80-87` (`error`).

9. **Duplicated Build & CI Workflows:**
   - `tools/Makefile:65-116` vs `tools/build-deprecated:15-83` (stale duplicate missing `stylesheet.css`).
   - `.github/workflows/ci.yaml:13-35` vs `.github/workflows/release.yaml:15-37` (identical 24-line setup/build steps).

### 6.2 Scattered Magic Constants

- `src/models/nlsSystemIndicator.js:116, 129`: `50` (max idle retries).
- `src/models/nlsQuickMenuToggle.js:118, 163-166, 259`: `3` retries, `5`s initial backoff, `[300, 900, 1800, 3600]` pause seconds, `30`s status poll interval.
- `src/models/nlsQuickSettingsItem.js:104, 123, 171, 223, 230-236, 243, 280, 307, 444`: `28`px height, `12`px horizontal padding, `0.05` keyboard step, `8`px bar height, RGB gradient stops (`0.96, 0.87, 0.68` / `0.92, 0.44, 0.01`), `4`px bar radius, `10`px thumb radius, `6`px focus box radius, `0.0001` sync epsilon.
- `src/utils/colorSettings.js:153-154, 191-192, 210`: `18.0` default sunset, `6.0` default sunrise, `0.001` manual-override epsilon.
- `prefs.js:72-73`: `750`×`620` default window size.

### 6.3 Proposed Idiomatic GJS Abstractions

1. **Shared Schema & Key Constants (`src/settings/keys.js`):** Pure data module imported by both `extension.js`/`src/*` and `prefs.js`, eliminating `src/settings/data.js` getter/setter wrappers in favor of native `Gio.Settings.bind()` in `prefs.js` (`Adw.SwitchRow` + `Adw.EntryRow`).
2. **Cairo Rounded-Rect Helper in `nlsQuickSettingsItem.js`:**
```js
/**
 * Append a rounded-rectangle sub-path to a Cairo context.
 * @param {any} cr - Cairo context
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
function traceRoundedRect(cr, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  cr.newPath();
  cr.arc(x + w - radius, y + radius, radius, -Math.PI / 2, 0);
  cr.arc(x + w - radius, y + h - radius, radius, 0, Math.PI / 2);
  cr.arc(x + radius, y + h - radius, radius, Math.PI / 2, Math.PI);
  cr.arc(x + radius, y + radius, radius, Math.PI, (3 * Math.PI) / 2);
  cr.closePath();
}
```
(Note `Math.min(r, w / 2, h / 2)` also prevents inverted Cairo arcs when `w < 2 * r` during layout animations!)

---

## 7. Documentation & Maintainability Audit

### 7.1 `metadata.json` & GSettings Schema Gaps

1. **Missing `"gettext-domain"` in `metadata.json:1-9`:** `src/models/nlsQuickMenuToggle.js:58` and `src/models/nlsQuickSettingsItem.js:62` call `extension.gettext(...)`, and `extension.js:44` types `[gettext-domain]`, but `metadata.json` never defines `"gettext-domain"` and `<schemalist>` in `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:2` lacks `gettext-domain="gnome-night-light-slider"`.
2. **Contradictory `invert-slider` Description (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:15-17`):** States *"Invert slider behavior so sliding right increases redshift"*, which is the exact inverse of runtime behavior (`[MED-06]`).
3. **Undocumented Placeholder Contract in Schema (`schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:19-49`):** `<description>` tags on `status-automatic-active`, `status-automatic-inactive`, `status-custom-active`, and `status-custom-inactive` do not mention that `{time}` is the supported placeholder token or that blank strings fall back to defaults.
4. **Version Field Mismatch (`metadata.json:7-8` vs `package.json:3` vs `README.md:66-87`):** `metadata.json:8` uses integer `"version": 2`, `package.json:3` uses `"1.0.0"`, and `README.md:82-85` instructs tagging `v1.0.1` after incrementing `metadata.json`'s integer `version`.

### 7.2 Code Documentation (JSDoc & Inline Comments) Gaps & Contradictions

1. **Undocumented Public Async D-Bus Function (`src/utils/geoClueLocation.js:60`):** `export async function getGeoclueLocation()` has **zero JSDoc** (`@param`, `@returns {Promise<{lat: number, lon: number} | null>}`, D-Bus side effects, or error behavior) and relies on three `// @ts-ignore` suppressions (`lines 62, 89, 105`).
2. **Type-Contradicting JSDoc Annotations:**
   - `src/models/nlsQuickSettingsItem.js:79-80` vs `499`: Typed `/** @type {Gio.Settings} */ this._colorSettings` (non-nullable), then assigned `this._colorSettings = undefined;` in `destroy()`.
   - `src/models/nlsQuickMenuToggle.js:69-74, 160`: Uses `/** @type {any} */` for `_binding` (which is actually `void`/`undefined`!), `_settingsConnections`, `_extensionSettingsConnections`, and `_pauseButtons`.
   - `extension.js:32-35` & `src/utils/temperature.js:26-28`: Unused `/** @typedef {import('gi://Shell')} Shell */` (and unused `St`/`Gio` typedefs in `temperature.js`).
3. **Stale `FIXME` Comment (`src/models/nlsSystemIndicator.js:53-54`):** Documents the `clutter_actor_insert_child_below` assertion warning without explaining or fixing the `_init()` vs `addExternalIndicator()` ordering cause (`[MED-04]`).

### 7.3 Project Documentation (`README.md`, `ARCHITECTURE.md`, `AGENTS.md`) Inaccuracies

1. **`AGENTS.md:43` Invalid JS Directive Rule:** States *"Every file must start with `'strict';`."* — `'strict';` is a no-op string literal expression in JavaScript (actual files use `'use strict';` at line 24).
2. **`AGENTS.md:16-35` Incomplete Module Tree:** Lists only `logger.js` under `src/utils/`, omitting five of the six utility modules (`colorSettings.js`, `geoClueLocation.js`, `sunCalculator.js`, `temperature.js`, `theme.js`).
3. **`ARCHITECTURE.md:17` False Component Responsibility:** Claims `NlsQuickSettingsItem` handles *"temporary pause pill buttons (`5m`, `15m`, `30m`, `1h`)"*; those controls actually reside in `NlsQuickMenuToggle` (`src/models/nlsQuickMenuToggle.js:148-202, 352-430`).
4. **`ARCHITECTURE.md:31-38` Inaccurate Theme Tier Count:** Describes a "5-tier fallback strategy" that omits Tier 2 (`contextWidget.get_theme_node()` box-shadow / outline inspection at `src/utils/theme.js:150-184`).
5. **`README.md` Missing Security / D-Bus / Dependency Disclosures:**
   - Does not document that the extension connects to system D-Bus service `org.freedesktop.GeoClue2` or reads `org.gnome.system.location`, `org.gnome.settings-daemon.plugins.color`, and `org.gnome.desktop.interface`.
   - `README.md:35` Fedora install command (`sudo dnf make gcc glib2 zip jq npm`) is syntactically invalid (`install` missing; `glib2` lacks `glib-compile-schemas` on Fedora unless `glib2-devel` is installed, though `glib2` provides `glib-compile-schemas` in `/usr/bin` on recent Fedora — `sudo dnf install make ...` is definitely required).

### 7.4 Ready-to-Paste Documentation & JSDoc Patches

#### Ready-to-Paste JSDoc for `src/utils/geoClueLocation.js`
```js
/**
 * @typedef {object} GeoCoordinates
 * @property {number} lat - Geodetic latitude in decimal degrees [-90, 90].
 * @property {number} lon - Geodetic longitude in decimal degrees [-180, 180].
 */

/**
 * Asynchronously query a one-shot latitude/longitude fix from `org.freedesktop.GeoClue2`
 * over the system D-Bus without blocking the GNOME Shell compositor main loop, ensuring
 * the transient GeoClue2 Client is stopped and deleted upon completion or cancellation.
 *
 * Callers MUST verify both `night-light-schedule-automatic` and
 * `org.gnome.system.location` (`enabled`) before invoking this function.
 *
 * @param {Gio.Cancellable | null} [cancellable=null] - Cancellable aborted on extension `disable()`.
 * @returns {Promise<GeoCoordinates | null>} Resolved finite coordinates, or `null` if unavailable/cancelled.
 */
```

#### Ready-to-Paste Architecture & Privacy Disclosure Section for `README.md`
```markdown
## Permissions, System Integration & Privacy

- **System D-Bus (`org.freedesktop.GeoClue2`):** When Night Light is set to **Automatic** schedule and GNOME **Location Services** (`org.gnome.system.location`) are enabled, this extension queries GeoClue2 solely in memory to calculate local sunrise and sunset times for the Quick Settings status subtitle. Coordinates are never written to disk, logs, or network endpoints, and the GeoClue client is stopped immediately after reading coordinates and when the extension is disabled.
- **GSettings Schemas Accessed:**
  - `org.gnome.settings-daemon.plugins.color` (Night Light enable state, Kelvin temperature, and schedule)
  - `org.gnome.system.location` (Location Services master switch check)
  - `org.gnome.desktop.interface` (Fallback accent color name)
  - `org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider` (Extension preferences)
```

---

## 8. Prioritized Remediation Roadmap

### Phase 1: Immediate Blockers (Fix Before Release / EGO Submission)

1. **`[HIGH-02]` & `[HIGH-01]` — Eliminate All Synchronous D-Bus Calls & Fix GeoClue Lifecycle (`src/utils/geoClueLocation.js:31-120`, `src/models/nlsQuickMenuToggle.js:118-135`, `src/utils/colorSettings.js:39`):**
   - Replace `new ManagerProxy`/`new ClientProxy`/`new LocationProxy` sync constructors and `Gio.DBus.system.call_sync` with fully async `Gio.Cancellable`-backed calls.
   - Gate GeoClue access on `night-light-enabled && night-light-schedule-automatic && locationEnabled`.
   - Add `Stop` and `DeleteClient` to the D-Bus interface XML and invoke them in `finally`.
   - Track and remove the startup retry `GLib.timeout_add_seconds` source ID and clear `_cachedGeoclueLocation` on `disable()`.
2. **`[HIGH-03]` — Fix Exponential `GLib.idle_add` Fan-Out & Post-`disable()` Actor Mutation (`src/models/nlsSystemIndicator.js:115-147`):**
   - Split `_attemptReplaceOnce()` from `_tryReplaceStockToggle()` so `this._initId` is never reset before checking completion and only one idle source can exist.
3. **`[HIGH-04]` — Strip GPS Coordinates from Logs & Reset Logger on `disable()` (`src/utils/colorSettings.js:91-93, 172-174`, `extension.js:110-125`):**
   - Redact `lat`/`lon` from all `logger` calls and call `logger.setEnabled(false)` in `extension.js:disable()`.
4. **`[HIGH-05]` — Replace Manual `SettingsSchemaSource.new_from_directory` with `extension.getSettings()` (`src/models/nlsQuickSettingsItem.js:82-100`):**
   - Prevent uncaught `GLib.FileError` crashes on system-wide installs and remove main-thread disk I/O.
5. **`[HIGH-06]` — Wrap Cairo `repaint` in `try / finally { cr.$dispose(); }` & Guard Map Lookups with `Object.hasOwn` (`src/models/nlsQuickSettingsItem.js:220-338`, `src/utils/theme.js:227, 245`).**
6. **`[MED-01]` — Destroy `Theme._accentProvider` in `disable()` (`src/utils/theme.js:58-80`, `extension.js:110-125`):**
   - Remove the hidden `St.Widget` from `global.stage` on `disable()` to pass EGO review.
7. **`[MED-12]` — Exclude `assets/` and `README.md` from Distributable `.zip` (`tools/Makefile:30`, delete `tools/build-deprecated`).**

### Phase 2: Hardening & Stability (Next Milestone)

8. **`[MED-02]`, `[MED-03]`, `[MED-13]` — Fix Pause Timer, 30-Second Status Timer State Machine & `Gio.Settings.unbind` (`src/models/nlsQuickMenuToggle.js:94-99, 257-270, 352-388, 435-453`):**
   - Keep the 30-second timer alive (`GLib.SOURCE_CONTINUE`) during active pauses, preserve `_originalStateBeforePause` across pause duration switches, restore `night-light-enabled` if `destroy()` occurs mid-pause, and replace dead `this._binding.unbind()` with `Gio.Settings.unbind(this, 'checked')`.
9. **`[MED-04]` — Fix Clutter Parenting Order & Stock Indicator Visibility Sync (`extension.js:102-104`, `src/models/nlsSystemIndicator.js:52-113, 149-156`):**
   - Call `addExternalIndicator` before `set_child_at_index`, guard stock `notify::visible`, and restore prior visibility cleanly on `destroy()`.
10. **`[MED-05]`, `[MED-06]`, `[MED-07]`, `[MED-08]` — Harden Slider Input, Clamping, Inversion, Pointer Grab & Write Coalescing (`src/utils/temperature.js:48-63`, `src/models/nlsQuickSettingsItem.js:116-200, 406-449`, `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml:12-18`).**
11. **`[MED-09]` — Replace Custom URI/Commandline Settings Launch with `this.menu.addSettingsAction(_('Display Settings'), 'gnome-display-panel.desktop')` (`src/models/nlsQuickMenuToggle.js:305-331`).**
12. **`[MED-10]` & `[MED-11]` — Harden Schedule Status & `sunCalculator` Edge Cases (`src/utils/colorSettings.js:128-242`, `src/utils/sunCalculator.js:47-96`, `src/models/nlsQuickMenuToggle.js:137-144`):**
    - Honor `night-light-enabled === false`, validate finite schedule hours and GeoClue numbers, use UTC day-of-year and Euclidean `mod24`, sanitize/truncate custom templates, and enable Pango single-line ellipsization.
13. **Add Standalone GJS Fuzz / Unit Suite to CI (`tests/fuzz-pure-modules.js`, `package.json`, `.github/workflows/ci.yaml`).**

### Phase 3: Refactoring, DRY & Documentation (Ongoing Hygiene)

14. **`[LOW-01]` & `[LOW-02]` — Unify `Gio.Settings` Instance, Deduplicate Template Listeners, Switch to `connectObject`/`Gio.Settings.unbind`, and Remove Deprecated `schema:` Property.**
15. **`[LOW-03]` — Modernize `prefs.js` with `Adw.SwitchRow` + `Gio.Settings.bind`, Public-API Reset Row, Accessible Labels, and Full `gettext` Localization (`prefs.js`, `metadata.json`).**
16. **`[LOW-04]` & Section 7 — Pin CI GitHub Actions by SHA, Make CI Lint Non-Mutating, Move `npm-check-updates` to `devDependencies`, and Reconcile `AGENTS.md`, `ARCHITECTURE.md`, and `README.md`.**
