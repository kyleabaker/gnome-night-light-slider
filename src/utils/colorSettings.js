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
 * PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension gnome-night-light-slider. If not, see
 * <http://www.gnu.org/licenses/>.
 */
'use strict';

import Gio from 'gi://Gio';

import {
  LOCATION_ENABLED_KEY,
  LOCATION_SCHEMA,
  NIGHT_LIGHT_ENABLED_KEY,
  NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY,
  NIGHT_LIGHT_SCHEDULE_FROM_KEY,
  NIGHT_LIGHT_SCHEDULE_TO_KEY,
} from '../settings/keys.js';
import { calculateSunTimes } from './sunCalculator.js';
import { getGeoclueLocation } from './geoClueLocation.js';
import { logger } from './logger.js';

const MAX_TEMPLATE_LENGTH = 160;
const DEFAULT_SUNSET_HOUR = 18.0;
const DEFAULT_SUNRISE_HOUR = 6.0;
const MANUAL_OVERRIDE_EPSILON = 0.001;

/** @type {{ lat: number, lon: number } | null} */
let _cachedGeoclueLocation = null;

/** @type {Gio.Settings | null} */
let _locationSettings = null;

/**
 * Default status message templates utilizing {time} placeholders.
 * These can be overridden by user preference strings or wrapped with _() for i18n.
 */
/** @type {Record<string, Record<string, string>>} */
const DEFAULT_TEMPLATES = {
  automatic: {
    active: 'Turns off at sunrise (in {time})',
    inactive: 'Turns on at sunset (in {time})',
  },
  custom: {
    active: 'Turns off in {time}',
    inactive: 'Turns on in {time}',
  },
  manual: {
    active: 'Active (Manual override)',
    inactive: 'Inactive (Manual override)',
  },
  fallback: {
    active: 'Night Light active',
    inactive: 'Night Light inactive',
  },
};

/**
 * Replaces placeholders like {time} in template strings with dynamic values.
 *
 * @param {string} template
 * @param {Record<string, string>} values
 * @returns {string}
 */
function formatTemplate(template, values) {
  return template.replace(/\{(\w+)\}/g, (match, key) => {
    return Object.hasOwn(values, key) ? values[key] : match;
  });
}

/**
 * Resolve a status template string from extension preferences or localized default fallback.
 *
 * @param {'automatic' | 'custom' | 'manual' | 'fallback'} category
 * @param {'active' | 'inactive'} state
 * @param {Gio.Settings | null} extensionSettings
 * @param {(str: string) => string} translate
 * @returns {string}
 */
function resolveStatusTemplate(category, state, extensionSettings, translate) {
  if (!extensionSettings) {
    return translate(DEFAULT_TEMPLATES[category][state]);
  }
  const prefKey = `status-${category}-${state}`;
  try {
    if (extensionSettings.settings_schema?.has_key(prefKey)) {
      const customVal = extensionSettings.get_string(prefKey);
      const sanitized = customVal?.replace(/[\r\n\0]+/g, ' ').trim();
      if (sanitized) {
        return sanitized.slice(0, MAX_TEMPLATE_LENGTH);
      }
    }
  } catch {
    // Fall back to default if preference lookup fails
  }
  return translate(DEFAULT_TEMPLATES[category][state]);
}

/**
 * Normalize an hour double into `[0, 24)`, falling back to a default if non-finite.
 *
 * @param {number} hour
 * @param {number} fallback
 * @returns {number}
 */
function normalizeHour(hour, fallback) {
  return typeof hour === 'number' && Number.isFinite(hour)
    ? ((hour % 24) + 24) % 24
    : fallback;
}

/**
 * Read and normalize a schedule hour key from GSettings, returning `fallback` on failure.
 *
 * @param {Gio.Settings} colorSettings
 * @param {string} key
 * @param {number} fallback
 * @returns {number}
 */
function readScheduleHour(colorSettings, key, fallback) {
  try {
    return normalizeHour(colorSettings.get_double(key), fallback);
  } catch {
    return fallback;
  }
}

/**
 * Resolve automatic sunrise/sunset schedule bounds from cached GeoClue coordinates.
 * Sets `polarDay` when there is 24-hour daylight with no sunset transition today.
 *
 * @returns {{ start: number, end: number, polarDay: boolean }}
 */
function resolveAutomaticSchedule() {
  try {
    const isLocationEnabled = ColorSettings.isLocationServiceEnabled();
    const loc = _cachedGeoclueLocation;

    if (
      !isLocationEnabled ||
      !loc ||
      !Number.isFinite(loc.lat) ||
      !Number.isFinite(loc.lon)
    ) {
      logger.log(
        `Automatic schedule falling back to default hours (18:00 / 06:00). Reason: isLocationEnabled=${isLocationEnabled}, hasCachedLocation=${Boolean(loc)}`
      );
      return {
        start: DEFAULT_SUNSET_HOUR,
        end: DEFAULT_SUNRISE_HOUR,
        polarDay: false,
      };
    }

    const sunTimes = calculateSunTimes(loc.lat, loc.lon);
    if (sunTimes.sunrise === 0.0 && sunTimes.sunset === 24.0) {
      return {
        start: DEFAULT_SUNSET_HOUR,
        end: DEFAULT_SUNRISE_HOUR,
        polarDay: true,
      };
    }

    const start = normalizeHour(sunTimes.sunset, DEFAULT_SUNSET_HOUR);
    const end = normalizeHour(sunTimes.sunrise, DEFAULT_SUNRISE_HOUR);
    logger.debug(
      `Using dynamic sun times -> Sunset: ${start.toFixed(2)}, Sunrise: ${end.toFixed(2)}`
    );
    return { start, end, polarDay: false };
  } catch (/** @type {any} */ e) {
    logger.error(
      'Error evaluating automatic sun times, falling back to default hours:',
      e
    );
    return {
      start: DEFAULT_SUNSET_HOUR,
      end: DEFAULT_SUNRISE_HOUR,
      polarDay: false,
    };
  }
}

/**
 * Resolve custom schedule bounds from GSettings with safe defaults.
 *
 * @param {Gio.Settings} colorSettings
 * @returns {{ start: number, end: number, polarDay: boolean }}
 */
function resolveCustomSchedule(colorSettings) {
  return {
    start: readScheduleHour(
      colorSettings,
      NIGHT_LIGHT_SCHEDULE_FROM_KEY,
      DEFAULT_SUNSET_HOUR
    ),
    end: readScheduleHour(
      colorSettings,
      NIGHT_LIGHT_SCHEDULE_TO_KEY,
      DEFAULT_SUNRISE_HOUR
    ),
    polarDay: false,
  };
}

/**
 * Determine whether the schedule window `[start, end)` (modulo 24h) is active
 * and format the remaining time until the next transition.
 *
 * @param {number} start
 * @param {number} end
 * @param {number} currentHours
 * @returns {{ active: boolean, timeStr: string }}
 */
function evaluateScheduleWindow(start, end, currentHours) {
  const active =
    start < end
      ? currentHours >= start && currentHours < end
      : currentHours >= start || currentHours < end;

  const rawDiff = (active ? end : start) - currentHours;
  const diffHours = ((rawDiff % 24) + 24) % 24;

  const totalMinutes = Math.round(diffHours * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

  return { active, timeStr };
}

export class ColorSettings {
  /**
   * Clear any cached GeoClue coordinates and location GSettings from memory (e.g. on extension disable).
   */
  static clearLocationCache() {
    _cachedGeoclueLocation = null;
    _locationSettings = null;
  }

  /**
   * Check whether a GeoClue location is currently cached in memory.
   *
   * @returns {boolean}
   */
  static hasCachedLocation() {
    return _cachedGeoclueLocation !== null;
  }

  /**
   * Check whether GNOME Location Services (`org.gnome.system.location`) are enabled.
   *
   * @returns {boolean}
   */
  static isLocationServiceEnabled() {
    try {
      if (!_locationSettings) {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        const schemaObj = schemaSource?.lookup(LOCATION_SCHEMA, true);
        if (!schemaObj) {
          return false;
        }
        _locationSettings = new Gio.Settings({ settings_schema: schemaObj });
      }
      return _locationSettings.get_boolean(LOCATION_ENABLED_KEY);
    } catch {
      return false;
    }
  }

  /**
   * Determine whether GeoClue location queries are permitted by user preferences:
   * Night Light enabled, Automatic schedule active, and Location Services enabled.
   *
   * @param {Gio.Settings | null} colorSettings
   * @returns {boolean}
   */
  static shouldQueryLocation(colorSettings) {
    if (!colorSettings) {
      return false;
    }
    try {
      const enabled = colorSettings.get_boolean(NIGHT_LIGHT_ENABLED_KEY);
      const automatic = colorSettings.get_boolean(
        NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY
      );
      return enabled && automatic && ColorSettings.isLocationServiceEnabled();
    } catch {
      return false;
    }
  }

  /**
   * Call this asynchronously during extension startup or periodically
   * to keep the location cache fresh.
   *
   * @param {(() => void)?} [onUpdated] Optional callback triggered upon successful cache update
   * @param {Gio.Cancellable | null} [cancellable] Optional cancellable aborted on extension disable
   * @returns {Promise<boolean>}
   */
  static async updateLocationCache(onUpdated = null, cancellable = null) {
    if (
      cancellable?.is_cancelled() ||
      !ColorSettings.isLocationServiceEnabled()
    ) {
      return false;
    }

    try {
      const loc = await getGeoclueLocation(cancellable);
      if (cancellable?.is_cancelled()) {
        return false;
      }

      if (
        loc &&
        typeof loc.lat === 'number' &&
        typeof loc.lon === 'number' &&
        Number.isFinite(loc.lat) &&
        Number.isFinite(loc.lon) &&
        loc.lat >= -90 &&
        loc.lat <= 90 &&
        loc.lon >= -180 &&
        loc.lon <= 180
      ) {
        _cachedGeoclueLocation = { lat: loc.lat, lon: loc.lon };
        logger.debug('GeoClue: Location cache updated.');
        if (typeof onUpdated === 'function') {
          onUpdated();
        }
        return true;
      } else {
        logger.debug(
          'GeoClue: Location returned null or invalid path, cache left unchanged.'
        );
        return false;
      }
    } catch (e) {
      if (!cancellable?.is_cancelled()) {
        logger.error('Failed to update location cache:', e);
      }
      return false;
    }
  }

  /**
   * Calculate professional schedule status text based on configured Night Light settings.
   *
   * @param {Gio.Settings} colorSettings System Night Light settings
   * @param {Gio.Settings | null} [extensionSettings] Optional extension settings for custom template overrides
   * @param {(str: string) => string} [translate] Optional gettext translation callback
   * @returns {string}
   */
  static getNightLightScheduleStatus(
    colorSettings,
    extensionSettings = null,
    translate = (s) => s
  ) {
    let enabled = false;

    try {
      // 1. Read core Night Light GSettings states
      enabled = colorSettings.get_boolean(NIGHT_LIGHT_ENABLED_KEY);
      const automatic = colorSettings.get_boolean(
        NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY
      );

      if (!enabled) {
        const template = resolveStatusTemplate(
          'fallback',
          'inactive',
          extensionSettings,
          translate
        );
        return formatTemplate(template, {});
      }

      // 2. Resolve schedule start (sunset/from) and end (sunrise/to) hours
      const schedule = automatic
        ? resolveAutomaticSchedule()
        : resolveCustomSchedule(colorSettings);

      if (schedule.polarDay) {
        // Polar day: 24-hour daylight with no sunset transition today
        const template = resolveStatusTemplate(
          'fallback',
          'inactive',
          extensionSettings,
          translate
        );
        return formatTemplate(template, {});
      }

      // 3. Check if custom schedule is configured as a manual toggle (start and end times are identical)
      const hourDiff = Math.abs(schedule.start - schedule.end);
      const circularDiff = Math.min(hourDiff, 24 - hourDiff);
      if (!automatic && circularDiff < MANUAL_OVERRIDE_EPSILON) {
        const template = resolveStatusTemplate(
          'manual',
          'active',
          extensionSettings,
          translate
        );
        return formatTemplate(template, {});
      }

      // 4. Calculate active status and remaining time until next state transition
      const now = new Date();
      const currentHours = now.getHours() + now.getMinutes() / 60;
      const { active, timeStr } = evaluateScheduleWindow(
        schedule.start,
        schedule.end,
        currentHours
      );

      // 5. Resolve template and format with dynamic substitution values
      const mode = automatic ? 'automatic' : 'custom';
      const state = active ? 'active' : 'inactive';
      const template = resolveStatusTemplate(
        mode,
        state,
        extensionSettings,
        translate
      );

      return formatTemplate(template, { time: timeStr });
    } catch (/** @type {any} */ e) {
      logger.error('Failed to calculate schedule status:', e);
      const template = resolveStatusTemplate(
        'fallback',
        enabled ? 'active' : 'inactive',
        extensionSettings,
        translate
      );
      return formatTemplate(template, {});
    }
  }
}
