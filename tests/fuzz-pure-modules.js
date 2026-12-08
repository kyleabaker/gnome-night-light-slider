#!/usr/bin/env -S gjs -m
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
import System from 'system';

import {
  ALL_EXTENSION_SETTING_KEYS,
  TEMPLATE_SETTING_KEYS,
} from '../src/settings/keys.js';
import { calculateSunTimes } from '../src/utils/sunCalculator.js';
import { Temperature } from '../src/utils/temperature.js';
import { ColorSettings } from '../src/utils/colorSettings.js';
import { getTranslator } from '../src/utils/i18n.js';

/** Deterministic xorshift32 PRNG for reproducible CI fuzzing. */
class Rng {
  /**
   * @param {number} [seed=0x5eedcafe]
   */
  constructor(seed = 0x5eedcafe) {
    this.state = seed >>> 0;
  }

  /** @returns {number} */
  nextUint32() {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state;
  }

  /**
   * @param {number} [min=0]
   * @param {number} [max=1]
   * @returns {number}
   */
  nextFloat(min = 0, max = 1) {
    return min + (this.nextUint32() / 0xffffffff) * (max - min);
  }

  /**
   * @template T
   * @param {T[]} arr
   * @returns {T}
   */
  pick(arr) {
    return arr[this.nextUint32() % arr.length];
  }
}

const rng = new Rng(20261129);
let failures = 0;

/**
 * @param {boolean} condition
 * @param {string} msg
 */
function check(condition, msg) {
  if (!condition) {
    failures++;
    console.error(`[FUZZ FAIL] ${msg}`);
  }
}

// 1. Fuzz calculateSunTimes across polar, IDL, equinox, and hostile types
/** @type {any[]} */
const edgeNums = [
  0,
  -0,
  90,
  -90,
  66.56,
  -66.56,
  67.3,
  74.3,
  180,
  -180,
  179.999,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  null,
  undefined,
  '90',
  {},
];

for (let i = 0; i < 5000; i++) {
  const lat = i < 500 ? rng.pick(edgeNums) : rng.nextFloat(-120, 120);
  const lon = i < 500 ? rng.pick(edgeNums) : rng.nextFloat(-240, 240);
  const ts = i % 20 === 0 ? Number.NaN : rng.nextFloat(-8.64e12, 8.64e12);
  const res = calculateSunTimes(lat, lon, new Date(ts));

  check(
    Number.isFinite(res.sunrise) && res.sunrise >= 0 && res.sunrise <= 24,
    `calculateSunTimes sunrise out of [0,24]: ${res.sunrise} for lat=${String(lat)}, lon=${String(lon)}, ts=${ts}`
  );
  check(
    Number.isFinite(res.sunset) && res.sunset >= 0 && res.sunset <= 24,
    `calculateSunTimes sunset out of [0,24]: ${res.sunset} for lat=${String(lat)}, lon=${String(lon)}, ts=${ts}`
  );
}

// Targeted solar edge assertions (high-latitude IDL Nov 3, Polar Day, exact poles)
const idlSun = calculateSunTimes(74.3, 180, new Date('2026-11-03T12:00:00Z'));
check(
  Number.isFinite(idlSun.sunrise) &&
    idlSun.sunrise >= 0 &&
    idlSun.sunrise <= 24 &&
    Number.isFinite(idlSun.sunset) &&
    idlSun.sunset >= 0 &&
    idlSun.sunset <= 24,
  `IDL Nov 3 sun times out of [0,24]: ${JSON.stringify(idlSun)}`
);

const polarDay = calculateSunTimes(80, 0, new Date('2026-06-21T12:00:00Z'));
check(
  polarDay.sunrise === 0.0 && polarDay.sunset === 24.0,
  `Expected polar day {0, 24}, got ${JSON.stringify(polarDay)}`
);

// 2. Fuzz & property-test Temperature.normalize / denormalize across uint32 & hostile floats
const tempInputs = [
  0,
  1,
  1000,
  1699,
  1700,
  2700,
  4700,
  4701,
  6500,
  10000,
  0xffffffff,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -500,
];

for (let i = 0; i < 2000; i++) {
  const t = i < tempInputs.length ? tempInputs[i] : rng.nextUint32();
  for (const inv of [false, true]) {
    const norm = Temperature.normalize(t, inv);
    check(
      Number.isFinite(norm) && norm >= 0 && norm <= 1,
      `Temperature.normalize(${t}, ${inv}) escaped [0,1]: ${norm}`
    );
    const denorm = Temperature.denormalize(norm, inv);
    check(
      Number.isInteger(denorm) && denorm >= 1700 && denorm <= 4700,
      `Temperature.denormalize(${norm}, ${inv}) escaped [1700,4700]: ${denorm}`
    );
  }
}

// Verify hostile denormalize inputs directly
for (const badVal of [
  -100,
  -0.01,
  1.01,
  1e9,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
]) {
  for (const inv of [false, true]) {
    const denorm = Temperature.denormalize(badVal, inv);
    check(
      Number.isInteger(denorm) && denorm >= 1700 && denorm <= 4700,
      `Temperature.denormalize(${badVal}, ${inv}) escaped [1700,4700]: ${denorm}`
    );
  }
}

// Verify canonical orientation & schema contract (matches GNOME Settings Night Light):
// Lower Kelvin = higher redshift: 4700K (MAX_TEMP) = 0% / no redshift, 1700K (MIN_TEMP) = 100% / full redshift.
// Default (inverted=false): left(0)=4700K (no redshift / cool), right(1)=1700K (full redshift / warm)
// Inverted (inverted=true): left(0)=1700K (full redshift / warm), right(1)=4700K (no redshift / cool)
check(
  Temperature.normalize(4700, false) === 0 &&
    Temperature.normalize(1700, false) === 1 &&
    Temperature.denormalize(0, false) === 4700 &&
    Temperature.denormalize(1, false) === 1700 &&
    Temperature.normalize(4700) === 0 &&
    Temperature.normalize(1700) === 1 &&
    Temperature.denormalize(0) === 4700 &&
    Temperature.denormalize(1) === 1700 &&
    Temperature.normalize(3200, false) === 0.5 &&
    Temperature.normalize(2700, false) > 0.5 &&
    Temperature.normalize(3700, false) < 0.5 &&
    Temperature.normalize(6500, false) === 0 &&
    Temperature.normalize(1000, false) === 1,
  'Default (non-inverted) Temperature direction mismatch (expected left=4700K/no redshift, right=1700K/full redshift)'
);
check(
  Temperature.normalize(1700, true) === 0 &&
    Temperature.normalize(4700, true) === 1 &&
    Temperature.denormalize(0, true) === 1700 &&
    Temperature.denormalize(1, true) === 4700 &&
    Temperature.normalize(3200, true) === 0.5 &&
    Temperature.normalize(2700, true) < 0.5 &&
    Temperature.normalize(3700, true) > 0.5 &&
    Temperature.normalize(6500, true) === 1 &&
    Temperature.normalize(1000, true) === 0,
  'Inverted Temperature direction mismatch (expected left=1700K/full redshift, right=4700K/no redshift)'
);

// Round-trip, strict monotonicity, and mirror symmetry across all valid integer Kelvin values [1700, 4700]
for (const inv of [false, true]) {
  // As Kelvin increases (1700K full redshift -> 4700K no redshift):
  // - Default (inv=false): slider position strictly decreases (1 -> 0, right to left)
  // - Inverted (inv=true): slider position strictly increases (0 -> 1, left to right)
  let prevNorm = inv ? -1 : 2;
  for (let kelvin = 1700; kelvin <= 4700; kelvin++) {
    const norm = Temperature.normalize(kelvin, inv);
    const roundTrip = Temperature.denormalize(norm, inv);
    check(
      roundTrip === kelvin,
      `Round-trip drift for ${kelvin}K (inverted=${inv}): got ${roundTrip}K`
    );
    check(
      inv ? norm > prevNorm : norm < prevNorm,
      `Monotonicity violation at ${kelvin}K (inverted=${inv}): ${norm} vs ${prevNorm}`
    );
    if (!inv) {
      const invNorm = Temperature.normalize(kelvin, true);
      check(
        Math.abs(norm + invNorm - 1) < 1e-12,
        `Inversion symmetry violation at ${kelvin}K: ${norm} + ${invNorm} !== 1`
      );
    }
    prevNorm = norm;
  }
}

// 3. Fuzz ColorSettings.getNightLightScheduleStatus with hostile mock GSettings
const hostileTemplates = [
  '',
  '   ',
  '{__proto__}',
  '{constructor}',
  '{toString}',
  '{time}',
  '{time}'.repeat(1000),
  'Line1\nLine2\r\n'.repeat(500),
  '\0\uD800\u202E{time}',
];
const hostileHours = [
  0,
  6,
  18,
  24,
  -100,
  48.5,
  18.0001,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  1e308,
];

for (let i = 0; i < 1000; i++) {
  const enabled = rng.pick([true, false]);
  const automatic = rng.pick([true, false]);
  const fromHr = rng.pick(hostileHours);
  const toHr = rng.pick(hostileHours);
  const tpl = rng.pick(hostileTemplates);

  const mockColorSettings = {
    /** @param {string} k */
    get_boolean: (k) => (k === 'night-light-enabled' ? enabled : automatic),
    /** @param {string} k */
    get_double: (k) => (k === 'night-light-schedule-from' ? fromHr : toHr),
  };
  const mockExtSettings = {
    settings_schema: { has_key: () => true },
    get_string: () => tpl,
  };

  const out = ColorSettings.getNightLightScheduleStatus(
    /** @type {any} */ (mockColorSettings),
    /** @type {any} */ (mockExtSettings)
  );
  check(typeof out === 'string', `Output not string: ${typeof out}`);
  check(
    !out.includes('NaN'),
    `Output contains NaN: "${out}" (from=${fromHr}, to=${toHr})`
  );
  check(!out.includes('Infinity'), `Output contains Infinity: "${out}"`);
  check(
    !/-\d+m/.test(out),
    `Output contains negative minutes: "${out}" (from=${fromHr}, to=${toHr})`
  );
  check(
    !/[\r\n\0]/.test(out),
    `Output contains raw control/newline characters: ${JSON.stringify(out)}`
  );
  check(out.length <= 512, `Output exceeded safe length bound: ${out.length}`);
  check(
    !out.includes('[object Object]') && !out.includes('function '),
    `Output leaked prototype property: "${out}"`
  );
}

// Verify master night-light-enabled === false always yields inactive fallback
for (const automatic of [true, false]) {
  const disabledColorSettings = {
    /** @param {string} k */
    get_boolean: (k) => (k === 'night-light-enabled' ? false : automatic),
    /** @param {string} k */
    get_double: (k) => (k === 'night-light-schedule-from' ? 18.0 : 6.0),
  };
  const disabledOut = ColorSettings.getNightLightScheduleStatus(
    /** @type {any} */ (disabledColorSettings),
    null
  );
  check(
    disabledOut === 'Night Light inactive',
    `Expected 'Night Light inactive' when disabled (automatic=${automatic}), got "${disabledOut}"`
  );
}

// Verify shared keys module and i18n translator helper
check(
  TEMPLATE_SETTING_KEYS.length === 4 &&
    ALL_EXTENSION_SETTING_KEYS.length === 6 &&
    Object.isFrozen(TEMPLATE_SETTING_KEYS) &&
    Object.isFrozen(ALL_EXTENSION_SETTING_KEYS),
  'Shared settings key constants mismatch or not frozen'
);

const fallbackTr = getTranslator(null);
check(
  fallbackTr('Night Light') === 'Night Light',
  'Fallback translator failed'
);
const customTr = getTranslator({ gettext: (s) => `[tr:${s}]` });
check(
  customTr('Night Light') === '[tr:Night Light]',
  'Bound translator failed'
);

// Verify manual override (identical / 24h-equivalent custom schedule bounds)
for (const [fromHr, toHr] of [
  [12.0, 12.0],
  [0.0, 24.0],
  [23.9999, 0.0],
]) {
  const manualOut = ColorSettings.getNightLightScheduleStatus(
    /** @type {any} */ ({
      /** @param {string} k */
      get_boolean: (k) => k === 'night-light-enabled',
      /** @param {string} k */
      get_double: (k) => (k === 'night-light-schedule-from' ? fromHr : toHr),
    }),
    null
  );
  check(
    manualOut === 'Active (Manual override)',
    `Expected manual override for (${fromHr}, ${toHr}), got "${manualOut}"`
  );
}

// Verify fallback when GSettings reads throw
const throwingDoubleOut = ColorSettings.getNightLightScheduleStatus(
  /** @type {any} */ ({
    /** @param {string} k */
    get_boolean: (k) => k === 'night-light-enabled',
    get_double: () => {
      throw new Error('simulated read failure');
    },
  }),
  null
);
check(
  /^Turns (on|off) in (\d+h )?\d+m$/.test(throwingDoubleOut),
  `Expected default custom schedule on get_double failure, got "${throwingDoubleOut}"`
);

const throwingBoolOut = ColorSettings.getNightLightScheduleStatus(
  /** @type {any} */ ({
    /** @param {string} k */
    get_boolean: (k) => {
      if (k === 'night-light-enabled') return true;
      throw new Error('simulated failure');
    },
    get_double: () => 18.0,
  }),
  null
);
check(
  throwingBoolOut === 'Night Light active',
  `Expected active fallback on get_boolean failure, got "${throwingBoolOut}"`
);

// Verify ColorSettings respects translate callback on default/fallback templates
const trDisabledOut = ColorSettings.getNightLightScheduleStatus(
  /** @type {any} */ ({
    get_boolean: () => false,
    get_double: () => 18.0,
  }),
  null,
  customTr
);
check(
  trDisabledOut === '[tr:Night Light inactive]',
  `Expected translated fallback, got "${trDisabledOut}"`
);

ColorSettings.clearLocationCache();
check(
  !ColorSettings.hasCachedLocation(),
  'Expected clearLocationCache() to reset cached location'
);

if (failures > 0) {
  console.error(`Fuzz suite uncovered ${failures} invariant violations.`);
  System.exit(1);
}

console.log('All fuzz and property invariants passed.');
GLib.idle_add(GLib.PRIORITY_DEFAULT, () => GLib.SOURCE_REMOVE);
