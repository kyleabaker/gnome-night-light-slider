# AGENTS.md - Developer & AI Agent Guidelines

This document provides architectural context, coding standards, and operational guidelines for AI agents and human developers working on the **GNOME Night Light Slider** extension.

## Project Overview

- **Extension Name:** GNOME Night Light Slider (`gnome-night-light-slider@kyleabaker.github.com`)
- **Author:** Kyle Baker
- **Target Environment:** GNOME Shell
- **License:** GNU General Public License v3 (GPLv3)

---

## Repository Structure & Modules

```
gnome-night-light-slider/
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

### 1. JavaScript & GJS Conventions

- **Strict Mode:** Every file starts with `'use strict';` (ES modules are also implicitly strict).
- **ES Modules:** Use standard ES import/export syntax with URI schemes for GObject Introspection (`gi://Gio`, `gi://St`, etc.) and system resources (`resource:///org/gnome/shell/...`).
- **Process Isolation:** Never import GTK/Adw modules in Shell files (`extension.js`, `src/models/*`, `src/utils/*`) and never import Shell/St/Clutter modules in `prefs.js`. Keep `src/settings/keys.js` and `src/utils/i18n.js` free of toolkit imports so both processes can share them.
- **Type Safety:** Maintain comprehensive JSDoc type annotations across all classes, static methods, and function signatures to pass `npm run typecheck` (`tsc -p jsconfig.json --noEmit`).
- **Linting:** Ensure compliance with project ESLint and Prettier configurations (`npm run lint`, `npm run format:check`). Avoid nested ternary operators and unhandled promise rejections.

### 2. Lifecycle & Memory Safety

- **Signal Disconnection:** Prefer GNOME Shell's `connectObject(..., this)` / `disconnectObject(this)` across GObjects and Clutter actors, and unbind `Gio.Settings` bindings via `Gio.Settings.unbind(target, prop)` during `destroy()` / `disable()`.
- **Timer & Async Teardown:** Clean up all `GLib` timeouts/idles with `GLib.Source.remove()`, cancel in-flight async D-Bus operations via `Gio.Cancellable`, and clear cached state (`ColorSettings.clearLocationCache()`, `Theme.destroy()`, `logger.setEnabled(false)`) in `disable()`.
- **Cairo & DOM Cleanup:** Wrap `area.get_context()` in `try / finally { cr.$dispose(); }`, explicitly destroy custom UI widgets, and detach stage actors (including hidden theme providers) on teardown.

### 3. Asynchronous & D-Bus Resilience

- **Non-Blocking Main Thread:** Never execute synchronous D-Bus calls (`call_sync` or sync `DBusProxy` constructors) or synchronous disk schema loading on the GNOME Shell main thread.
- **Exponential Backoff & Cleanup:** D-Bus lookups (such as GeoClue location queries) must gate on user preferences, use cancellable exponential backoff retries, and stop/delete transient D-Bus clients in `finally`.
- **Graceful Degradation:** Wrap fallback mechanisms around dynamic CSS theme extractions, `St.Settings` lookups, and `GSettings` queries (guarding map lookups with `Object.hasOwn`) to guarantee zero crashes in non-standard desktop environments.

### 4. Slider Orientation Contract

- **Direct Track Progress:** `NlsQuickSettingsItem._value` is always left-to-right progress in `[0.0, 1.0]` (`0` = left, `1` = right), and `_isInverted()` reflects `invert-slider` directly without negation.
- **Physical Kelvin Scale:** Lower Kelvin is higher redshift (`1700K` / `MIN_TEMP` = 100% full redshift / warm; `4700K` / `MAX_TEMP` = 0% no redshift / cool).
- **Default vs. Inverted (Do Not Flip):** Default (`invert-slider = false`) matches GNOME Settings: left (`0`) = `4700K` (no redshift), right (`1`) = `1700K` (full redshift). Inverted (`invert-slider = true`) reverses it: left (`0`) = `1700K` (full redshift), right (`1`) = `4700K` (no redshift). Keep gradient stops derived from `Temperature.denormalize(0, inverted)`.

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
