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

/**
 * Utility class for clamping, normalizing, and denormalizing Night Light Kelvin temperatures.
 *
 * Physical scale: lower Kelvin means higher redshift (warmer); higher Kelvin means lower redshift (cooler).
 * - `MIN_TEMP` (`1700K`): warmest / 100% (full) redshift.
 * - `MAX_TEMP` (`4700K`): coolest / 0% (no) redshift.
 *
 * Canonical slider orientation matches GNOME Settings (Displays -> Night Light):
 * - Default (`inverted = false`): left (`0`) = `MAX_TEMP` (`4700K`, no redshift),
 *   right (`1`) = `MIN_TEMP` (`1700K`, full redshift).
 * - Inverted (`inverted = true`): left (`0`) = `MIN_TEMP` (`1700K`, full redshift),
 *   right (`1`) = `MAX_TEMP` (`4700K`, no redshift).
 */
export class Temperature {
  /** Warmest temperature in Kelvin (100% / full redshift). @type {number} */
  static MIN_TEMP = 1700;
  /** Coolest temperature in Kelvin (0% / no redshift). @type {number} */
  static MAX_TEMP = 4700;
  /** Total span in Kelvin (`MAX_TEMP - MIN_TEMP`). @type {number} */
  static TEMP_RANGE = this.MAX_TEMP - this.MIN_TEMP;

  /**
   * Normalize a Kelvin temperature to a clamped left-to-right slider position in `[0, 1]`.
   *
   * - Default (`inverted = false`, matches GNOME Settings):
   *   `0` (left) = `MAX_TEMP` (`4700K`, no redshift),
   *   `1` (right) = `MIN_TEMP` (`1700K`, full redshift).
   * - Inverted (`inverted = true`):
   *   `0` (left) = `MIN_TEMP` (`1700K`, full redshift),
   *   `1` (right) = `MAX_TEMP` (`4700K`, no redshift).
   *
   * @param {number} temp - Color temperature in Kelvin.
   * @param {boolean} [inverted=false] - Whether the slider direction is inverted.
   * @returns {number} Normalized left-to-right slider position in `[0, 1]` (`0.5` if non-finite).
   */
  static normalize(temp, inverted = false) {
    if (typeof temp !== 'number' || !Number.isFinite(temp)) {
      return 0.5;
    }
    const clamped = Math.max(this.MIN_TEMP, Math.min(this.MAX_TEMP, temp));
    // Lower Kelvin = higher redshift: 4700K -> 0.0 (no redshift), 1700K -> 1.0 (full redshift).
    const redshiftRatio = (this.MAX_TEMP - clamped) / this.TEMP_RANGE;
    return inverted ? 1 - redshiftRatio : redshiftRatio;
  }

  /**
   * Denormalize a left-to-right slider position in `[0, 1]` to an integer Kelvin temperature in `[MIN_TEMP, MAX_TEMP]`.
   *
   * - Default (`inverted = false`, matches GNOME Settings):
   *   `0` (left) = `MAX_TEMP` (`4700K`, no redshift),
   *   `1` (right) = `MIN_TEMP` (`1700K`, full redshift).
   * - Inverted (`inverted = true`):
   *   `0` (left) = `MIN_TEMP` (`1700K`, full redshift),
   *   `1` (right) = `MAX_TEMP` (`4700K`, no redshift).
   *
   * @param {number} value - Normalized left-to-right slider position in `[0, 1]`.
   * @param {boolean} [inverted=false] - Whether the slider direction is inverted.
   * @returns {number} Integer Kelvin temperature in `[MIN_TEMP, MAX_TEMP]`.
   */
  static denormalize(value, inverted = false) {
    const safeVal =
      typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 0.5;
    const redshiftRatio = inverted ? 1 - safeVal : safeVal;
    return Math.round(this.MAX_TEMP - redshiftRatio * this.TEMP_RANGE);
  }
}
