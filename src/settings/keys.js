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

// Extension GSettings keys
export const ENABLE_LOGGING_KEY = 'enable-logging';
export const INVERT_SLIDER_KEY = 'invert-slider';
export const STATUS_AUTOMATIC_ACTIVE_KEY = 'status-automatic-active';
export const STATUS_AUTOMATIC_INACTIVE_KEY = 'status-automatic-inactive';
export const STATUS_CUSTOM_ACTIVE_KEY = 'status-custom-active';
export const STATUS_CUSTOM_INACTIVE_KEY = 'status-custom-inactive';

/** @type {readonly string[]} */
export const TEMPLATE_SETTING_KEYS = Object.freeze([
  STATUS_AUTOMATIC_ACTIVE_KEY,
  STATUS_AUTOMATIC_INACTIVE_KEY,
  STATUS_CUSTOM_ACTIVE_KEY,
  STATUS_CUSTOM_INACTIVE_KEY,
]);

/** @type {readonly string[]} */
export const ALL_EXTENSION_SETTING_KEYS = Object.freeze([
  ENABLE_LOGGING_KEY,
  INVERT_SLIDER_KEY,
  ...TEMPLATE_SETTING_KEYS,
]);

// System GSettings schemas and keys
export const COLOR_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
export const NIGHT_LIGHT_ENABLED_KEY = 'night-light-enabled';
export const NIGHT_LIGHT_TEMPERATURE_KEY = 'night-light-temperature';
export const NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY =
  'night-light-schedule-automatic';
export const NIGHT_LIGHT_SCHEDULE_FROM_KEY = 'night-light-schedule-from';
export const NIGHT_LIGHT_SCHEDULE_TO_KEY = 'night-light-schedule-to';

export const LOCATION_SCHEMA = 'org.gnome.system.location';
export const LOCATION_ENABLED_KEY = 'enabled';

export const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
export const ACCENT_COLOR_KEY = 'accent-color';
