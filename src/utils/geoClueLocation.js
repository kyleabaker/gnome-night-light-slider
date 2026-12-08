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
import GLib from 'gi://GLib';

import { logger } from './logger.js';

const GeoClueManagerInterface = `
<node>
  <interface name="org.freedesktop.GeoClue2.Manager">
    <method name="GetClient">
      <arg type="o" name="client" direction="out"/>
    </method>
    <method name="DeleteClient">
      <arg type="o" name="client" direction="in"/>
    </method>
  </interface>
</node>`;

const GeoClueClientInterface = `
<node>
  <interface name="org.freedesktop.GeoClue2.Client">
    <method name="Start"/>
    <method name="Stop"/>
    <property name="Location" type="o" access="read"/>
  </interface>
</node>`;

const GeoClueLocationInterface = `
<node>
  <interface name="org.freedesktop.GeoClue2.Location">
    <property name="Latitude" type="d" access="read"/>
    <property name="Longitude" type="d" access="read"/>
  </interface>
</node>`;

const GEOCLUE_BUS_NAME = 'org.freedesktop.GeoClue2';
const GEOCLUE_MANAGER_PATH = '/org/freedesktop/GeoClue2/Manager';
const DBUS_TIMEOUT_MS = 5000;

const ManagerProxy = Gio.DBusProxy.makeProxyWrapper(GeoClueManagerInterface);
const ClientProxy = Gio.DBusProxy.makeProxyWrapper(GeoClueClientInterface);
const LocationProxy = Gio.DBusProxy.makeProxyWrapper(GeoClueLocationInterface);

/**
 * @typedef {object} GeoCoordinates
 * @property {number} lat - Geodetic latitude in decimal degrees [-90, 90].
 * @property {number} lon - Geodetic longitude in decimal degrees [-180, 180].
 */

/**
 * Asynchronously construct a Gio.DBusProxy wrapper instance without blocking the main loop.
 *
 * @param {any} ProxyClass
 * @param {Gio.DBusConnection} bus
 * @param {string} name
 * @param {string} objectPath
 * @param {Gio.Cancellable | null} cancellable
 * @returns {Promise<any>}
 */
function createProxyAsync(ProxyClass, bus, name, objectPath, cancellable) {
  return ProxyClass.newAsync(
    bus,
    name,
    objectPath,
    cancellable,
    Gio.DBusProxyFlags.NONE
  );
}

/**
 * Asynchronously invoke a D-Bus method with explicit timeout and cancellable support.
 *
 * @param {object} options
 * @param {Gio.DBusConnection} options.bus
 * @param {string} options.busName
 * @param {string} options.objectPath
 * @param {string} options.interfaceName
 * @param {string} options.methodName
 * @param {GLib.Variant | null} options.parameters
 * @param {number} [options.timeoutMsec=DBUS_TIMEOUT_MS]
 * @param {Gio.Cancellable | null} [options.cancellable=null]
 * @returns {Promise<GLib.Variant | null>}
 */
function dbusCallAsync({
  bus,
  busName,
  objectPath,
  interfaceName,
  methodName,
  parameters,
  timeoutMsec = DBUS_TIMEOUT_MS,
  cancellable = null,
}) {
  return new Promise((resolve, reject) => {
    bus.call(
      busName,
      objectPath,
      interfaceName,
      methodName,
      parameters,
      null,
      Gio.DBusCallFlags.NONE,
      timeoutMsec,
      cancellable,
      (conn, res) => {
        try {
          resolve(conn ? conn.call_finish(res) : null);
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

/**
 * Invoke a promisified D-Bus proxy method, forwarding `cancellable` when valid.
 *
 * @param {any} proxy
 * @param {string} methodName
 * @param {Gio.Cancellable | null} cancellable
 * @returns {Promise<any>}
 */
function callProxyMethod(proxy, methodName, cancellable) {
  return cancellable instanceof Gio.Cancellable
    ? proxy[methodName](cancellable)
    : proxy[methodName]();
}

/**
 * Validate geodetic coordinates against finite latitude and longitude bounds.
 *
 * @param {unknown} lat
 * @param {unknown} lon
 * @returns {GeoCoordinates | null}
 */
function parseValidCoordinates(lat, lon) {
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return null;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }
  return { lat, lon };
}

/**
 * Stop and delete a transient GeoClue2 client, ignoring errors if the service vanished.
 *
 * @param {any} manager
 * @param {any} client
 * @param {string | null} clientPath
 * @param {boolean} clientStarted
 * @returns {Promise<void>}
 */
async function cleanupGeoclueClient(
  manager,
  client,
  clientPath,
  clientStarted
) {
  if (client && clientStarted) {
    try {
      await client.StopAsync();
    } catch {
      // Ignore cleanup error if service vanished
    }
  }
  if (manager && clientPath) {
    try {
      await manager.DeleteClientAsync(clientPath);
    } catch {
      // Ignore cleanup error if client already removed
    }
  }
}

/**
 * Asynchronously query a one-shot latitude/longitude fix from `org.freedesktop.GeoClue2`
 * over the system D-Bus without blocking the GNOME Shell compositor main loop, ensuring
 * the transient GeoClue2 Client is stopped and deleted upon completion or cancellation.
 *
 * Callers MUST verify `night-light-enabled`, `night-light-schedule-automatic`, and
 * `org.gnome.system.location` (`enabled`) before invoking this function.
 *
 * @param {Gio.Cancellable | null} [cancellable=null] - Cancellable aborted on extension `disable()`.
 * @returns {Promise<GeoCoordinates | null>} Resolved finite coordinates, or `null` if unavailable/cancelled.
 */
export async function getGeoclueLocation(cancellable = null) {
  if (cancellable?.is_cancelled()) {
    return null;
  }

  /** @type {any} */
  let manager = null;
  /** @type {any} */
  let client = null;
  /** @type {string | null} */
  let clientPath = null;
  let clientStarted = false;

  try {
    manager = await createProxyAsync(
      ManagerProxy,
      Gio.DBus.system,
      GEOCLUE_BUS_NAME,
      GEOCLUE_MANAGER_PATH,
      cancellable
    );

    [clientPath] = await callProxyMethod(
      manager,
      'GetClientAsync',
      cancellable
    );

    if (!clientPath || cancellable?.is_cancelled()) {
      return null;
    }

    // Set DesktopId asynchronously BEFORE starting the client
    await dbusCallAsync({
      bus: Gio.DBus.system,
      busName: GEOCLUE_BUS_NAME,
      objectPath: clientPath,
      interfaceName: 'org.freedesktop.DBus.Properties',
      methodName: 'Set',
      parameters: new GLib.Variant('(ssv)', [
        'org.freedesktop.GeoClue2.Client',
        'DesktopId',
        new GLib.Variant('s', 'org.gnome.Shell'),
      ]),
      timeoutMsec: DBUS_TIMEOUT_MS,
      cancellable,
    });

    if (cancellable?.is_cancelled()) {
      return null;
    }

    client = await createProxyAsync(
      ClientProxy,
      Gio.DBus.system,
      GEOCLUE_BUS_NAME,
      clientPath,
      cancellable
    );

    // Start location updates safely now that DesktopId is set
    await callProxyMethod(client, 'StartAsync', cancellable);
    clientStarted = true;

    if (cancellable?.is_cancelled()) {
      return null;
    }

    const locationPath = client.Location;
    if (!locationPath || locationPath === '/') {
      return null;
    }

    // Read Latitude and Longitude from the Location object asynchronously
    const location = await createProxyAsync(
      LocationProxy,
      Gio.DBus.system,
      GEOCLUE_BUS_NAME,
      locationPath,
      cancellable
    );

    return parseValidCoordinates(location.Latitude, location.Longitude);
  } catch (e) {
    if (!cancellable?.is_cancelled()) {
      logger.error('GeoClue lookup failed:', e);
    }
    return null;
  } finally {
    await cleanupGeoclueClient(manager, client, clientPath, clientStarted);
  }
}
