/*
 * GNOME Night Light Slider for GNOME Shell
 *
 * Copyright (C) 2026
 *   Kyle Baker <https://github.com/kyleabaker/gnome-night-light-slider>
 *
 * This file is part of the gnome-shell extension gnome-night-light-slider.
 *
 * gnome-shell extension gnome-night-light-slider is free software: you can
 * redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option)
 * any later version.
 *
 * gnome-shell extension gnome-night-light-slider is distributed in the hope that it
 * will be useful, but WITHOUT ANY WARRANTY; without even the
 * implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
 * PURPOSE.  See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension gnome-night-light-slider.  If not, see
 * <http://www.gnu.org/licenses/>.
 */
'use strict';

import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
  ACCENT_COLOR_KEY,
  DESKTOP_INTERFACE_SCHEMA,
} from '../settings/keys.js';

const ACCENT_COLOR_MAP = {
  blue: [53 / 255, 132 / 255, 228 / 255, 1.0], // #3584e4 (GNOME default)
  teal: [48 / 255, 130 / 255, 128 / 255, 1.0], // #308280
  green: [75 / 255, 133 / 255, 1 / 255, 1.0], // #4b8501
  yellow: [159 / 255, 108 / 255, 0 / 255, 1.0], // #9f6c00
  orange: [211 / 255, 70 / 255, 21 / 255, 1.0], // #d34615
  red: [218 / 255, 52 / 255, 80 / 255, 1.0], // #da3450
  pink: [179 / 255, 76 / 255, 179 / 255, 1.0], // #b34cb3
  purple: [119 / 255, 100 / 255, 216 / 255, 1.0], // #7764d8
  slate: [101 / 255, 123 / 255, 105 / 255, 1.0], // #657b69
  brown: [146 / 255, 113 / 255, 74 / 255, 1.0], // #92714a
};

const ACCENT_ENUM_MAP = {
  0: ACCENT_COLOR_MAP.blue,
  1: ACCENT_COLOR_MAP.teal,
  2: ACCENT_COLOR_MAP.green,
  3: ACCENT_COLOR_MAP.yellow,
  4: ACCENT_COLOR_MAP.orange,
  5: ACCENT_COLOR_MAP.red,
  6: ACCENT_COLOR_MAP.pink,
  7: ACCENT_COLOR_MAP.purple,
  8: ACCENT_COLOR_MAP.slate,
  108: ACCENT_COLOR_MAP.brown,
};

/**
 * Normalize a 0-255 color object into a `[r, g, b, a]` tuple in `[0.0, 1.0]`.
 *
 * @param {{ red: number, green: number, blue: number, alpha?: number }} col
 * @returns {number[]}
 */
function normalizeRgba(col) {
  return [
    col.red / 255,
    col.green / 255,
    col.blue / 255,
    col.alpha !== undefined ? col.alpha / 255 : 1.0,
  ];
}

/**
 * Return true when a color object represents fully transparent black `(0, 0, 0, 0)`.
 *
 * @param {{ red: number, green: number, blue: number, alpha?: number }} col
 * @returns {boolean}
 */
function isTransparentBlack(col) {
  return col.red === 0 && col.green === 0 && col.blue === 0 && col.alpha === 0;
}

/**
 * Primary fallback: read the native accent color from `St.ThemeContext`.
 *
 * @param {any} contextWidget
 * @returns {number[] | null}
 */
function getAccentFromThemeContext(contextWidget) {
  try {
    const themeContext = Theme.getThemeContext(contextWidget);
    if (!themeContext || typeof themeContext.get_accent_color !== 'function') {
      return null;
    }
    const [accentColor] = themeContext.get_accent_color();
    if (accentColor && !isTransparentBlack(accentColor)) {
      return normalizeRgba(accentColor);
    }
  } catch {
    // Continue to fallback strategies
  }
  return null;
}

/**
 * Secondary fallback: inspect the context widget's theme node for box-shadow or outline color.
 *
 * @param {any} contextWidget
 * @returns {number[] | null}
 */
function getAccentFromWidgetNode(contextWidget) {
  try {
    if (!contextWidget || typeof contextWidget.get_theme_node !== 'function') {
      return null;
    }
    const themeNode = contextWidget.get_theme_node();
    if (!themeNode) {
      return null;
    }
    const shadow =
      typeof themeNode.get_box_shadow === 'function'
        ? themeNode.get_box_shadow()
        : null;
    if (shadow?.color && shadow.color.alpha > 0) {
      return normalizeRgba(shadow.color);
    }
    const outline =
      typeof themeNode.get_outline_color === 'function'
        ? themeNode.get_outline_color()
        : null;
    if (outline && outline.alpha > 0) {
      return normalizeRgba(outline);
    }
  } catch {
    // Continue to fallback strategies
  }
  return null;
}

/**
 * Extract a non-grayscale background color from a checked Quick Settings toggle child.
 *
 * @param {any} child
 * @returns {number[] | null}
 */
function getCheckedChildAccent(child) {
  if (!child.checked || typeof child.get_theme_node !== 'function') {
    return null;
  }
  const col = child.get_theme_node()?.get_background_color();
  if (!col || isTransparentBlack(col)) {
    return null;
  }
  const isGrayscale = col.red === col.green && col.green === col.blue;
  return isGrayscale ? null : normalizeRgba(col);
}

/**
 * Tertiary fallback: inspect active Quick Settings toggles on the stage for a live accent background.
 *
 * @returns {number[] | null}
 */
function getAccentFromActiveToggle() {
  try {
    /** @type {any} */
    const quickSettings = Main?.panel?.statusArea?.quickSettings;
    const children = quickSettings?._grid?.get_children() ?? [];
    for (const child of children) {
      const accent = getCheckedChildAccent(child);
      if (accent) {
        return accent;
      }
    }
  } catch {
    // Continue to fallback strategies
  }
  return null;
}

/**
 * Quaternary fallback: map `St.Settings.accent_color` enum to an RGBA tuple.
 *
 * @returns {number[] | null}
 */
function getAccentFromStSettings() {
  try {
    if (typeof St?.Settings?.get !== 'function') {
      return null;
    }
    const accentEnum = St.Settings.get().accent_color;
    if (
      accentEnum !== undefined &&
      Object.hasOwn(ACCENT_ENUM_MAP, accentEnum)
    ) {
      return ACCENT_ENUM_MAP[
        /** @type {keyof typeof ACCENT_ENUM_MAP} */ (accentEnum)
      ];
    }
  } catch {
    // Continue to fallback strategies
  }
  return null;
}

/**
 * Quinary fallback: read `accent-color` from `org.gnome.desktop.interface` GSettings.
 *
 * @returns {number[] | null}
 */
function getAccentFromInterfaceSettings() {
  try {
    if (!Theme._interfaceSettings) {
      const schemaSource = Gio.SettingsSchemaSource.get_default();
      const schemaObj = schemaSource?.lookup(DESKTOP_INTERFACE_SCHEMA, true);
      if (schemaObj) {
        Theme._interfaceSettings = new Gio.Settings({
          settings_schema: schemaObj,
        });
      }
    }
    const themeAccentColor =
      Theme._interfaceSettings?.get_string(ACCENT_COLOR_KEY);
    const colorKey = /** @type {keyof typeof ACCENT_COLOR_MAP} */ (
      themeAccentColor
    );
    if (colorKey && Object.hasOwn(ACCENT_COLOR_MAP, colorKey)) {
      return ACCENT_COLOR_MAP[colorKey];
    }
  } catch {
    // Continue to final fallback
  }
  return null;
}

export class Theme {
  /** @type {St.Widget | null} */
  static _accentProvider = null;

  /** @type {Gio.Settings | null} */
  static _interfaceSettings = null;

  /**
   * Resolve the active St.ThemeContext for the stage hosting `actor` (or `global.stage`).
   *
   * @param {any} [actor]
   * @returns {St.ThemeContext | null}
   */
  static getThemeContext(actor = null) {
    try {
      const stage =
        typeof global !== 'undefined' && global.stage
          ? global.stage
          : actor?.get_stage?.() || null;

      if (stage && typeof St.ThemeContext?.get_for_stage === 'function') {
        return St.ThemeContext.get_for_stage(stage);
      }
    } catch {
      // Stage or theme context unavailable
    }
    return null;
  }

  /**
   * Destroy the hidden stage accent provider widget and cached settings on extension disable.
   */
  static destroy() {
    if (Theme._accentProvider) {
      Theme._accentProvider.destroy();
      Theme._accentProvider = null;
    }
    Theme._interfaceSettings = null;
  }

  /**
   * Dynamically extracts the active theme accent color from the stylesheet.
   * @param {St.Widget} [contextWidget] - Any widget currently on the stage
   * @returns {number[]} [r, g, b, a] normalized to 0.0 - 1.0
   */
  static getThemeAccentColor(contextWidget) {
    try {
      // Lazily create a hidden dummy widget on first call
      if (!Theme._accentProvider) {
        Theme._accentProvider = new St.Widget({
          style_class: 'night-light-accent-provider',
          visible: false, // Hidden from view, but still processed by shell
        });
      }

      // CRITICAL: The widget MUST be attached to the stage hierarchy
      // so GNOME Shell's CSS engine computes its theme node.
      if (!Theme._accentProvider.get_parent()) {
        const stage = contextWidget?.get_stage?.() || global.stage;
        if (stage) {
          stage.add_child(Theme._accentProvider);
        }
      }

      // Force/pull the computed theme node
      const themeNode = Theme._accentProvider?.get_theme_node();
      if (themeNode) {
        const col = themeNode.get_background_color();
        // If a valid color was resolved by the stylesheet
        if (col && col.alpha > 0) {
          return normalizeRgba(col);
        }
      }
    } catch {
      // Fallback if stage isn't ready or initialization fails
    }

    // Ultimate fallback if CSS isn't loaded yet (GNOME Blue)
    return this.getThemeAccentColorFallbacks(contextWidget);
  }

  /**
   * Dynamically extracts the active theme accent color from the system theme.
   * Evaluates St.ThemeContext, active live stage elements, and system settings.
   * @param {any} contextWidget
   * @returns {number[]} [r, g, b, a] normalized to 0.0 - 1.0
   */
  static getThemeAccentColorFallbacks(contextWidget) {
    return (
      getAccentFromThemeContext(contextWidget) ??
      getAccentFromWidgetNode(contextWidget) ??
      getAccentFromActiveToggle() ??
      getAccentFromStSettings() ??
      getAccentFromInterfaceSettings() ??
      ACCENT_COLOR_MAP.blue
    );
  }
}
