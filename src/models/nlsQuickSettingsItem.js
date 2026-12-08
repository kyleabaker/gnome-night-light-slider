/*
 * GNOME Night Light Slider for GNOME Shell
 *
 * Copyright (C) 2026
 *     Kyle Baker <https://github.com/kyleabaker/gnome-night-light-slider>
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

import cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { QuickSettingsItem } from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {
  COLOR_SCHEMA,
  INVERT_SLIDER_KEY,
  NIGHT_LIGHT_TEMPERATURE_KEY,
} from '../settings/keys.js';
import { getTranslator } from '../utils/i18n.js';
import { Temperature } from '../utils/temperature.js';
import { Theme } from '../utils/theme.js';

const VALUE_DEFAULT = 0.5;
const CACHED_WIDTH_DEFAULT = 200;
const SLIDER_HEIGHT = 28;
const SLIDER_PADDING = 12;
const KEYBOARD_STEP = 0.05;
const BAR_HEIGHT = 8;
const BAR_RADIUS = 4;
const THUMB_RADIUS = 10;
const FOCUS_BOX_RADIUS = 6;
const SYNC_EPSILON = 0.0001;
const WRITE_COALESCE_MS = 16;
// Deep amber/orange for MIN_TEMP (1700K, 100% / full redshift)
const WARM_RGB = Object.freeze([0.92, 0.44, 0.01]);
// Pale cream for MAX_TEMP (4700K, 0% / no redshift)
const COOL_RGB = Object.freeze([0.96, 0.87, 0.68]);

/**
 * Append a rounded-rectangle sub-path to a Cairo context, clamping radius to prevent inverted arcs.
 *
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

/**
 * @class NlsQuickSettingsItem
 * @brief Class representing the Night Light slider item housed within the submenu configuration drawer.
 */
export const NlsQuickSettingsItem = GObject.registerClass(
  class NlsQuickSettingsItem extends QuickSettingsItem {
    /**
     * Initialize interactive Cairo-rendered temperature slider and gradient bar with full accessibility.
     * @param {any} [params] - Configuration parameters including extension and shared GSettings instances.
     */
    _init(params) {
      const { extension, extensionSettings, colorSettings, ...restParams } =
        params || {};
      super._init({ can_focus: true, ...restParams });

      const _ = getTranslator(extension);

      /** @type {boolean} */
      this._syncing = false;
      /** Left-to-right slider track progress in [0.0, 1.0]. @type {number} */
      this._value = VALUE_DEFAULT;
      /** @type {boolean} */
      this._dragging = false;
      /** @type {Clutter.Grab | null} */
      this._grab = null;
      /** @type {number | null} */
      this._writeTimeoutId = null;
      /** @type {number | null} */
      this._pendingTemperature = null;
      /** @type {number | null} */
      this._lastWrittenTemp = null;
      /** @type {number} */
      this._cachedWidth = CACHED_WIDTH_DEFAULT;
      /** @type {boolean} */
      this._clicked = false;
      /** @type {St.Settings | null} */
      this._stSettings = null;
      /** @type {St.ThemeContext | null} */
      this._themeContext = null;

      /** @type {Gio.Settings | null} */
      this._colorSettings =
        colorSettings ?? new Gio.Settings({ schema_id: COLOR_SCHEMA });

      /** @type {Gio.Settings | null} */
      this._extensionSettings =
        extensionSettings ??
        (extension && typeof extension.getSettings === 'function'
          ? extension.getSettings()
          : null);

      // Create interactive drawing area
      this._drawingArea = new St.DrawingArea({
        height: SLIDER_HEIGHT,
        x_expand: true,
        reactive: true,
        can_focus: false,
      });
      this._drawingArea.set_style('margin: 4px 16px 8px 16px;');

      // Mouse/Touch interaction handling (left-to-right progress [0.0 .. 1.0])
      /**
       * @param {Clutter.Actor} actor
       * @param {Clutter.Event} event
       */
      const updateValueFromEvent = (actor, event) => {
        const [success, absX] = actor.transform_stage_point(
          event.get_coords()[0],
          event.get_coords()[1]
        );
        if (!success) return;

        const usableWidth = Math.max(
          1,
          (this._cachedWidth ?? CACHED_WIDTH_DEFAULT) - SLIDER_PADDING * 2
        );
        const val = Math.max(
          0,
          Math.min(1, (absX - SLIDER_PADDING) / usableWidth)
        );

        if (this._value !== val) {
          this._value = val;
          this._drawingArea?.queue_repaint();
          this._onSliderChanged();
        }
      };

      this._drawingArea.connectObject(
        'button-press-event',
        (
          /** @type {Clutter.Actor} */ actor,
          /** @type {Clutter.Event} */ event
        ) => {
          if (event.get_button() !== Clutter.BUTTON_PRIMARY) {
            return Clutter.EVENT_PROPAGATE;
          }
          this._dragging = true;
          this._grab?.dismiss();
          this._grab = global.stage.grab(actor);
          this._clicked = true;
          this.grab_key_focus();
          this.remove_style_pseudo_class('focus');
          this._drawingArea?.queue_repaint();
          updateValueFromEvent(actor, event);
          return Clutter.EVENT_STOP;
        },
        'motion-event',
        (
          /** @type {Clutter.Actor} */ actor,
          /** @type {Clutter.Event} */ event
        ) => {
          if (this._dragging) {
            const primaryButtonMask =
              event.get_state() & Clutter.ModifierType.BUTTON1_MASK;
            if (primaryButtonMask === 0) {
              this._dragging = false;
              this._grab?.dismiss();
              this._grab = null;
              this._flushPendingTemperatureWrite();
              return Clutter.EVENT_PROPAGATE;
            }
            updateValueFromEvent(actor, event);
            return Clutter.EVENT_STOP;
          }
          return Clutter.EVENT_PROPAGATE;
        },
        'button-release-event',
        () => {
          this._dragging = false;
          this._grab?.dismiss();
          this._grab = null;
          this._flushPendingTemperatureWrite();
          return Clutter.EVENT_STOP;
        },
        'repaint',
        (/** @type {St.DrawingArea} */ area) => {
          this._onRepaint(area);
        },
        this
      );

      // Keyboard accessibility navigation & focus state management
      this.connectObject(
        'key-press-event',
        (
          /** @type {Clutter.Actor} */ _actor,
          /** @type {Clutter.Event} */ event
        ) => {
          this._clicked = false;
          this.add_style_pseudo_class('focus');
          this._drawingArea?.queue_repaint();

          const symbol = event.get_key_symbol();
          let newVal;

          if (
            this._value !== null &&
            this._value !== undefined &&
            (symbol === Clutter.KEY_Left || symbol === Clutter.KEY_Down)
          ) {
            newVal = Math.max(0, this._value - KEYBOARD_STEP);
          } else if (
            this._value !== null &&
            this._value !== undefined &&
            (symbol === Clutter.KEY_Right || symbol === Clutter.KEY_Up)
          ) {
            newVal = Math.min(1, this._value + KEYBOARD_STEP);
          } else if (symbol === Clutter.KEY_Home) {
            newVal = 0;
          } else if (symbol === Clutter.KEY_End) {
            newVal = 1;
          } else {
            return Clutter.EVENT_PROPAGATE;
          }

          if (this._value !== newVal) {
            this._value = newVal;
            this._drawingArea?.queue_repaint();
            this._onSliderChanged();
          }
          return Clutter.EVENT_STOP;
        },
        'key-focus-in',
        () => {
          if (!this._clicked) {
            this.add_style_pseudo_class('focus');
            this._drawingArea?.queue_repaint();
          }
        },
        'key-focus-out',
        () => {
          this._clicked = false;
          this.remove_style_pseudo_class('focus');
          this._drawingArea?.queue_repaint();
        },
        this
      );

      this.add_child(this._drawingArea);

      // Connect settings changes
      this._colorSettings?.connectObject(
        `changed::${NIGHT_LIGHT_TEMPERATURE_KEY}`,
        () => this._sync(),
        this
      );

      if (this._extensionSettings) {
        this._extensionSettings.connectObject(
          `changed::${INVERT_SLIDER_KEY}`,
          () => {
            this._drawingArea?.queue_repaint();
            this._sync();
          },
          this
        );
      }

      // Dynamically queue repaint whenever system accent color or theme changes
      try {
        if (typeof St?.Settings?.get === 'function') {
          this._stSettings = St.Settings.get();
          this._stSettings.connectObject(
            'notify::accent-color',
            () => {
              this._drawingArea?.queue_repaint();
            },
            this
          );
        }
      } catch {
        // Fallback
      }

      this._themeContext = Theme.getThemeContext(this);
      this._themeContext?.connectObject(
        'changed',
        () => {
          this._drawingArea?.queue_repaint();
        },
        this
      );

      this.accessible_name = _('Night Light Temperature');
      this._sync();
    }

    /**
     * Cairo rendering pass for gradient bar, handle thumb, and dynamic accent focus ring.
     *
     * @param {St.DrawingArea} area
     */
    _onRepaint(area) {
      const [width, height] = area.get_surface_size();
      this._cachedWidth = width;
      const cr = area.get_context();
      if (!cr) return;

      try {
        if (width <= 0 || height <= 0) return;

        const barY = (height - BAR_HEIGHT) / 2;
        const usableWidth = Math.max(1, width - SLIDER_PADDING * 2);

        // 1. Draw Temperature Gradient Bar
        // Derive gradient stops directly from Temperature so the track cannot diverge from slider math:
        // Default (inverted = false): left (0) = MAX_TEMP (cool / no redshift), right (1) = MIN_TEMP (warm / full redshift).
        // Inverted (inverted = true): left (0) = MIN_TEMP (warm / full redshift), right (1) = MAX_TEMP (cool / no redshift).
        const inverted = this._isInverted();
        const isCoolLeft =
          Temperature.denormalize(0, inverted) === Temperature.MAX_TEMP;
        const [r1, g1, b1] = isCoolLeft ? COOL_RGB : WARM_RGB;
        const [r2, g2, b2] = isCoolLeft ? WARM_RGB : COOL_RGB;

        const pat = new cairo.LinearGradient(
          SLIDER_PADDING,
          0,
          width - SLIDER_PADDING,
          0
        );
        pat.addColorStopRGB(0, r1, g1, b1);
        pat.addColorStopRGB(1, r2, g2, b2);

        cr.setSource(pat);
        traceRoundedRect(
          cr,
          SLIDER_PADDING,
          barY,
          usableWidth,
          BAR_HEIGHT,
          BAR_RADIUS
        );
        cr.fill();

        // 2. Draw Slider Handle (Thumb) using direct left-to-right progress
        const thumbX =
          SLIDER_PADDING + (this._value ?? VALUE_DEFAULT) * usableWidth;
        const thumbY = height / 2;

        // Thumb shadow / outer ring
        cr.setSourceRGBA(0, 0, 0, 0.15);
        cr.arc(thumbX, thumbY + 1, THUMB_RADIUS, 0, 2 * Math.PI);
        cr.fill();

        // Thumb fill
        cr.setSourceRGB(0.98, 0.98, 0.98);
        cr.arc(thumbX, thumbY, THUMB_RADIUS, 0, 2 * Math.PI);
        cr.fill();

        // Thumb border
        cr.setSourceRGBA(0, 0, 0, 0.2);
        cr.setLineWidth(1);
        cr.arc(thumbX, thumbY, THUMB_RADIUS, 0, 2 * Math.PI);
        cr.stroke();

        // 3. Dynamic Theme Accent Focus Outline (Drawn ONLY when focused via keyboard)
        const hasKeyboardFocus =
          !this._clicked &&
          (this.has_style_pseudo_class('focus') || this.has_key_focus?.());
        if (hasKeyboardFocus) {
          const [r, g, b, a] = Theme.getThemeAccentColor(this);
          cr.setSourceRGBA(r, g, b, a);
          cr.setLineWidth(2.0);
          traceRoundedRect(cr, 1, 1, width - 2, height - 2, FOCUS_BOX_RADIUS);
          cr.stroke();
        }
      } finally {
        cr.$dispose();
      }
    }

    /**
     * Check whether slider inversion is enabled (`invert-slider` GSettings key).
     * Returns `false` by default (matching GNOME Settings: left = no redshift, right = full redshift).
     * When `true`, reverses the slider (left = full redshift, right = no redshift).
     * @returns {boolean}
     */
    _isInverted() {
      return Boolean(this._extensionSettings?.get_boolean(INVERT_SLIDER_KEY));
    }

    /**
     * Handler for slider value changes with deduplication and drag write coalescing.
     */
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
      if (temperature === this._lastWrittenTemp) {
        return;
      }

      this._pendingTemperature = temperature;
      if (this._dragging) {
        if (!this._writeTimeoutId) {
          this._writeTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            WRITE_COALESCE_MS,
            () => {
              this._writeTimeoutId = null;
              this._flushPendingTemperatureWrite();
              return GLib.SOURCE_REMOVE;
            }
          );
        }
      } else {
        this._flushPendingTemperatureWrite();
      }
    }

    /**
     * Flush any queued temperature write to GSettings if it differs from the current value.
     */
    _flushPendingTemperatureWrite() {
      if (this._writeTimeoutId) {
        GLib.Source.remove(this._writeTimeoutId);
        this._writeTimeoutId = null;
      }
      if (
        this._pendingTemperature === null ||
        this._pendingTemperature === undefined ||
        !this._colorSettings
      ) {
        return;
      }

      const temperature = this._pendingTemperature;
      this._pendingTemperature = null;
      if (
        temperature !== this._lastWrittenTemp &&
        this._colorSettings.get_uint(NIGHT_LIGHT_TEMPERATURE_KEY) !==
          temperature
      ) {
        this._lastWrittenTemp = temperature;
        this._colorSettings.set_uint(NIGHT_LIGHT_TEMPERATURE_KEY, temperature);
      } else {
        this._lastWrittenTemp = temperature;
      }
    }

    /**
     * Synchronize slider position with current temperature setting.
     */
    _sync() {
      if (
        this._value === null ||
        this._value === undefined ||
        !this._colorSettings
      )
        return;
      const temperature = this._colorSettings.get_uint(
        NIGHT_LIGHT_TEMPERATURE_KEY
      );
      if (!temperature) return;

      this._lastWrittenTemp = temperature;
      const val = Temperature.normalize(temperature, this._isInverted());
      if (Math.abs(this._value - val) > SYNC_EPSILON) {
        this._syncing = true;
        this._value = val;
        this._drawingArea?.queue_repaint();
        this._syncing = false;
      }
    }

    /**
     * Disconnect all signal handlers and destroy widgets.
     */
    destroy() {
      this._dragging = false;
      this._grab?.dismiss();
      this._grab = null;

      if (this._writeTimeoutId) {
        GLib.Source.remove(this._writeTimeoutId);
        this._writeTimeoutId = null;
      }
      this._pendingTemperature = null;
      this._lastWrittenTemp = null;

      this.disconnectObject(this);
      this._drawingArea?.disconnectObject(this);
      this._colorSettings?.disconnectObject(this);
      this._extensionSettings?.disconnectObject(this);
      this._stSettings?.disconnectObject(this);
      this._themeContext?.disconnectObject(this);

      this._stSettings = null;
      this._themeContext = null;

      if (this._drawingArea) {
        this._drawingArea.destroy();
        this._drawingArea = null;
      }

      this._colorSettings = null;
      this._extensionSettings = null;

      super.destroy();
    }
  }
);
