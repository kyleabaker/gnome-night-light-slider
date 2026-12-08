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

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {
  COLOR_SCHEMA,
  NIGHT_LIGHT_ENABLED_KEY,
  NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY,
  NIGHT_LIGHT_SCHEDULE_FROM_KEY,
  NIGHT_LIGHT_SCHEDULE_TO_KEY,
  TEMPLATE_SETTING_KEYS,
} from '../settings/keys.js';
import { ColorSettings } from '../utils/colorSettings.js';
import { getTranslator } from '../utils/i18n.js';
import { NlsQuickSettingsItem } from './nlsQuickSettingsItem.js';

const ICON_NAME = 'night-light-symbolic';
const GEO_RETRY_MAX = 3;
const GEO_INITIAL_DELAY_SEC = 5;
const STATUS_REFRESH_INTERVAL_SEC = 30;

/** @type {readonly { label: string, seconds: number }[]} */
const PAUSE_OPTIONS = Object.freeze([
  { label: '5m', seconds: 300 },
  { label: '15m', seconds: 900 },
  { label: '30m', seconds: 1800 },
  { label: '1h', seconds: 3600 },
]);

/** @type {readonly string[]} */
const COLOR_STATUS_KEYS = Object.freeze([
  NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY,
  NIGHT_LIGHT_SCHEDULE_FROM_KEY,
  NIGHT_LIGHT_SCHEDULE_TO_KEY,
  NIGHT_LIGHT_ENABLED_KEY,
]);

/**
 * @class NlsQuickMenuToggle
 * @brief Quick settings menu split-toggle button with arrow expansion, temperature slider,
 *        gradient bar, schedule status, quick temporary pause buttons, and Display settings action.
 */
export const NlsQuickMenuToggle = GObject.registerClass(
  class NlsQuickMenuToggle extends QuickSettings.QuickMenuToggle {
    /** @type {(str: string) => string} */
    _ = (s) => s;

    /**
     * Initialize the split menu toggle item and construct the submenu container,
     * status message, pause section, temperature slider/gradient, separator, and settings action.
     *
     * @param {import('@girs/gnome-shell/extensions/extension').Extension | any} extension Reference to main extension instance.
     * @param {Gio.Settings | null} [extensionSettings] Shared extension GSettings instance.
     */
    _init(extension, extensionSettings = null) {
      const _ = getTranslator(extension);

      super._init({
        title: _('Night Light'),
        iconName: ICON_NAME,
        toggleMode: true,
      });

      this._ = _;
      this._extension = extension;
      /** @type {number | null} */
      this._timeoutId = null;
      /** @type {number | null} */
      this._pauseTimeoutId = null;
      /** @type {Gio.Cancellable | null} */
      this._locationCancellable = new Gio.Cancellable();
      /** @type {number | null} */
      this._locationRetryTimeoutId = null;
      /** @type {boolean} */
      this._locationLookupInProgress = false;
      /** @type {number} */
      this._pauseSecondsRemaining = 0;
      /** @type {boolean} */
      this._originalStateBeforePause = false;
      /** @type {St.Button | null} */
      this._activePauseButton = null;
      /** @type {Array<{ btn: St.Button, seconds: number }>} */
      this._pauseButtons = [];
      /** @type {St.Icon | null} */
      this._headerIcon = null;

      /** @type {Gio.Settings | null} */
      this._settings = new Gio.Settings({ schema_id: COLOR_SCHEMA });
      /** @type {Gio.Settings | null} */
      this._extensionSettings =
        extensionSettings ??
        (extension && typeof extension.getSettings === 'function'
          ? extension.getSettings()
          : null);

      this._settings.bind(
        NIGHT_LIGHT_ENABLED_KEY,
        this,
        'checked',
        Gio.SettingsBindFlags.DEFAULT
      );

      this.menu.setHeader(ICON_NAME, _('Night Light'));

      if (this.menu._headerIcon) {
        this._headerIcon = this.menu._headerIcon;
        this._headerIcon.reactive = true;
        this._headerIcon.set_track_hover(true);
        this._headerIcon.connectObject(
          'button-release-event',
          () => {
            if (!this._settings) return Clutter.EVENT_PROPAGATE;

            const current = this._settings.get_boolean(NIGHT_LIGHT_ENABLED_KEY);
            this._settings.set_boolean(NIGHT_LIGHT_ENABLED_KEY, !current);
            return Clutter.EVENT_STOP;
          },
          this
        );
      }

      this._sliderSection = new PopupMenu.PopupMenuSection();

      // Init color settings GeoClue Location cache only when Night Light, Automatic schedule, and Location Services are enabled
      if (ColorSettings.shouldQueryLocation(this._settings)) {
        void this._initLocationCache();
      }

      this._statusLabel = new St.Label({
        text: ColorSettings.getNightLightScheduleStatus(
          this._settings,
          this._extensionSettings,
          this._
        ),
        style_class: 'popup-menu-item-subtitle nls-status-lbl',
        x_align: Clutter.ActorAlign.START,
      });
      this._statusLabel.clutter_text.single_line_mode = true;
      this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

      this._nightLightSlider = new NlsQuickSettingsItem({
        extension,
        extensionSettings: this._extensionSettings,
        colorSettings: this._settings,
      });

      this._pauseHeaderLabel = new St.Label({
        text: _('Temporarily Pause'),
        style_class: 'popup-menu-item-subtitle nls-pause-header-lbl',
        x_align: Clutter.ActorAlign.START,
      });

      this._pauseBox = new St.BoxLayout({
        style_class: 'night-light-pause-box',
        x_align: Clutter.ActorAlign.CENTER,
        style: 'spacing: 6px; padding: 0px 16px 4px 16px;',
      });

      for (const opt of PAUSE_OPTIONS) {
        const btn = new St.Button({
          label: _(opt.label),
          style_class: 'button nls-pause-btn',
          can_focus: true,
          toggle_mode: true,
          x_align: Clutter.ActorAlign.CENTER,
          y_align: Clutter.ActorAlign.CENTER,
        });

        btn.connectObject(
          'clicked',
          () => {
            if (this._activePauseButton === btn) {
              this._cancelPause();
            } else {
              this._startPause(opt.seconds, btn);
            }
          },
          this
        );

        this._pauseBox.add_child(btn);
        this._pauseButtons.push({ btn, seconds: opt.seconds });
      }

      this._pauseCountdownLabel = new St.Label({
        text: '',
        style_class: 'popup-menu-item-subtitle nls-pause-countdown-lbl',
        x_align: Clutter.ActorAlign.START,
      });
      this._pauseCountdownLabel.hide();

      if (this._settings) {
        for (const key of COLOR_STATUS_KEYS) {
          this._settings.connectObject(
            `changed::${key}`,
            () => {
              if (
                key === NIGHT_LIGHT_ENABLED_KEY &&
                this._settings?.get_boolean(NIGHT_LIGHT_ENABLED_KEY) &&
                this._pauseTimeoutId
              ) {
                this._cancelPause(false);
                return;
              }
              if (
                (key === NIGHT_LIGHT_ENABLED_KEY ||
                  key === NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY) &&
                !ColorSettings.hasCachedLocation() &&
                !this._locationRetryTimeoutId &&
                !this._locationLookupInProgress &&
                ColorSettings.shouldQueryLocation(this._settings ?? null)
              ) {
                void this._initLocationCache();
              } else if (
                (key === NIGHT_LIGHT_ENABLED_KEY ||
                  key === NIGHT_LIGHT_SCHEDULE_AUTOMATIC_KEY) &&
                !ColorSettings.shouldQueryLocation(this._settings ?? null) &&
                this._locationRetryTimeoutId
              ) {
                GLib.Source.remove(this._locationRetryTimeoutId);
                this._locationRetryTimeoutId = null;
              }
              this.updateStatus();
            },
            this
          );
        }
      }

      // Listen for custom template preference updates
      if (this._extensionSettings) {
        for (const key of TEMPLATE_SETTING_KEYS) {
          this._extensionSettings.connectObject(
            `changed::${key}`,
            () => {
              this.updateStatus();
            },
            this
          );
        }
      }

      this._timeoutId = GLib.timeout_add_seconds(
        GLib.PRIORITY_DEFAULT,
        STATUS_REFRESH_INTERVAL_SEC,
        () => {
          if (!this._statusLabel || !this._settings) {
            this._timeoutId = null;
            return GLib.SOURCE_REMOVE;
          }
          this.updateStatus();
          return GLib.SOURCE_CONTINUE;
        }
      );

      this._sliderSection.actor.add_child(this._statusLabel);
      this._sliderSection.actor.add_child(this._nightLightSlider);
      this._sliderSection.actor.add_child(this._pauseHeaderLabel);
      this._sliderSection.actor.add_child(this._pauseBox);
      this._sliderSection.actor.add_child(this._pauseCountdownLabel);

      this.menu.addMenuItem(this._sliderSection);
      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      this._settingsAction = this.menu.addSettingsAction(
        _('Display Settings'),
        'gnome-display-panel.desktop'
      );
    }

    /**
     * Asynchronously populate GeoClue location cache with cancellable exponential backoff retries.
     *
     * @param {number} [retries=GEO_RETRY_MAX]
     * @param {number} [delaySec=GEO_INITIAL_DELAY_SEC]
     * @returns {Promise<void>}
     */
    async _initLocationCache(
      retries = GEO_RETRY_MAX,
      delaySec = GEO_INITIAL_DELAY_SEC
    ) {
      if (
        !this._locationCancellable ||
        this._locationCancellable.is_cancelled() ||
        !ColorSettings.shouldQueryLocation(this._settings ?? null)
      ) {
        return;
      }

      this._locationLookupInProgress = true;
      let success;
      try {
        success = await ColorSettings.updateLocationCache(() => {
          this.updateStatus();
        }, this._locationCancellable);
      } finally {
        this._locationLookupInProgress = false;
      }

      if (
        !success &&
        retries > 0 &&
        this._locationCancellable &&
        !this._locationCancellable.is_cancelled() &&
        ColorSettings.shouldQueryLocation(this._settings ?? null)
      ) {
        if (this._locationRetryTimeoutId) {
          GLib.Source.remove(this._locationRetryTimeoutId);
          this._locationRetryTimeoutId = null;
        }
        this._locationRetryTimeoutId = GLib.timeout_add_seconds(
          GLib.PRIORITY_DEFAULT,
          delaySec,
          () => {
            this._locationRetryTimeoutId = null;
            void this._initLocationCache(retries - 1, delaySec * 2);
            return GLib.SOURCE_REMOVE;
          }
        );
      }
    }

    /**
     * Refresh the schedule status label when not actively paused.
     */
    updateStatus() {
      if (this._statusLabel && this._settings && !this._pauseTimeoutId) {
        this._statusLabel.text = ColorSettings.getNightLightScheduleStatus(
          this._settings,
          this._extensionSettings,
          this._
        );
      }
    }

    /**
     * Start temporary pause countdown.
     *
     * @param {number} totalSeconds
     * @param {St.Button} selectedBtn
     */
    _startPause(totalSeconds, selectedBtn) {
      const wasAlreadyPaused = this._pauseTimeoutId !== null;
      if (this._pauseTimeoutId) {
        GLib.Source.remove(this._pauseTimeoutId);
        this._pauseTimeoutId = null;
      }

      if (!wasAlreadyPaused) {
        this._originalStateBeforePause =
          this._settings?.get_boolean(NIGHT_LIGHT_ENABLED_KEY) || false;
      }
      this._settings?.set_boolean(NIGHT_LIGHT_ENABLED_KEY, false);

      this._pauseButtons?.forEach((item) => {
        item.btn.checked = item.btn === selectedBtn;
      });
      this._activePauseButton = selectedBtn;
      this._pauseSecondsRemaining = totalSeconds;

      this._updatePauseCountdownText();
      this._pauseCountdownLabel?.show();

      this._pauseTimeoutId = GLib.timeout_add_seconds(
        GLib.PRIORITY_DEFAULT,
        1,
        () => {
          this._pauseSecondsRemaining = (this._pauseSecondsRemaining ?? 0) - 1;
          if (this._pauseSecondsRemaining <= 0) {
            this._pauseTimeoutId = null;
            this._cancelPause();
            return GLib.SOURCE_REMOVE;
          }
          this._updatePauseCountdownText();
          return GLib.SOURCE_CONTINUE;
        }
      );
    }

    /**
     * Update pause countdown text display with clean professional wording.
     */
    _updatePauseCountdownText() {
      const remaining = this._pauseSecondsRemaining ?? 0;
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      const timeStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

      if (this._pauseCountdownLabel) {
        const template = this._('Paused • Resuming normal state in %s');
        this._pauseCountdownLabel.text = template.replace('%s', timeStr);
      }
    }

    /**
     * Cancel pause and optionally restore original state.
     *
     * @param {boolean} [restoreOriginal=true]
     */
    _cancelPause(restoreOriginal = true) {
      if (this._pauseTimeoutId) {
        GLib.Source.remove(this._pauseTimeoutId);
        this._pauseTimeoutId = null;
      }

      if (restoreOriginal) {
        this._settings?.set_boolean(
          NIGHT_LIGHT_ENABLED_KEY,
          this._originalStateBeforePause || false
        );
      }

      this._pauseButtons?.forEach((item) => {
        item.btn.checked = false;
      });
      this._activePauseButton = null;
      this._pauseCountdownLabel?.hide();

      this.updateStatus();
    }

    /**
     * Clean up bindings, popup menus, sections, timers, and GSettings references.
     */
    destroy() {
      if (this._locationCancellable) {
        this._locationCancellable.cancel();
        this._locationCancellable = null;
      }

      if (this._locationRetryTimeoutId) {
        GLib.Source.remove(this._locationRetryTimeoutId);
        this._locationRetryTimeoutId = null;
      }

      const wasPaused = Boolean(this._pauseTimeoutId);
      if (this._pauseTimeoutId) {
        GLib.Source.remove(this._pauseTimeoutId);
        this._pauseTimeoutId = null;
      }

      if (this._timeoutId) {
        GLib.Source.remove(this._timeoutId);
        this._timeoutId = null;
      }

      if (this.menu) {
        this.menu.close();
      }

      Gio.Settings.unbind(this, 'checked');

      if (this._headerIcon) {
        this._headerIcon.disconnectObject(this);
        this._headerIcon = null;
      }

      this._pauseButtons?.forEach((item) => {
        item.btn.disconnectObject(this);
      });
      this._pauseButtons = [];
      this._activePauseButton = null;

      this._settings?.disconnectObject(this);
      this._extensionSettings?.disconnectObject(this);

      if (wasPaused) {
        this._settings?.set_boolean(
          NIGHT_LIGHT_ENABLED_KEY,
          this._originalStateBeforePause || false
        );
      }

      if (this._statusLabel) {
        this._statusLabel.destroy();
        this._statusLabel = null;
      }

      if (this._pauseHeaderLabel) {
        this._pauseHeaderLabel.destroy();
        this._pauseHeaderLabel = null;
      }

      if (this._pauseBox) {
        this._pauseBox.destroy();
        this._pauseBox = null;
      }

      if (this._pauseCountdownLabel) {
        this._pauseCountdownLabel.destroy();
        this._pauseCountdownLabel = null;
      }

      if (this._nightLightSlider) {
        this._nightLightSlider.destroy();
        this._nightLightSlider = null;
      }

      if (this._sliderSection) {
        this._sliderSection.destroy();
        this._sliderSection = null;
      }

      this._settingsAction = null;
      this._settings = null;
      this._extensionSettings = null;
      this._extension = null;

      super.destroy();
    }
  }
);
