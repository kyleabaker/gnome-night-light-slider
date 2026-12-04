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

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import { NlsQuickMenuToggle } from './nlsQuickMenuToggle.js';

/**
 * @class NlsSystemIndicator
 * @brief System indicator that mounts the custom split-menu toggle button into the Quick Settings menu
 *        at the exact grid index of the default Night Light button, while suppressing the stock toggle.
 */
export const NlsSystemIndicator = GObject.registerClass(
  class NlsSystemIndicator extends QuickSettings.SystemIndicator {
    /** @type {number} */
    _retryCount = 0;

    /**
     * Initialize indicator and register custom toggle item.
     * Stock toggle replacement must be started after `addExternalIndicator()` mounts the toggle.
     * @param {import('@girs/gnome-shell/extensions/extension').Extension | any} [extension] - Reference to main extension instance.
     */
    _init(extension) {
      super._init();
      this._extension = extension;

      this.quickToggle = new NlsQuickMenuToggle(extension);
      this.quickSettingsItems.push(this.quickToggle);

      /** @type {any} */
      this._stockNightLight = null;
      /** @type {any} */
      this._stockActor = null;
      /** @type {any} */
      this._stockParent = null;
      /** @type {boolean | null} */
      this._prevStockVisible = null;
      /** @type {boolean | null} */
      this._prevActorVisible = null;
      /** @type {number} */
      this._stockVisibleSignalId = 0;
      /** @type {number} */
      this._stockActorVisibleSignalId = 0;
      this._initId = 0;
      this._retryCount = 0;
    }

    /**
     * Refresh status label on the toggle when preference templates change.
     */
    updateStatus() {
      if (
        this.quickToggle &&
        typeof (/** @type {any} */ (this.quickToggle).updateStatus) ===
          'function'
      ) {
        /** @type {any} */ (this.quickToggle).updateStatus();
      }
    }

    /**
     * Perform a single non-retrying attempt to locate and replace the stock night light toggle.
     * @returns {boolean} true if successful, false if stock toggle is not yet available.
     */
    _attemptReplaceOnce() {
      const quickSettings = Main.panel.statusArea?.quickSettings;
      const stockNightLight = quickSettings?._nightLight;

      if (stockNightLight) {
        const stockActor = stockNightLight.quickSettingsItems?.[0];
        const stockParent = stockActor?.get_parent();

        if (stockActor && stockParent) {
          const children = stockParent.get_children();
          const stockIndex = children.indexOf(stockActor);

          if (stockIndex !== -1 && this.quickToggle) {
            this._stockNightLight = stockNightLight;
            this._stockActor = stockActor;
            this._stockParent = stockParent;

            this._prevStockVisible = stockNightLight.visible;
            this._prevActorVisible = stockActor.visible;

            stockNightLight.visible = false;
            stockActor.visible = false;

            if (typeof stockNightLight.connectObject === 'function') {
              stockNightLight.connectObject(
                'notify::visible',
                () => {
                  if (stockNightLight.visible) {
                    stockNightLight.visible = false;
                  }
                },
                this
              );
            } else {
              this._stockVisibleSignalId = stockNightLight.connect(
                'notify::visible',
                () => {
                  if (stockNightLight.visible) {
                    stockNightLight.visible = false;
                  }
                }
              );
            }

            if (typeof stockActor.connectObject === 'function') {
              stockActor.connectObject(
                'notify::visible',
                () => {
                  if (stockActor.visible) {
                    stockActor.visible = false;
                  }
                },
                this
              );
            } else {
              this._stockActorVisibleSignalId = stockActor.connect(
                'notify::visible',
                () => {
                  if (stockActor.visible) {
                    stockActor.visible = false;
                  }
                }
              );
            }

            const currentParent = this.quickToggle.get_parent();
            if (currentParent === stockParent) {
              stockParent.set_child_at_index(this.quickToggle, stockIndex);
            } else {
              if (currentParent) {
                currentParent.remove_child(this.quickToggle);
              }
              stockParent.insert_child_at_index(this.quickToggle, stockIndex);
            }

            return true;
          }
        }
      }

      return false;
    }

    /**
     * Locate and replace the stock night light toggle after this indicator has been mounted
     * via `addExternalIndicator()`, scheduling a single idle polling source (up to 50 idle cycles)
     * if the stock toggle is not yet available.
     * @returns {boolean} true if replaced immediately, false if deferred to idle polling.
     */
    startStockReplacement() {
      if (this._attemptReplaceOnce()) {
        return true;
      }

      if (!this._initId) {
        this._initId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          this._retryCount++;

          if (this._attemptReplaceOnce() || this._retryCount >= 50) {
            this._initId = 0;
            return GLib.SOURCE_REMOVE;
          }

          return GLib.SOURCE_CONTINUE;
        });
      }

      return false;
    }

    /**
     * Restore stock night light toggle visibility and position upon destruction.
     */
    destroy() {
      if (this._initId) {
        GLib.Source.remove(this._initId);
        this._initId = 0;
      }

      if (this._stockNightLight) {
        if (typeof this._stockNightLight.disconnectObject === 'function') {
          this._stockNightLight.disconnectObject(this);
        } else if (this._stockVisibleSignalId) {
          this._stockNightLight.disconnect(this._stockVisibleSignalId);
          this._stockVisibleSignalId = 0;
        }
      }

      if (this._stockActor) {
        if (typeof this._stockActor.disconnectObject === 'function') {
          this._stockActor.disconnectObject(this);
        } else if (this._stockActorVisibleSignalId) {
          this._stockActor.disconnect(this._stockActorVisibleSignalId);
          this._stockActorVisibleSignalId = 0;
        }
      }

      if (this._stockActor) {
        if (this._prevActorVisible !== null) {
          this._stockActor.visible = this._prevActorVisible;
        }
        if (typeof this._stockActor._sync === 'function') {
          this._stockActor._sync();
        }
      }

      if (this._stockNightLight) {
        if (this._prevStockVisible !== null) {
          this._stockNightLight.visible = this._prevStockVisible;
        }
        if (typeof this._stockNightLight._sync === 'function') {
          this._stockNightLight._sync();
        }
      }

      this._stockNightLight = null;
      this._stockActor = null;
      this._prevStockVisible = null;
      this._prevActorVisible = null;

      if (this._stockParent && this.quickToggle) {
        if (this.quickToggle.get_parent() === this._stockParent) {
          this._stockParent.remove_child(this.quickToggle);
        }
        this._stockParent = null;
      }

      this.quickSettingsItems.forEach((item) => item.destroy());
      this.quickToggle = null;
      this._extension = null;
      super.destroy();
    }
  }
);
