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

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { NlsSystemIndicator } from './src/models/nlsSystemIndicator.js';
import { ENABLE_LOGGING_KEY } from './src/settings/keys.js';
import { ColorSettings } from './src/utils/colorSettings.js';
import { logger } from './src/utils/logger.js';
import { Theme } from './src/utils/theme.js';

/**
 * The metadata object for the extension, from metadata.json.
 * @typedef {object} ExtensionMetadata
 * @property {string} uuid
 * @property {string} path
 * @property {string} name
 * @property {string} description
 * @property {string} [url]
 * @property {string} [gettext-domain]
 * @property {string[]} shell-version
 * @property {number} [version]
 */

export default class NightLightSliderGnomeExtension extends Extension {
  /**
   * @param {ExtensionMetadata} metadata
   */
  constructor(metadata) {
    super(metadata);
    /** @type {InstanceType<typeof NlsSystemIndicator>|null} */
    this._indicator = null;
    /** @type {import('gi://Gio').default.Settings | null} */
    this._settings = null;
  }

  /**
   * Enable the extension and register Quick Settings external indicator.
   */
  enable() {
    this._settings = this.getSettings();

    // Set initial logging state
    logger.setEnabled(this._settings.get_boolean(ENABLE_LOGGING_KEY));

    // Keep logging synced in real-time
    this._settings.connectObject(
      `changed::${ENABLE_LOGGING_KEY}`,
      () => {
        logger.setEnabled(
          this._settings?.get_boolean(ENABLE_LOGGING_KEY) || false
        );
      },
      this
    );

    logger.debug('Extension enabled');
    if (!this._indicator && Main.panel.statusArea.quickSettings) {
      this._indicator = new NlsSystemIndicator(this, this._settings);
      Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
      this._indicator.startStockReplacement();
    }
  }

  /**
   * Disable the extension and clean up UI indicator references.
   */
  disable() {
    logger.debug('Extension disabled');

    if (this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }

    if (this._settings) {
      this._settings.disconnectObject(this);
      this._settings = null;
    }

    ColorSettings.clearLocationCache();
    Theme.destroy();
    logger.setEnabled(false);
  }
}
