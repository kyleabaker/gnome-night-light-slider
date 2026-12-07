# ARCHITECTURE.md - System Design & Architecture

This document outlines the internal architecture, data flow, and subsystem design of the **GNOME Night Light Slider** extension.

---

## 1. High-Level Architecture

The extension integrates directly into GNOME Shell's **Quick Settings** status area, introducing an interactive temperature slider, dynamic scheduling status labels, and temporary pause controls.

### Core Architectural Layers

1. **Lifecycle Management (`extension.js`):** Extends GNOME Shell's base `Extension` class. Instantiates a single shared extension `Gio.Settings` object, syncs real-time logging state, registers and destroys the external Quick Settings indicator, and clears module-level caches/providers (`ColorSettings.clearLocationCache()`, `Theme.destroy()`, `logger.setEnabled(false)`) on `disable()`.
2. **UI Container Hierarchy (`src/models/`):**
   - `NlsSystemIndicator`: Bridges the extension with `Main.panel.statusArea.quickSettings`, mounts the custom toggle via `addExternalIndicator()`, and safely suppresses/restores the stock Night Light toggle with visibility sync guards.
   - `NlsQuickMenuToggle`: Manages the primary quick toggle menu slot, `night-light-enabled` state binding, dynamic schedule status subtitle (refreshed on settings changes and a 30-second timer), temporary pause pill buttons (`5m`, `15m`, `30m`, `1h`) with countdown display, and the Display Settings action (`gnome-display-panel.desktop`).
   - `NlsQuickSettingsItem`: Handles the Cairo-rendered temperature slider track, cool-to-warm gradient mapping (reversible via `invert-slider`), dynamic theme accent keyboard focus ring, pointer grab handling, and coalesced GSettings temperature writes.
3. **Settings & Localization Layer (`src/settings/keys.js`, `src/utils/i18n.js` & `prefs.js`):** Exports pure schema/key constants shared safely across the Shell and Preferences processes (zero toolkit imports), paired with native two-way `Gio.Settings.bind()` bindings in the Libadwaita preferences window and `gettext` localization.
4. **Theme, Solar & Utility Services (`src/utils/`):** Provides dynamic Cairo color computations, theme accent extraction, clamped Kelvin temperature math, pure solar ephemeris calculations, fully async cancellable GeoClue2 lookups, and conditional logging.

---

## 2. Subsystem Details

### A. Temperature Normalization (`temperature.js`)

- Maps color temperature values between `4,700K` (cool / 0% redshift) and `1,700K` (warm / 100% full redshift), clamping out-of-range or non-finite inputs safely.
- Supports bidirectional normalization (`0.0` to `1.0`, left-to-right track position) and denormalization with configurable slider inversion (`invert-slider` GSettings key):
  - **Default (`invert-slider = false`, matches GNOME Settings):** left (`0.0`) = `4,700K` (no redshift), right (`1.0`) = `1,700K` (full redshift).
  - **Inverted (`invert-slider = true`):** left (`0.0`) = `1,700K` (full redshift), right (`1.0`) = `4,700K` (no redshift).
- `NlsQuickSettingsItem` derives its Cairo gradient color stops directly from `Temperature.denormalize(0, inverted)` so the track gradient and slider thumb math share a single source of truth.

### B. Dynamic Theme Accent Extraction (`theme.js`)

- Uses a primary CSS provider plus a 5-tier fallback strategy (6 tiers total) to extract active system accent colors for the slider keyboard focus ring:
  1. Lazily mounted hidden widget (`.night-light-accent-provider`) attached to `global.stage` for CSS `-st-accent-color` computation (explicitly destroyed in `Theme.destroy()` on `disable()`).
  2. Native `St.ThemeContext` accent color evaluation (`Theme.getThemeContext()`).
  3. Active widget theme node (`contextWidget.get_theme_node()`) box-shadow and outline color inspection.
  4. Active Quick Settings toggle background color inspection.
  5. `St.Settings` `accent_color` enum mapping (`Object.hasOwn`-guarded).
  6. `org.gnome.desktop.interface` `accent-color` string lookup (`Object.hasOwn`-guarded), falling back to standard GNOME Blue (`#3584e4`).

### C. Schedule Status & Solar Ephemeris (`colorSettings.js`, `geoClueLocation.js`, `sunCalculator.js`)

- Queries `org.freedesktop.GeoClue2` asynchronously over System D-Bus **only** when Night Light is enabled, Automatic schedule is active, and GNOME Location Services (`org.gnome.system.location`) are enabled.
- Uses `Gio.Cancellable` and explicit D-Bus timeouts so the Mutter compositor main thread is never blocked, stops and deletes the transient GeoClue2 client in a `finally` block, and never writes coordinates to logs or disk.
- Computes sunrise/sunset transitions in pure JavaScript (`sunCalculator.js`) with UTC day-of-year arithmetic and polar-day/polar-night safeguards, sanitizing and truncating custom status templates (`{time}`) before rendering in a single-line ellipsized `St.Label`.

### D. Preferences & Schema Pipeline (`prefs.js` & `gschema.xml`)

- Built on **Adw.PreferencesWindow** (`libadwaita`) using `Adw.SwitchRow`, `Adw.EntryRow`, and `Adw.ActionRow` bound directly via `Gio.Settings.bind()`.
- Exposes General preferences (`invert-slider`), Status Template strings (`status-automatic-active`, `status-automatic-inactive`, `status-custom-active`, `status-custom-inactive`) supporting `{time}` placeholders, and a Diagnostics group with debug logging (`enable-logging`) and a reset action that calls `settings.reset()` across all keys.
- Schema files are compiled via `glib-compile-schemas schemas/` and packaged without non-runtime repository assets.
