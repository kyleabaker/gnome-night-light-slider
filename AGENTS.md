# AGENTS.md - Developer & AI Agent Guidelines

This document provides architectural context, coding standards, and operational guidelines for AI agents and human developers working on the **GNOME Night Light Slider** extension. See [ARCHITECTURE.md](./ARCHITECTURE.md) for system diagrams, interfaces, subsystem details, and the full resource lifecycle inventory.

## Project Overview

- **Extension Name:** GNOME Night Light Slider (`gnome-night-light-slider@kyleabaker.github.com`)
- **Author:** Kyle Baker
- **Target Environment:** GNOME Shell
- **License:** GNU General Public License v3 (GPLv3)

---

## Repository Structure & Modules

```
gnome-night-light-slider/
├── ARCHITECTURE.md            # System design, diagrams, interfaces & resource lifecycle
├── extension.js               # Main extension lifecycle entry point (Extension base class)
├── prefs.js                   # Extension preferences window (Adw.PreferencesWindow implementation)
├── metadata.json              # Extension metadata, gettext-domain, and supported shell versions
├── schemas/
│   └── org.gnome.shell.extensions.com.github.kyleabaker.gnome-night-light-slider.gschema.xml
├── stylesheet.css             # Quick Settings UI styles and theme accent provider class
├── tests/
│   └── fuzz-pure-modules.js   # Standalone GJS fuzzing & property-testing suite for pure utilities
├── tools/
│   ├── Makefile               # Build, CI verification, and local deployment automation
│   ├── build                  # Local build and install wrapper script
│   ├── logs                   # Journal log tailing helper
│   ├── setup-dev-symlink      # Local development symlink helper
│   └── update                 # Manual dependency update script
└── src/
    ├── models/
    │   ├── nlsSystemIndicator.js   # Quick Settings indicator wrapper & stock toggle replacement
    │   ├── nlsQuickMenuToggle.js   # Main quick menu toggle, schedule status, pause controls & settings action
    │   └── nlsQuickSettingsItem.js # Cairo-rendered temperature slider track, input & focus ring
    ├── settings/
    │   └── keys.js                 # Shared extension & system GSettings schema/key constants
    └── utils/
        ├── colorSettings.js        # Schedule status calculation, template formatting & GeoClue cache
        ├── geoClueLocation.js      # Fully async, cancellable one-shot GeoClue2 System D-Bus lookup
        ├── i18n.js                 # Shared gettext translator helper
        ├── logger.js               # Conditional logging utility synced with debug preferences
        ├── sunCalculator.js        # Pure solar ephemeris sunrise/sunset calculation
        ├── temperature.js          # Clamped Kelvin temperature normalization & inversion math
        └── theme.js                # Dynamic theme accent color extraction & stage provider lifecycle
```

---

## Coding Standards & Architectural Rules

### 1. JavaScript, GJS & Type Safety Conventions

- **Strict Mode:** Every JS file starts with `'use strict';` (ES modules are also implicitly strict).
- **ES Modules:** Use standard ES import/export syntax with URI schemes for GObject Introspection (`gi://Gio`, `gi://St`, etc.) and system resources (`resource:///org/gnome/shell/...`).
- **Process Isolation:** Never import GTK/Adw modules in Shell files (`extension.js`, `src/models/*`, `src/utils/*`) and never import Shell/St/Clutter modules in `prefs.js`. Keep `src/settings/keys.js` and `src/utils/i18n.js` free of toolkit imports so both processes can share them.
- **Type Safety & JSDoc:** Maintain accurate JSDoc type annotations across all classes, static methods, and function signatures to pass `npm run typecheck` (`tsc -p jsconfig.json --noEmit`). Avoid `// @ts-ignore`, loose `/** @type {any} */` where a concrete or nullable type applies, and unused `@typedef` imports. Keep declared nullability consistent with runtime teardown (e.g., `@type {T | null}` cleared with `null`, never `undefined`).
- **Linting & Formatting:** Comply with project ESLint and Prettier rules (`npm run lint`, `npm run format:check`). Use strict equality (`===` / `!==`), avoid nested ternary operators, and handle all promise rejections explicitly.
- **Minimal Runtime Surface:** Do not use `eval`, `new Function`, dynamic `import()`, `GLib.spawn_*`, `Gio.Subprocess`, or prototype monkey-patching on GNOME Shell internals.

### 2. DRY Methodology & Single Source of Truth

- **Centralize Schema & Key Constants:** Define all extension and system GSettings schema IDs, key names, and grouped key lists (`TEMPLATE_SETTING_KEYS`, `ALL_EXTENSION_SETTING_KEYS`) exclusively in `src/settings/keys.js` using `Object.freeze()`. Never duplicate schema IDs, key lists, or key string literals across modules.
- **Share `Gio.Settings` Instances:** Create the extension `Gio.Settings` instance once via `this.getSettings()` in `extension.js` (and color `Gio.Settings` once in `NlsQuickMenuToggle`) and inject them into child components. Never duplicate `changed::*` listeners for the same keys across multiple layers. For optional system schemas, resolve via `Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true)` and pass `settings_schema` (never use the deprecated `schema:` construct property).
- **Hoist Magic Constants:** Replace scattered numeric, timing, geometry, epsilon, and color literals with descriptive top-level constants (freezing array/object palettes with `Object.freeze()`).
- **Reuse Canonical Methods & Helpers:** Consolidate repeated logic into one place—for example, call `this.updateStatus()` from every status-refresh site in `NlsQuickMenuToggle`, use `Theme.getThemeContext(actor)` for stage theme-context lookup, `getTranslator(owner)` for `gettext` binding, `traceRoundedRect(cr, x, y, w, h, r)` for Cairo rounded paths, and `emit()` inside `src/utils/logger.js` for leveled logging.
- **Prefer Native Platform Primitives:** Use `Gio.Settings.bind()` directly with `Adw.SwitchRow` and `Adw.EntryRow` instead of custom getter/setter wrapper classes, `this.menu.addSettingsAction()` for launching GNOME Settings `.desktop` panels instead of manual URI/command-line code, and `settings.reset(key)` instead of hardcoded default values.
- **Fix Root Causes Over Defensive Boilerplate:** Do not scatter speculative parent-detachment checks on newly created actors. Enforce correct Clutter lifecycle ordering instead (e.g., call `addExternalIndicator()` before `startStockReplacement()` / `set_child_at_index()`).

### 3. Lifecycle, Timers & Memory Safety

- **Signal Disconnection:** Prefer GNOME Shell's `connectObject(..., this)` / `disconnectObject(this)` across GObjects, Clutter actors, and global singletons (`St.Settings`, `St.ThemeContext`). When pushing manual signal IDs into arrays, guard the emitter for non-null before calling `.connect()` so `undefined` is never stored.
- **GIO Settings Bindings:** `Gio.Settings.prototype.bind()` returns `void` (`undefined` in GJS, unlike `GObject.Object.bind_property()`). Never capture its return value; always unbind explicitly via `Gio.Settings.unbind(target, prop)` in `destroy()`.
- **GLib Timer & Idle Discipline:**
  - Always store and remove every `GLib` timeout/idle source ID with `GLib.Source.remove()` during teardown.
  - Zero a stored source ID **only** when returning `GLib.SOURCE_REMOVE` (or immediately after `GLib.Source.remove()`), never before re-entering the function that schedules it.
  - Separate one-shot attempt logic from idle/retry scheduling so at most one source exists at a time.
  - Keep periodic timers alive (`GLib.SOURCE_CONTINUE`) when temporarily skipping an update (e.g., while paused) rather than self-terminating and leaving a stale ID.
- **State Preservation Across Transitions:** Capture prior system state (such as `_originalStateBeforePause`) only on initial entry into a temporary mode—not when switching parameters while already active—and restore it if `destroy()` runs mid-mode (including screen lock).
- **Async & Cache Teardown:** Cancel in-flight async D-Bus operations via `Gio.Cancellable` and clear all module-level caches/providers (`ColorSettings.clearLocationCache()`, `Theme.destroy()`, `logger.setEnabled(false)`) in `disable()`.
- **Cairo, Grab & Actor Cleanup:** Wrap `area.get_context()` in `try / finally { cr.$dispose(); }` (skipping zero/negative surfaces), dismiss active `Clutter.Grab` instances (`this._grab?.dismiss()`) on release and teardown, explicitly destroy custom UI widgets, detach hidden stage actors, and null out every object/array reference in `destroy()`.

### 4. Asynchronous, D-Bus & Input Resilience

- **Non-Blocking Main Thread:** Never execute synchronous D-Bus calls (`call_sync` or sync `DBusProxy` constructors without an async callback) or synchronous disk schema loading (`Gio.SettingsSchemaSource.new_from_directory`) on the GNOME Shell main thread.
- **Scoped, Cancellable D-Bus Lookups:** Gate GeoClue2 queries strictly on user preferences (`night-light-enabled`, `night-light-schedule-automatic`, and `org.gnome.system.location.enabled`). Use explicit timeouts, `Gio.Cancellable`, concurrency guards, exponential backoff retries, and always stop and delete transient D-Bus clients inside `finally`.
- **Pointer Grabs & Write Coalescing:** Acquire `global.stage.grab(actor)` on primary-button drag start, verify `Clutter.ModifierType.BUTTON1_MASK` on `motion-event`, deduplicate writes against both the last written integer value and live `get_uint()`, and coalesce high-frequency drag updates (`16 ms` / ~60 Hz) while flushing immediately on release or keyboard input.
- **Graceful Degradation:** Guard theme extractions, `St.Settings` lookups, and optional `GSettings` queries so non-standard desktop environments fall back cleanly without throwing.

### 5. Input Validation, Defensive Coding & Privacy

- **Validate & Clamp External Values:** Treat all `GSettings` numeric values (unconstrained `uint32` / `double`) and D-Bus properties as potentially unbounded or malformed. Verify `typeof x === 'number' && Number.isFinite(x)`, clamp to valid domains (`[1700, 4700]`, `[0, 1]`, `[-90, 90]`, `[-180, 180]`), and use Euclidean modulo (`((x % n) + n) % n`) instead of raw `%` for cyclic values.
- **Prototype-Safe Lookups:** Guard all dynamic object/map indexing with `Object.hasOwn(map, key)` (including accent color/enum maps and template placeholder substitution).
- **Safe Text Rendering:** Always assign plain text via `St.Label.text` (never `set_markup`). Sanitize control/newline characters (`[\r\n\0]+`), bound user-provided template strings (`MAX_TEMPLATE_LENGTH`), use linear-time regexes, and configure `single_line_mode = true` with `Pango.EllipsizeMode.END` on dynamic status labels.
- **Geometry & Calendar Edge Cases:** Compute day-of-year with `Date.UTC(...)` to prevent DST ±1-hour shifts, guard trigonometric denominators at exact poles (`±90°`), handle polar-day/polar-night extremes explicitly, and clamp Cairo rounded-rect radii to `Math.max(0, Math.min(r, w / 2, h / 2))`.
- **Privacy in Logging:** Never log raw geolocation coordinates (`lat`, `lon`) or other sensitive user data. Log only boolean availability or derived non-sensitive values through `logger`.

### 6. Slider Orientation Contract

- **Direct Track Progress:** `NlsQuickSettingsItem._value` is always left-to-right progress in `[0.0, 1.0]` (`0` = left, `1` = right), and `_isInverted()` reflects `invert-slider` directly without negation.
- **Physical Kelvin Scale:** Lower Kelvin is higher redshift (`1700K` / `MIN_TEMP` = 100% full redshift / warm; `4700K` / `MAX_TEMP` = 0% no redshift / cool).
- **Default vs. Inverted (Do Not Flip):** Default (`invert-slider = false`) matches GNOME Settings: left (`0`) = `4700K` (no redshift), right (`1`) = `1700K` (full redshift). Inverted (`invert-slider = true`) reverses it: left (`0`) = `1700K` (full redshift), right (`1`) = `4700K` (no redshift). Keep gradient stops derived from `Temperature.denormalize(0, inverted)`.

### 7. Preferences UI, Accessibility & Localization

- **Public Libadwaita APIs Only:** Never walk internal widget trees (e.g., scraping private `Adw.HeaderBar` children), and never retain GTK widget references on the `ExtensionPreferences` instance after filling the window.
- **Accessibility:** Provide localized `accessible_name` on custom widgets, `tooltip_text` on icon/action buttons, `can_focus: true` on interactive controls, and `row.set_activatable_widget(...)` on `Adw.ActionRow` items containing interactive suffixes. Keep keyboard focus indicators visible for keyboard navigation only.
- **Localization & Schema Docs:** Wrap all user-facing strings in `_()` via `getTranslator()`, keep `gettext-domain` aligned between `metadata.json` and `.gschema.xml`, and document supported placeholders (e.g., `{time}`) and blank-string fallback behavior in schema `<description>` tags.

### 8. Packaging, CI & Testing Hygiene

- **Runtime-Only Bundles:** Keep `DIST_FILES` in `tools/Makefile` restricted strictly to runtime files (`schemas`, `src`, `extension.js`, `LICENSE`, `metadata.json`, `prefs.js`, `stylesheet.css`). Never bundle screenshots, `assets/`, or `README.md` in `.zip` packages.
- **Non-Mutating CI & Dependencies:** Run non-mutating checks (`make -f tools/Makefile ci`, `npm run format:check`) in CI rather than auto-formatting targets. Keep tooling packages in `devDependencies`, keep dependency auto-updaters (`tools/update`) decoupled from regular builds, and pin third-party GitHub Actions to full 40-character commit SHAs.
- **Deterministic Property & Fuzz Tests:** Whenever modifying pure utility modules (`temperature.js`, `sunCalculator.js`, `colorSettings.js`, `keys.js`, `i18n.js`), update and run `tests/fuzz-pure-modules.js` (`npm test`) to preserve reproducible invariant coverage.

---

## Build, Test & Release Commands

### Run Unit/Fuzz Tests, Typecheck & Non-Mutating CI Build

```bash
npm test
npm run typecheck
make -f tools/Makefile ci
```

### Build Package (Local Auto-Format + Lint + Zip)

```bash
make -f tools/Makefile
```

### Install Locally & Compile Schemas

```bash
make -f tools/Makefile install
```

### Restart GNOME Shell (Xorg)

Press `Alt` + `F2`, type `r`, and press `Enter`.
