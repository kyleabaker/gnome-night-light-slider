# ARCHITECTURE.md - System Design & Architecture

This document describes the internal architecture, process boundaries, data flows, external interfaces, subsystem design, and resource lifecycle of the **GNOME Night Light Slider** extension (`gnome-night-light-slider@kyleabaker.github.com`).

---

## 1. High-Level Architecture

The extension integrates into GNOME Shell's **Quick Settings** status area, replacing the stock Night Light toggle with a split-menu toggle containing an interactive Cairo-rendered temperature slider, dynamic scheduling status subtitle, temporary pause controls, and a shortcut to GNOME Display Settings.

```mermaid
flowchart LR
  subgraph PrefsProc["Preferences Process (GTK4 / Libadwaita)"]
    Prefs["prefs.js (ExtensionPreferences)"]
  end

  subgraph Shared["Shared Toolkit-Free Modules"]
    Keys["src/settings/keys.js"]
    I18n["src/utils/i18n.js"]
  end

  subgraph ShellProc["GNOME Shell Process (GJS / St / Clutter)"]
    Ext["extension.js (Extension)"]
    Ind["NlsSystemIndicator"]
    Toggle["NlsQuickMenuToggle"]
    Slider["NlsQuickSettingsItem (Cairo)"]
    ColorUtil["colorSettings.js"]
    GeoUtil["geoClueLocation.js"]
    SunUtil["sunCalculator.js"]
    TempUtil["temperature.js"]
    ThemeUtil["theme.js"]
    LogUtil["logger.js"]

    Ext --> Ind
    Ind --> Toggle
    Toggle --> Slider
    Toggle --> ColorUtil
    ColorUtil --> GeoUtil
    ColorUtil --> SunUtil
    Slider --> TempUtil
    Slider --> ThemeUtil
    Ext --> LogUtil
    ColorUtil --> LogUtil
    GeoUtil --> LogUtil
  end

  subgraph OS["OS & Desktop Services"]
    Dconf["dconf / GSettings"]
    GsdColor["gsd-color (Color Daemon)"]
    GeoClue["org.freedesktop.GeoClue2 (System D-Bus)"]
    AppSys["Shell.AppSystem (gnome-display-panel.desktop)"]
    Journal["systemd-journald"]
  end

  Prefs -.-> Keys
  Prefs -.-> I18n
  ShellProc -.-> Keys
  ShellProc -.-> I18n

  Prefs <-->|"Extension schema"| Dconf
  Dconf <-->|"Extension & system schemas"| ShellProc
  Dconf <-->|"color schema"| GsdColor
  GeoUtil <-->|"Async one-shot D-Bus"| GeoClue
  Toggle -->|"addSettingsAction"| AppSys
  LogUtil -->|"console.*"| Journal
```

### Core Architectural Layers

1. **Lifecycle Management (`extension.js`):** Extends GNOME Shell's base `Extension` class. Instantiates a single shared extension `Gio.Settings` object via `this.getSettings()`, syncs real-time logging state, registers and destroys the external Quick Settings indicator, triggers deferred stock-toggle replacement, and clears module-level caches/providers (`ColorSettings.clearLocationCache()`, `Theme.destroy()`, `logger.setEnabled(false)`) on `disable()`.
2. **UI Container Hierarchy (`src/models/`):**
   - `NlsSystemIndicator`: Bridges the extension with `Main.panel.statusArea.quickSettings`, mounts the custom toggle via `addExternalIndicator()`, reorders it into the stock Night Light toggle's grid index, and suppresses/restores the stock toggle with `notify::visible` guards.
   - `NlsQuickMenuToggle`: Manages the primary quick menu toggle slot, two-way `night-light-enabled` state binding, dynamic schedule status subtitle (refreshed on settings changes and a 30-second timer), temporary pause pill buttons (`5m`, `15m`, `30m`, `1h`) with a 1-second countdown label, GeoClue cache retry orchestration, and the Display Settings action (`gnome-display-panel.desktop`).
   - `NlsQuickSettingsItem`: Renders the Cairo temperature slider track, cool-to-warm gradient mapping (reversible via `invert-slider`), keyboard-only dynamic theme accent focus ring, Clutter pointer grab handling, keyboard navigation, and deduplicated/coalesced GSettings temperature writes.
3. **Shared Settings & Localization (`src/settings/keys.js`, `src/utils/i18n.js`, `prefs.js`):** Exports frozen schema/key constants and a `gettext` translator helper free of GUI toolkit imports so both Shell and Preferences processes can import them safely. `prefs.js` binds Libadwaita controls directly via `Gio.Settings.bind()`.
4. **Theme, Solar & Utility Services (`src/utils/`):** Provides dynamic accent color extraction, clamped Kelvin temperature math, pure solar ephemeris calculations, fully async cancellable GeoClue2 lookups, schedule status formatting, and conditional journal logging.

---

## 2. Process Context, Isolation & Session Mode

### Process Separation

GNOME Shell extensions run inside two strictly separated GJS processes that communicate exclusively through `GSettings` (`dconf`):

| Process                                       | Modules                                       | Allowed Runtime Imports                                                                                                                     |
| :-------------------------------------------- | :-------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **GNOME Shell compositor (`gnome-shell`)**    | `extension.js`, `src/models/*`, `src/utils/*` | `gi://Clutter`, `gi://Gio`, `gi://GLib`, `gi://GObject`, `gi://Pango`, `gi://St`, `cairo`, `resource:///org/gnome/shell/*` (no GTK/GDK/Adw) |
| **Preferences host (`org.gnome.Extensions`)** | `prefs.js`                                    | `gi://Adw`, `gi://Gio`, `gi://Gtk`, `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js` (no St/Clutter/Meta/Shell)              |
| **Shared (both processes)**                   | `src/settings/keys.js`, `src/utils/i18n.js`   | Pure JavaScript only (zero toolkit or `resource:///` imports)                                                                               |

Inside `gnome-shell`, extension code executes directly on the Wayland compositor / X11 window manager main thread with access to `global.stage`, Clutter input events, `Main.panel`, `Gio.DBus.system`, and `Gio.Settings`. All D-Bus I/O is therefore fully asynchronous and cancellable.

### Session Mode Scope

`metadata.json` omits `"session-modes"`, so GNOME Shell restricts the extension to the `["user"]` session mode:

- Locking the screen (`user` -> `unlock-dialog`) automatically triggers `extension.disable()`, tearing down UI actors, timers, signal connections, pending D-Bus operations, cached coordinates, stage theme providers, and debug logging state.
- Unlocking the screen (`unlock-dialog` -> `user`) automatically triggers `extension.enable()`.

### System Integration Boundaries

| Boundary                    | Source / Peer                                                                                      | Destination                                                 | Mechanism                                                                               | Modules                                                                                                                            |
| :-------------------------- | :------------------------------------------------------------------------------------------------- | :---------------------------------------------------------- | :-------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **GeoClue2 Location**       | `org.freedesktop.GeoClue2` (`geoclue` daemon)                                                      | In-memory location cache in `colorSettings.js`              | Async System D-Bus proxy wrappers & `bus.call` (`Gio.Cancellable`, `5000 ms` timeout)   | `src/utils/geoClueLocation.js`, `src/utils/colorSettings.js`                                                                       |
| **Extension Preferences**   | `prefs.js` / `dconf` (`org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider`) | Quick Settings UI (`St.Label`, `St.DrawingArea`) & `logger` | Shared `Gio.Settings` instance (`get_*`, `bind`, `reset`, `changed::*`)                 | `extension.js`, `prefs.js`, `src/models/nlsQuickMenuToggle.js`, `src/models/nlsQuickSettingsItem.js`, `src/utils/colorSettings.js` |
| **System Desktop Settings** | `dconf` (`color`, `location`, `desktop.interface`)                                                 | Slider math, schedule status, toggle state, accent fallback | `Gio.Settings` (`get_*`, `set_*`, `bind`, `changed::*`)                                 | `src/models/nlsQuickMenuToggle.js`, `src/models/nlsQuickSettingsItem.js`, `src/utils/colorSettings.js`, `src/utils/theme.js`       |
| **Settings Panel Launch**   | `NlsQuickMenuToggle` menu item                                                                     | GNOME Control Center Display panel                          | `PopupMenu.addSettingsAction(..., 'gnome-display-panel.desktop')` via `Shell.AppSystem` | `src/models/nlsQuickMenuToggle.js`                                                                                                 |
| **Diagnostic Logging**      | `logger.js`                                                                                        | `systemd-journald`                                          | Prefixed `console.{log,debug,info,warn,error}` gated by `enable-logging`                | `src/utils/logger.js`, `extension.js`, `src/utils/colorSettings.js`, `src/utils/geoClueLocation.js`                                |

---

## 3. External Interfaces & Data Contracts

### System D-Bus Interface (`org.freedesktop.GeoClue2`)

All D-Bus traffic is outbound on `Gio.DBus.system` using `Gio.DBusProxy.makeProxyWrapper` initialized asynchronously (`createProxyAsync`) and `dbusCallAsync` with `DBUS_TIMEOUT_MS = 5000`:

| Object Path                         | Interface                           | Member                  | Kind / Signature      | Purpose                                                      |
| :---------------------------------- | :---------------------------------- | :---------------------- | :-------------------- | :----------------------------------------------------------- |
| `/org/freedesktop/GeoClue2/Manager` | `org.freedesktop.GeoClue2.Manager`  | `GetClient`             | Method `() -> (o)`    | Allocate transient GeoClue2 client path                      |
| `/org/freedesktop/GeoClue2/Manager` | `org.freedesktop.GeoClue2.Manager`  | `DeleteClient`          | Method `(o) -> ()`    | Delete transient client during `finally` cleanup             |
| Dynamic `clientPath`                | `org.freedesktop.DBus.Properties`   | `Set`                   | Method `(ssv) -> ()`  | Set `DesktopId = 'org.gnome.Shell'` prior to starting client |
| Dynamic `clientPath`                | `org.freedesktop.GeoClue2.Client`   | `Start`                 | Method `() -> ()`     | Start one-shot location query                                |
| Dynamic `clientPath`                | `org.freedesktop.GeoClue2.Client`   | `Stop`                  | Method `() -> ()`     | Stop client during `finally` cleanup                         |
| Dynamic `clientPath`                | `org.freedesktop.GeoClue2.Client`   | `Location`              | Read property (`o`)   | Retrieve active location object path                         |
| Dynamic `locationPath`              | `org.freedesktop.GeoClue2.Location` | `Latitude`, `Longitude` | Read properties (`d`) | Read decimal degrees (`[-90, 90]`, `[-180, 180]`)            |

### GSettings Schemas & Keys

| Schema ID                                                                   | Key                              | Type | Access               | Consumers / Notes                                                                      |
| :-------------------------------------------------------------------------- | :------------------------------- | :--- | :------------------- | :------------------------------------------------------------------------------------- |
| `org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider` | `enable-logging`                 | `b`  | Read / Write         | `extension.js` (controls `logger.setEnabled`), `prefs.js`                              |
| _(same extension schema)_                                                   | `invert-slider`                  | `b`  | Read / Write         | `nlsQuickSettingsItem.js` (slider direction & gradient), `prefs.js`                    |
| _(same extension schema)_                                                   | `status-automatic-active`        | `s`  | Read / Write         | `nlsQuickMenuToggle.js` (`changed::*`), `colorSettings.js`, `prefs.js`                 |
| _(same extension schema)_                                                   | `status-automatic-inactive`      | `s`  | Read / Write         | `nlsQuickMenuToggle.js` (`changed::*`), `colorSettings.js`, `prefs.js`                 |
| _(same extension schema)_                                                   | `status-custom-active`           | `s`  | Read / Write         | `nlsQuickMenuToggle.js` (`changed::*`), `colorSettings.js`, `prefs.js`                 |
| _(same extension schema)_                                                   | `status-custom-inactive`         | `s`  | Read / Write         | `nlsQuickMenuToggle.js` (`changed::*`), `colorSettings.js`, `prefs.js`                 |
| `org.gnome.settings-daemon.plugins.color`                                   | `night-light-enabled`            | `b`  | Read / Write / Bound | `nlsQuickMenuToggle.js` (bound to `checked`, header toggle, pause), `colorSettings.js` |
| _(same color schema)_                                                       | `night-light-temperature`        | `u`  | Read / Write         | `nlsQuickSettingsItem.js` (slider sync & coalesced writes)                             |
| _(same color schema)_                                                       | `night-light-schedule-automatic` | `b`  | Read                 | `nlsQuickMenuToggle.js`, `colorSettings.js`                                            |
| _(same color schema)_                                                       | `night-light-schedule-from`      | `d`  | Read                 | `nlsQuickMenuToggle.js`, `colorSettings.js`                                            |
| _(same color schema)_                                                       | `night-light-schedule-to`        | `d`  | Read                 | `nlsQuickMenuToggle.js`, `colorSettings.js`                                            |
| `org.gnome.system.location`                                                 | `enabled`                        | `b`  | Read                 | `colorSettings.js` (lazily cached via `SettingsSchemaSource.lookup`)                   |
| `org.gnome.desktop.interface`                                               | `accent-color`                   | `s`  | Read                 | `theme.js` (Tier 6 fallback; lazily cached via `SettingsSchemaSource.lookup`)          |

**Instance Ownership:** `extension.js` creates one extension `Gio.Settings` instance (`this.getSettings()`) and injects it down into `NlsSystemIndicator` -> `NlsQuickMenuToggle` -> `NlsQuickSettingsItem`. `NlsQuickMenuToggle` creates one color `Gio.Settings` instance and shares it with `NlsQuickSettingsItem`. Optional system schemas (`location`, `desktop.interface`) are resolved through `Gio.SettingsSchemaSource.get_default()?.lookup(id, true)` and instantiated with `settings_schema`.

### Runtime Surface Exclusions

The runtime extension does **not** register inbound D-Bus services, perform direct filesystem reads/writes, spawn subprocesses (`Gio.Subprocess` / `GLib.spawn_*`), use HTTP/WebSocket (`Soup`), read environment variables (`GLib.getenv`), inspect window titles (`Meta.Window`), post notifications (`Main.messageTray`), access the clipboard (`St.Clipboard`), bind global shortcuts, install `Gio.FileMonitor` watchers, or monkey-patch GNOME Shell prototypes.

---

## 4. Subsystem Details

### A. Quick Settings Mounting & Stock Toggle Replacement (`nlsSystemIndicator.js`)

- **Mounting Order:** `extension.js` instantiates `new NlsSystemIndicator(this, this._settings)`, registers it via `Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator)`, and _then_ calls `this._indicator.startStockReplacement()`. Registering before reordering ensures `this.quickToggle` has `parent == null` when `addExternalIndicator()` inserts it into the Quick Settings grid.
- **One-Shot Replacement (`_attemptReplaceOnce`):** Locates `quickSettings._nightLight` and its primary item (`quickSettingsItems[0]`), saves their prior visibility (`_prevStockVisible`, `_prevActorVisible`), hides both, attaches `notify::visible` guards so internal `_nightLight._sync()` updates keep the stock actors hidden while the extension is active, and moves `this.quickToggle` to the stock toggle's exact `stockIndex` via `set_child_at_index()` (or `remove_child` + `insert_child_at_index` if parented elsewhere).
- **Deferred Startup Polling:** If the stock toggle is not yet mounted at `enable()` time, `startStockReplacement()` registers a single `GLib.idle_add` source capped at `MAX_REPLACE_RETRIES = 50` idle cycles, clearing `this._initId = 0` only when returning `GLib.SOURCE_REMOVE`.
- **Teardown:** Cancels any active idle source, disconnects `notify::visible` guards, restores saved visibility flags, invokes `_sync()` on the stock actors when available, removes `quickToggle` from `_stockParent`, destroys `quickSettingsItems`, and clears all references.

### B. Quick Menu Submenu, Pause State Machine & Settings Action (`nlsQuickMenuToggle.js`)

- **Submenu Composition:**
  1. Menu header with `night-light-symbolic` icon and localized title; the header icon (`_headerIcon`, when present) is made reactive to toggle `night-light-enabled` on click.
  2. `_sliderSection` (`PopupMenu.PopupMenuSection`) containing:
     - `_statusLabel` (`St.Label`, plain `.text`, `single_line_mode = true`, `Pango.EllipsizeMode.END`).
     - `_nightLightSlider` (`NlsQuickSettingsItem`).
     - `_pauseHeaderLabel` (`Temporarily Pause`).
     - `_pauseBox` (`St.BoxLayout` with toggle-mode pill buttons for `5m` / `300s`, `15m` / `900s`, `30m` / `1800s`, `1h` / `3600s`).
     - `_pauseCountdownLabel` (hidden when unpaused).
  3. `PopupSeparatorMenuItem`.
  4. `Display Settings` action registered via `this.menu.addSettingsAction(_('Display Settings'), 'gnome-display-panel.desktop')`, which natively respects `Main.sessionMode.allowSettings` and launches through `Shell.AppSystem`.
- **Settings Binding:** Binds `night-light-enabled` to `this.checked` using `Gio.Settings.bind(..., Gio.SettingsBindFlags.DEFAULT)`. Because GIO's `g_settings_bind` returns `void` (`undefined` in GJS, unlike `GObject.Object.bind_property()`), teardown explicitly calls `Gio.Settings.unbind(this, 'checked')`.
- **Schedule Refresh Timer:** A single `30`-second `GLib.timeout_add_seconds` source calls `this.updateStatus()` (the single canonical helper shared across all status-refresh triggers). During an active pause, `updateStatus()` becomes a no-op while the timer returns `GLib.SOURCE_CONTINUE` so periodic refreshes resume automatically once the pause ends.
- **Temporary Pause State Machine:**

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> Paused: Click pause pill (save night-light-enabled, write false, start 1s timer)
  Paused --> Paused: Click different pill (keep saved state, reset 1s timer)
  Paused --> Normal: Countdown reaches 0 or click active pill (restore saved state)
  Paused --> Normal: External enable of night-light-enabled (cancel without overriding)
  Paused --> [*]: destroy() / screen lock (stop timer, restore saved state)
  Normal --> [*]: destroy() / screen lock
```

### C. Interactive Cairo Slider (`nlsQuickSettingsItem.js`)

| Constant                    | Value                | Role                                                    |
| :-------------------------- | :------------------- | :------------------------------------------------------ |
| `SLIDER_HEIGHT`             | `28 px`              | `St.DrawingArea` height                                 |
| `SLIDER_PADDING`            | `12 px`              | Horizontal inset for track & thumb center               |
| `BAR_HEIGHT` / `BAR_RADIUS` | `8 px` / `4 px`      | Rounded gradient track bar geometry                     |
| `THUMB_RADIUS`              | `10 px`              | Circular handle thumb radius                            |
| `FOCUS_BOX_RADIUS`          | `6 px`               | Keyboard focus ring corner radius                       |
| `KEYBOARD_STEP`             | `0.05` (5%)          | Per-keypress increment (`Left`/`Down`/`Right`/`Up`)     |
| `WRITE_COALESCE_MS`         | `16 ms` (~60 Hz)     | Drag write-coalescing timer interval                    |
| `SYNC_EPSILON`              | `0.0001`             | Threshold suppressing no-op slider repaints             |
| `COOL_RGB`                  | `[0.96, 0.87, 0.68]` | Pale cream stop for `MAX_TEMP` (`4700K`, 0% redshift)   |
| `WARM_RGB`                  | `[0.92, 0.44, 0.01]` | Deep amber stop for `MIN_TEMP` (`1700K`, 100% redshift) |

- **Cairo Rendering:** `_onRepaint(area)` checks `width > 0 && height > 0`, wraps `area.get_context()` in `try / finally { cr.$dispose(); }`, and uses the shared `traceRoundedRect(cr, x, y, w, h, r)` helper (clamping `radius` to `Math.max(0, Math.min(r, w / 2, h / 2))`) for both the linear gradient track and the keyboard focus ring.
- **Pointer Input & Grab:** Primary-button press (`Clutter.BUTTON_PRIMARY`) acquires `global.stage.grab(actor)` (`Clutter.Grab`) so dragging outside the 28 px drawing area continues tracking cleanly. `motion-event` verifies `Clutter.ModifierType.BUTTON1_MASK`, and `button-release-event` (as well as `destroy()`) dismisses the grab and flushes any pending temperature write.
- **Keyboard Accessibility:** Sets `can_focus: true` and localized `accessible_name`. Supports `Left`/`Down` (`-0.05`), `Right`/`Up` (`+0.05`), `Home` (`0.0`), and `End` (`1.0`). The `_clicked` flag ensures the dynamic accent focus outline draws only for keyboard navigation, not mouse clicks.
- **Write Deduplication & Coalescing:** `_onSliderChanged()` tracks `_lastWrittenTemp` to skip duplicate rounded Kelvin values and checks the live `get_uint()` before calling `set_uint()`. Rapid pointer drags coalesce through a `16 ms` `GLib.timeout_add` timer, while keyboard adjustments and pointer releases flush immediately.

### D. Temperature Normalization (`temperature.js`)

Maps physical Kelvin color temperature between `MIN_TEMP = 1700K` (warmest / 100% full redshift) and `MAX_TEMP = 4700K` (coolest / 0% no redshift), with `TEMP_RANGE = 3000K`.

| Mode (`invert-slider`)                           | Left (`0.0`)                   | Mid (`0.5`) | Right (`1.0`)                  | Direction as Kelvin Increases        |
| :----------------------------------------------- | :----------------------------- | :---------- | :----------------------------- | :----------------------------------- |
| **Default (`false`)** _(matches GNOME Settings)_ | `4700K` (cool / 0% redshift)   | `3200K`     | `1700K` (warm / 100% redshift) | Strictly decreasing (`1.0` -> `0.0`) |
| **Inverted (`true`)**                            | `1700K` (warm / 100% redshift) | `3200K`     | `4700K` (cool / 0% redshift)   | Strictly increasing (`0.0` -> `1.0`) |

- `normalize(temp, inverted)` validates finiteness (returning `0.5` for non-finite inputs) and clamps `temp` into `[1700, 4700]`, always returning a number in `[0, 1]`.
- `denormalize(value, inverted)` validates finiteness (defaulting to `0.5`), clamps `value` into `[0, 1]`, and returns a rounded integer Kelvin value in `[1700, 4700]`.
- `NlsQuickSettingsItem._value` always stores direct left-to-right progress in `[0.0, 1.0]`, `_isInverted()` reflects `invert-slider` without negation, and the Cairo gradient stops are derived directly from `Temperature.denormalize(0, inverted) === Temperature.MAX_TEMP`.

### E. Dynamic Theme Accent Extraction (`theme.js` & `stylesheet.css`)

Resolves the active system accent color (`[r, g, b, a]` in `0.0..1.0`) for the slider keyboard focus ring through a primary CSS provider plus 5 fallback tiers (6 tiers total):

| Tier            | Source                                             | Mechanism                                                                                                                           |
| :-------------- | :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **1 (Primary)** | `.night-light-accent-provider` in `stylesheet.css` | Lazily created hidden `St.Widget` attached to `global.stage` (`background-color: -st-accent-color`), destroyed in `Theme.destroy()` |
| **2**           | `St.ThemeContext`                                  | `Theme.getThemeContext(actor)?.get_accent_color()` (GNOME Shell native accent color)                                                |
| **3**           | Active widget theme node                           | `contextWidget.get_theme_node()` box-shadow color, then outline color                                                               |
| **4**           | Live Quick Settings grid                           | Background color of any checked, non-grayscale toggle in `quickSettings._grid`                                                      |
| **5**           | `St.Settings`                                      | `stSettings.accent_color` enum mapped via `Object.hasOwn`-guarded `ACCENT_ENUM_MAP`                                                 |
| **6**           | `org.gnome.desktop.interface`                      | `accent-color` string mapped via `Object.hasOwn`-guarded `ACCENT_COLOR_MAP`, defaulting to GNOME Blue (`#3584e4`)                   |

`NlsQuickSettingsItem` listens to `St.Settings` `notify::accent-color` and `St.ThemeContext` `changed` to queue repaints immediately when themes or accent colors change. `stylesheet.css` uses GNOME 47+ native `St` CSS extensions (`-st-accent-color`, `-st-accent-fg-color`, and `st-darken()`).

### F. Schedule Status, GeoClue2 Lookup & Solar Ephemeris (`colorSettings.js`, `geoClueLocation.js`, `sunCalculator.js`)

- **Eligibility Gate:** GeoClue2 queries execute only when `ColorSettings.shouldQueryLocation()` returns `true` (`night-light-enabled && night-light-schedule-automatic && org.gnome.system.location.enabled`). Toggling those settings dynamically initiates or cancels deferred retries.
- **Retry & Concurrency Control:** `NlsQuickMenuToggle._initLocationCache()` guards against overlapping lookups via `_locationLookupInProgress` and performs up to `GEO_RETRY_MAX = 3` exponential backoff retries starting at `GEO_INITIAL_DELAY_SEC = 5` (`5s -> 10s -> 20s`). Coordinates remain strictly in memory (`_cachedGeoclueLocation`) and are never logged or written to disk.

```mermaid
sequenceDiagram
  participant Toggle as NlsQuickMenuToggle
  participant CS as ColorSettings
  participant GC as geoClueLocation.js
  participant DBus as GeoClue2 (System D-Bus)

  Toggle->>CS: shouldQueryLocation(colorSettings)
  CS-->>Toggle: true (enabled && automatic && location enabled)
  Toggle->>CS: updateLocationCache(onUpdated, cancellable)
  CS->>GC: getGeoclueLocation(cancellable)
  GC->>DBus: GetClientAsync()
  DBus-->>GC: clientPath
  GC->>DBus: Properties.Set(DesktopId = "org.gnome.Shell")
  GC->>DBus: Client.StartAsync()
  GC->>DBus: Read Client.Location -> Location.Latitude / Longitude
  DBus-->>GC: lat, lon (validated finite geodetic bounds)
  Note over GC,DBus: finally block always runs (success, error, or cancel)
  GC->>DBus: Client.StopAsync()
  GC->>DBus: Manager.DeleteClientAsync(clientPath)
  GC-->>CS: { lat, lon } or null
  CS-->>Toggle: invokes updateStatus() if cache updated
```

- **Solar Ephemeris (`sunCalculator.js`):** Computes local sunrise/sunset decimal hours with solar zenith `90.833°` (accounting for atmospheric refraction and solar radius), UTC day-of-year calculation (`Date.UTC`) immune to DST hour shifts, Euclidean `mod360` / `mod24` wraparound, coordinate clamping to `[-90, 90]` / `[-180, 180]`, exact-pole division-by-zero guards, polar-night fallback (`6.0` / `18.0`), and polar-day sentinel (`{ sunrise: 0.0, sunset: 24.0 }`, rendered by `ColorSettings` as `fallback.inactive`).
- **Schedule Evaluation & Templates (`colorSettings.js`):**
  - If `night-light-enabled` is `false`, returns `fallback.inactive` (`Night Light inactive`) immediately.
  - Automatic mode uses cached coordinates when Location Services are enabled, falling back to `DEFAULT_SUNSET_HOUR = 18.0` and `DEFAULT_SUNRISE_HOUR = 6.0`.
  - Custom mode reads `night-light-schedule-from` / `to` normalized into `[0, 24)` via `normHour`. When the circular difference between start and end is `< MANUAL_OVERRIDE_EPSILON` (`0.001` hours), selects the `manual` template.
  - Custom status templates strip `[\r\n\0]+` to spaces, trim whitespace, truncate to `MAX_TEMPLATE_LENGTH = 160` characters, fall back to translated `DEFAULT_TEMPLATES` when blank, and substitute `{time}` via linear-time `/\{(\w+)\}/g` with `Object.hasOwn`.

### G. Preferences, Localization, Packaging & Testing (`prefs.js`, `gschema.xml`, `tools/Makefile`, `tests/`)

- **Preferences Window (`prefs.js`):** Implements `ExtensionPreferences` using `Adw.PreferencesWindow` (`750 × 620` default size) with three `Adw.PreferencesGroup` sections: **General** (`invert-slider` via `Adw.SwitchRow`), **Status Templates** (`status-*-*` via `Adw.EntryRow`), and **Diagnostics** (`enable-logging` via `Adw.SwitchRow`, plus an accessible `Adw.ActionRow` reset button calling `settings.reset()` across `ALL_EXTENSION_SETTING_KEYS`). Controls are two-way bound with `Gio.Settings.bind()`, and no widget references are stored on the `Prefs` instance.
- **Localization:** Declares `gettext-domain: "gnome-night-light-slider"` in both `metadata.json` and the `.gschema.xml` `<schemalist>`, using the shared `getTranslator()` helper in `src/utils/i18n.js`.
- **Schema Compilation & Packaging (`tools/Makefile`):** Compiles schemas with `glib-compile-schemas schemas/`. Packages only runtime files (`schemas`, `src`, `extension.js`, `LICENSE`, `metadata.json`, `prefs.js`, `stylesheet.css`) into `dist/<uuid>.zip`. Provides both local developer builds (`make -f tools/Makefile`) and non-mutating CI verification (`make -f tools/Makefile ci`).
- **Headless Verification (`tests/fuzz-pure-modules.js`):** Standalone GJS ES module (`npm test`) driven by a deterministic `xorshift32` PRNG verifying invariants across `calculateSunTimes`, `Temperature.normalize` / `denormalize` (round-trip accuracy, strict monotonicity, inversion symmetry over `1700..4700K`, and out-of-range clamping), `ColorSettings.getNightLightScheduleStatus` (no `NaN`/`Infinity`/negative minutes/control characters/prototype leaks, length bounds, master enable guard), frozen key constants, and `getTranslator`.

---

## 5. Resource Lifecycle & Teardown Inventory

Every runtime resource allocated during `enable()` has a matching teardown path invoked during `disable()` or `destroy()`:

| Resource                                                                           | Allocation Site                                                        | Teardown Site                                                                                                     |
| :--------------------------------------------------------------------------------- | :--------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| Shared extension `Gio.Settings` & `changed::enable-logging`                        | `extension.js` (`enable`)                                              | `extension.js` (`disable` -> `disconnectObject(this)`, nulled)                                                    |
| Module-level `logger` `_isEnabled` flag                                            | `extension.js` (`enable` -> `logger.setEnabled`)                       | `extension.js` (`disable` -> `logger.setEnabled(false)`)                                                          |
| `NlsSystemIndicator` external indicator                                            | `extension.js` (`enable` -> `addExternalIndicator`)                    | `extension.js` (`disable` -> `_indicator.destroy()`)                                                              |
| Stock `_nightLight` & `stockActor` visibility overrides + `notify::visible` guards | `nlsSystemIndicator.js` (`_attemptReplaceOnce`)                        | `nlsSystemIndicator.js` (`destroy` -> disconnect guards, restore saved booleans, call `_sync()`)                  |
| Stock toggle replacement `GLib.idle_add` (`_initId`)                               | `nlsSystemIndicator.js` (`startStockReplacement`)                      | `nlsSystemIndicator.js` (`destroy` -> `GLib.Source.remove`, zeroed on `SOURCE_REMOVE`)                            |
| `Gio.Settings.bind` (`night-light-enabled` <-> `checked`)                          | `nlsQuickMenuToggle.js` (`_init`)                                      | `nlsQuickMenuToggle.js` (`destroy` -> `Gio.Settings.unbind(this, 'checked')`)                                     |
| `_headerIcon` & 4 pause `St.Button` signals                                        | `nlsQuickMenuToggle.js` (`_init` -> `connectObject`)                   | `nlsQuickMenuToggle.js` (`destroy` -> `disconnectObject(this)`, widgets destroyed)                                |
| Color & extension `GSettings` `changed::*` signals                                 | `nlsQuickMenuToggle.js` (`_init` -> `connectObject`)                   | `nlsQuickMenuToggle.js` (`destroy` -> `disconnectObject(this)`)                                                   |
| GeoClue `Gio.Cancellable` & backoff `GLib.timeout_add_seconds`                     | `nlsQuickMenuToggle.js` (`_init`, `_initLocationCache`)                | `nlsQuickMenuToggle.js` (`destroy` -> `cancel()`, `GLib.Source.remove`)                                           |
| Transient `org.freedesktop.GeoClue2.Client` D-Bus object                           | `geoClueLocation.js` (`getGeoclueLocation`)                            | `geoClueLocation.js` (`finally` -> `StopAsync()`, `DeleteClientAsync()`)                                          |
| Cached coordinates (`_cachedGeoclueLocation`) & `_locationSettings`                | `colorSettings.js` (`updateLocationCache`, `isLocationServiceEnabled`) | `extension.js` (`disable` -> `ColorSettings.clearLocationCache()`)                                                |
| 30-second schedule refresh `GLib.timeout_add_seconds` (`_timeoutId`)               | `nlsQuickMenuToggle.js` (`_init`)                                      | `nlsQuickMenuToggle.js` (`destroy` -> `GLib.Source.remove`)                                                       |
| 1-second pause countdown `GLib.timeout_add_seconds` (`_pauseTimeoutId`)            | `nlsQuickMenuToggle.js` (`_startPause`)                                | `nlsQuickMenuToggle.js` (`_cancelPause` / `destroy` -> `GLib.Source.remove`, restore `_originalStateBeforePause`) |
| Slider pointer `Clutter.Grab` (`_grab`)                                            | `nlsQuickSettingsItem.js` (`button-press-event`)                       | `nlsQuickSettingsItem.js` (`button-release-event` / `motion-event` guard / `destroy` -> `dismiss()`)              |
| Slider `16 ms` write-coalescing `GLib.timeout_add` (`_writeTimeoutId`)             | `nlsQuickSettingsItem.js` (`_onSliderChanged`)                         | `nlsQuickSettingsItem.js` (`_flushPendingTemperatureWrite` / `destroy` -> `GLib.Source.remove`)                   |
| Slider actor, `GSettings`, `St.Settings`, `St.ThemeContext` signals                | `nlsQuickSettingsItem.js` (`_init` -> `connectObject`)                 | `nlsQuickSettingsItem.js` (`destroy` -> `disconnectObject(this)`, nulled)                                         |
| Native Cairo context (`area.get_context()`)                                        | `nlsQuickSettingsItem.js` (`_onRepaint`)                               | `nlsQuickSettingsItem.js` (`finally { cr.$dispose(); }`)                                                          |
| `Theme._accentProvider` stage widget & `Theme._interfaceSettings`                  | `theme.js` (`getThemeAccentColor`, `getThemeAccentColorFallbacks`)     | `extension.js` (`disable` -> `Theme.destroy()`)                                                                   |
