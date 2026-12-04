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

/** @typedef {import('gi://St')} St */
/** @typedef {import('gi://Gio')} Gio */
/** @typedef {import('gi://Shell')} Shell */

/**
 * Utility class for temperature normalization and denormalization supporting slider inversion.
 */
export class Temperature {
  /** @type {number} */
  static MIN_TEMP = 1700;
  /** @type {number} */
  static MAX_TEMP = 4700;
  /** @type {number} */
  static TEMP_RANGE = this.MAX_TEMP - this.MIN_TEMP;

  /**
   * Normalize temperature to a clamped value in [0, 1].
   * Default (`inverted = false`): 0 = warmest (MIN_TEMP / high redshift), 1 = coolest (MAX_TEMP).
   * Inverted (`inverted = true`): 0 = coolest (MAX_TEMP), 1 = warmest (MIN_TEMP / sliding right increases redshift).
   *
   * @param {number} temp
   * @param {boolean} [inverted=false]
   * @returns {number}
   */
  static normalize(temp, inverted = false) {
    if (typeof temp !== 'number' || !Number.isFinite(temp)) {
      return 0.5;
    }
    const clamped = Math.max(this.MIN_TEMP, Math.min(this.MAX_TEMP, temp));
    const ratio = (clamped - this.MIN_TEMP) / this.TEMP_RANGE;
    return inverted ? 1 - ratio : ratio;
  }

  /**
   * Denormalize a value in [0, 1] to an integer Kelvin temperature in [MIN_TEMP, MAX_TEMP].
   *
   * @param {number} value
   * @param {boolean} [inverted=false]
   * @returns {number}
   */
  static denormalize(value, inverted = false) {
    const safeVal =
      typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 0.5;
    const val = inverted ? 1 - safeVal : safeVal;
    return Math.round(val * this.TEMP_RANGE + this.MIN_TEMP);
  }
}
