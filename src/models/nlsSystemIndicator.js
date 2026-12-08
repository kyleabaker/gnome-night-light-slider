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

const MAX_REPLACE_RETRIES = 50;

/**
 * Hide a stock indicator or actor and keep it hidden whenever `notify::visible` flips true.
 * Uses `connectObject` when available, otherwise falls back to `.connect()` and returns the signal ID.
 *
 * @param {any} target
 * @param {object} owner
 * @returns {number} Fallback signal ID, or `0` when bound via `connectObject`.
 */
function suppressVisibility(target, owner) {
  target.visible = false;
  const onVisibleChanged = () => {
    if (target.visible) {
      target.visible = false;
    }
  };
  if (typeof target.connectObject === 'function') {
    target.connectObject('notify::visible', onVisibleChanged, owner);
    return 0;
  }
  return target.connect('notify::visible', onVisibleChanged);
}

/**
 * Disconnect visibility-suppression signal handlers from a stock indicator or actor.
 *
 * @param {any} target
 * @param {number} signalId
 * @param {object} owner
 */
function disconnectVisibility(target, signalId, owner) {
  if (!target) {
    return;
  }
  if (typeof target.disconnectObject === 'function') {
    target.disconnectObject(owner);
  } else if (signalId) {
    target.disconnect(signalId);
  }
}

/**
 * Restore prior visibility on a stock indicator or actor and call `_sync()` if present.
 *
 * @param {any} target
 * @param {boolean | null | undefined} prevVisible
 */
function restoreVisibility(target, prevVisible) {
  if (!target) {
    return;
  }
  if (prevVisible !== null && prevVisible !== undefined) {
    target.visible = prevVisible;
  }
  if (typeof target._sync === 'function') {
    target._sync();
  }
}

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
     * @param {import('gi://Gio').default.Settings | null} [extensionSettings] - Shared extension GSettings instance.
     */
    _init(extension, extensionSettings = null) {
      super._init();
      this._extension = extension;

      this.quickToggle = new NlsQuickMenuToggle(extension, extensionSettings);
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
     * Place `this.quickToggle` into `stockParent` at `stockIndex`, detaching from any prior parent.
     *
     * @param {any} stockParent
     * @param {number} stockIndex
     */
    _mountToggleAt(stockParent, stockIndex) {
      if (!this.quickToggle) {
        return;
      }
      const currentParent = this.quickToggle.get_parent();
      if (currentParent === stockParent) {
        stockParent.set_child_at_index(this.quickToggle, stockIndex);
        return;
      }
      if (currentParent) {
        currentParent.remove_child(this.quickToggle);
      }
      stockParent.insert_child_at_index(this.quickToggle, stockIndex);
    }

    /**
     * Perform a single non-retrying attempt to locate and replace the stock night light toggle.
     * @returns {boolean} true if successful, false if stock toggle is not yet available.
     */
    _attemptReplaceOnce() {
      const quickSettings = Main.panel.statusArea?.quickSettings;
      const stockNightLight = quickSettings?._nightLight;
      const stockActor = stockNightLight?.quickSettingsItems?.[0];
      const stockParent = stockActor?.get_parent();

      if (
        !stockNightLight ||
        !stockActor ||
        !stockParent ||
        !this.quickToggle
      ) {
        return false;
      }

      const stockIndex = stockParent.get_children().indexOf(stockActor);
      if (stockIndex === -1) {
        return false;
      }

      this._stockNightLight = stockNightLight;
      this._stockActor = stockActor;
      this._stockParent = stockParent;

      this._prevStockVisible = stockNightLight.visible;
      this._prevActorVisible = stockActor.visible;

      this._stockVisibleSignalId = suppressVisibility(stockNightLight, this);
      this._stockActorVisibleSignalId = suppressVisibility(stockActor, this);

      this._mountToggleAt(stockParent, stockIndex);
      return true;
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

          if (
            this._attemptReplaceOnce() ||
            this._retryCount >= MAX_REPLACE_RETRIES
          ) {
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

      disconnectVisibility(
        this._stockNightLight,
        this._stockVisibleSignalId ?? 0,
        this
      );
      this._stockVisibleSignalId = 0;

      disconnectVisibility(
        this._stockActor,
        this._stockActorVisibleSignalId ?? 0,
        this
      );
      this._stockActorVisibleSignalId = 0;

      restoreVisibility(this._stockActor, this._prevActorVisible);
      restoreVisibility(this._stockNightLight, this._prevStockVisible);

      this._stockNightLight = null;
      this._stockActor = null;
      this._prevStockVisible = null;
      this._prevActorVisible = null;

      if (
        this._stockParent &&
        this.quickToggle &&
        this.quickToggle.get_parent() === this._stockParent
      ) {
        this._stockParent.remove_child(this.quickToggle);
      }
      this._stockParent = null;

      this.quickSettingsItems.forEach((item) => item.destroy());
      this.quickSettingsItems.splice(0);
      this.quickToggle = null;
      this._extension = null;
      super.destroy();
    }
  }
);
