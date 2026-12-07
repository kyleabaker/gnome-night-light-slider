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

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
  ALL_EXTENSION_SETTING_KEYS,
  ENABLE_LOGGING_KEY,
  INVERT_SLIDER_KEY,
  STATUS_AUTOMATIC_ACTIVE_KEY,
  STATUS_AUTOMATIC_INACTIVE_KEY,
  STATUS_CUSTOM_ACTIVE_KEY,
  STATUS_CUSTOM_INACTIVE_KEY,
} from './src/settings/keys.js';
import { getTranslator } from './src/utils/i18n.js';

const DEFAULT_WINDOW_WIDTH = 750;
const DEFAULT_WINDOW_HEIGHT = 620;

/**
 * Preferences window for GNOME Night Light Slider
 */
export default class Prefs extends ExtensionPreferences {
  /**
   * Fill preferences window
   *
   * @param {Adw.PreferencesWindow} window
   */
  async fillPreferencesWindow(window) {
    const _ = getTranslator(this);
    const settings = this.getSettings();

    window.set_default_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT);

    const page = new Adw.PreferencesPage({
      title: _('GNOME Night Light Slider'),
    });

    // Settings group 1: General (Logging & Slider Inversion)
    const generalGroup = new Adw.PreferencesGroup({
      title: _('General'),
      description: _('Configure extension behavior and slider orientation.'),
    });

    this._addSwitchRow(
      generalGroup,
      settings,
      ENABLE_LOGGING_KEY,
      _('Enable Logging'),
      _('Write diagnostic messages to the system journal.')
    );

    this._addSwitchRow(
      generalGroup,
      settings,
      INVERT_SLIDER_KEY,
      _('Invert Slider Direction'),
      _(
        'Place full redshift (warmer) on the left and no redshift (cooler) on the right.'
      )
    );

    page.add(generalGroup);

    // Settings group 2: Status Message Templates
    const templatesGroup = new Adw.PreferencesGroup({
      title: _('Status Templates'),
      description: _(
        'Customize status bar text. Use {time} as a dynamic placeholder, or leave blank for defaults.'
      ),
    });

    this._addEntryRow(
      templatesGroup,
      settings,
      STATUS_AUTOMATIC_ACTIVE_KEY,
      _('Automatic: Active (Sunrise)')
    );

    this._addEntryRow(
      templatesGroup,
      settings,
      STATUS_AUTOMATIC_INACTIVE_KEY,
      _('Automatic: Inactive (Sunset)')
    );

    this._addEntryRow(
      templatesGroup,
      settings,
      STATUS_CUSTOM_ACTIVE_KEY,
      _('Custom Schedule: Active')
    );

    this._addEntryRow(
      templatesGroup,
      settings,
      STATUS_CUSTOM_INACTIVE_KEY,
      _('Custom Schedule: Inactive')
    );

    page.add(templatesGroup);

    // Settings group 3: Reset
    const resetGroup = new Adw.PreferencesGroup({
      title: _('Reset'),
    });

    const resetLabel = _('Reset all settings to their default values');
    const resetButton = new Gtk.Button({
      label: _('Reset'),
      valign: Gtk.Align.CENTER,
      tooltip_text: resetLabel,
      css_classes: ['destructive-action'],
    });
    resetButton.update_property([Gtk.AccessibleProperty.LABEL], [resetLabel]);
    resetButton.connect('clicked', () => {
      for (const key of ALL_EXTENSION_SETTING_KEYS) {
        settings.reset(key);
      }
    });

    const resetRow = new Adw.ActionRow({
      title: _('Reset to Defaults'),
      subtitle: _(
        'Restore all preferences and status templates to their default values.'
      ),
    });
    resetRow.add_suffix(resetButton);
    resetRow.set_activatable_widget(resetButton);
    resetGroup.add(resetRow);

    page.add(resetGroup);

    window.add(page);
  }

  /**
   * Add a two-way bound Adw.SwitchRow for a boolean GSettings key.
   *
   * @param {Adw.PreferencesGroup} group
   * @param {Gio.Settings} settings
   * @param {string} key
   * @param {string} title
   * @param {string} subtitle
   */
  _addSwitchRow(group, settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({
      title,
      subtitle,
    });
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
  }

  /**
   * Add a two-way bound Adw.EntryRow for a string GSettings key.
   *
   * @param {Adw.PreferencesGroup} group
   * @param {Gio.Settings} settings
   * @param {string} key
   * @param {string} title
   */
  _addEntryRow(group, settings, key, title) {
    const row = new Adw.EntryRow({
      title,
    });
    settings.bind(key, row, 'text', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
  }
}
