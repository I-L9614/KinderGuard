import { israelParts } from './israelTime.js';

// Shabbat times for Jerusalem (all users are in Israel), computed from the
// actual solar cycle, never fixed clock hours: candle lighting is 40 minutes
// before sunset (the Jerusalem custom), and Shabbat ends 42 minutes after
// Saturday's sunset (the standard fixed-minute nightfall). Both drift with
// the seasons: in winter Shabbat starts around 15:50 Israel time, in summer
// around 18:40.
//
// Scope: Shabbat and full Yom Tov days (Israel calendar). Chol hamoed and
// fast days are not blocked.

const JERUSALEM = { lat: 31.7683, lng: 35.2137 };
const CANDLE_LIGHTING_MINUTES = 40;
const HAVDALAH_MINUTES = 42;

// --- Hebrew calendar (self-contained, no dependencies, works offline) ---
// Months: 1=Nisan 2=Iyar 3=Sivan 4=Tamuz 5=Av 6=Elul 7=Tishrei 8=Cheshvan
// 9=Kislev 10=Tevet 11=Shvat 12=Adar (Adar I in a leap year) 13=Adar II.

const isLeapYear = (y) => ((7 * y + 1) % 19) < 7;

// Days from the Hebrew epoch to 1 Tishrei of year y (molad + postponements).
const calendarElapsedDays = (y) => {
  const months = 235 * Math.floor((y - 1) / 19) + 12 * ((y - 1) % 19) + Math.floor((7 * ((y - 1) % 19) + 1) / 19);
  const parts = 204 + 793 * (months % 1080);
  const hours = 5 + 12 * months + 793 * Math.floor(months / 1080) + Math.floor(parts / 1080);
  const day = 1 + 29 * months + Math.floor(hours / 24);
  const remainder = 1080 * (hours % 24) + (parts % 1080);
  let rosh = day;
  if (remainder >= 19440 // molad zaken
    || (day % 7 === 2 && remainder >= 9924 && !isLeapYear(y)) // GaTRaD
    || (day % 7 === 1 && remainder >= 16789 && isLeapYear(y - 1))) { // BeTuTaKPaT
    rosh += 1;
  }
  if ([0, 3, 5].includes(rosh % 7)) rosh += 1; // lo ADU rosh
  return rosh;
};

const daysInYear = (y) => calendarElapsedDays(y + 1) - calendarElapsedDays(y);

const daysInMonth = (y, m) => {
  if (m === 8) return daysInYear(y) % 10 === 5 ? 30 : 29; // Cheshvan
  if (m === 9) return daysInYear(y) % 10 === 3 ? 29 : 30; // Kislev
  if (m === 12) return isLeapYear(y) ? 30 : 29; // Adar / Adar I
  if (m === 13) return 29; // Adar II
  return [1, 3, 5, 7, 11].includes(m) ? 30 : 29;
};

const monthsFromTishrei = (y) => (isLeapYear(y)
  ? [7, 8, 9, 10, 11, 12, 13, 1, 2, 3, 4, 5, 6]
  : [7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6]);

// JDN conversions (Fliegel-Van Flandern). Math.trunc, not Math.floor: the
// formula's (m-14)/12 division truncates toward zero.
const gregorianToJdn = (y, m, d) => {
  const a = Math.trunc((m - 14) / 12);
  return Math.floor((1461 * (y + 4800 + a)) / 4)
    + Math.floor((367 * (m - 2 - 12 * a)) / 12)
    - Math.floor((3 * Math.floor((y + 4900 + a) / 100)) / 4) + d - 32075;
};

const jdnToGregorian = (j) => {
  let l = j + 68569;
  const n = Math.floor((4 * l) / 146097);
  l -= Math.floor((146097 * n + 3) / 4);
  const i = Math.floor((4000 * (l + 1)) / 1461001);
  l -= Math.floor((1461 * i) / 4) - 31;
  const k = Math.floor((80 * l) / 2447);
  const day = l - Math.floor((2447 * k) / 80);
  l = Math.floor(k / 11);
  return { year: 100 * (n - 49) + i + l, month: k + 2 - 12 * l, day };
};

// Calibrated so 1 Tishrei 5787 = 2026-09-12 (verified against Hebcal, along
// with Yom Kippur 2024-10-12 and Pesach 2024-04-23).
const HEBREW_EPOCH_ADJ = 347997;

// Hebrew date for a calendar day given as its UTC-midnight Date.
export const hebrewDate = (utcDay) => {
  const jdn = gregorianToJdn(utcDay.getUTCFullYear(), utcDay.getUTCMonth() + 1, utcDay.getUTCDate());
  const abs = jdn - HEBREW_EPOCH_ADJ;
  let year = Math.round(abs / 365.25);
  while (abs >= calendarElapsedDays(year + 1)) year += 1;
  while (abs < calendarElapsedDays(year)) year -= 1;
  let remaining = abs - calendarElapsedDays(year); // 0-based days since 1 Tishrei
  for (const m of monthsFromTishrei(year)) {
    const dim = daysInMonth(year, m);
    if (remaining < dim) return { year, month: m, day: remaining + 1 };
    remaining -= dim;
  }
  return { year, month: 6, day: 29 }; // unreachable for valid input
};

// Full Yom Tov days in Israel (chol hamoed is not blocked): Rosh Hashanah
// (both days), Yom Kippur, Sukkot day 1, Shmini Atzeret/Simchat Torah,
// Pesach days 1 and 7, Shavuot.
const YOM_TOV = new Set(['7,1', '7,2', '7,10', '7,15', '7,22', '1,15', '1,21', '3,6']);
export const isYomTovDate = (utcDay) => {
  const h = hebrewDate(utcDay);
  return YOM_TOV.has(`${h.month},${h.day}`);
};

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

// US Naval Observatory almanac approximation: sunset in UTC hours for a
// calendar day at a coordinate. Accurate to about a minute.
const sunsetUtcHours = (year, month, day, lat, lng) => {
  const dayOfYear = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86400000) + 1;
  const lngHour = lng / 15;
  const t = dayOfYear + (18 - lngHour) / 24; // approximate sunset time
  const meanAnomaly = 0.9856 * t - 3.289;
  let trueLong = (meanAnomaly + 1.916 * Math.sin(meanAnomaly * D2R) + 0.02 * Math.sin(2 * meanAnomaly * D2R) + 282.634) % 360;
  if (trueLong < 0) trueLong += 360;
  let rightAscension = R2D * Math.atan(0.91764 * Math.tan(trueLong * D2R));
  rightAscension = ((rightAscension % 360) + 360) % 360;
  // Move the right ascension into the same quadrant as the true longitude.
  rightAscension += Math.floor(trueLong / 90) * 90 - Math.floor(rightAscension / 90) * 90;
  rightAscension /= 15;
  const sinDec = 0.39782 * Math.sin(trueLong * D2R);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(90.833 * D2R) - sinDec * Math.sin(lat * D2R)) / (cosDec * Math.cos(lat * D2R));
  const hourAngle = (R2D * Math.acos(cosH)) / 15; // sunset hour angle
  const localMean = hourAngle + rightAscension - 0.06571 * t - 6.622;
  const utc = localMean - lngHour;
  return ((utc % 24) + 24) % 24;
};

// Real instant of sunset on an Israel calendar date (the date is given by
// its UTC-midnight Date, the codebase convention for calendar days).
const sunsetInstant = (utcDay) => {
  const hours = sunsetUtcHours(utcDay.getUTCFullYear(), utcDay.getUTCMonth() + 1, utcDay.getUTCDate(), JERUSALEM.lat, JERUSALEM.lng);
  return new Date(utcDay.getTime() + hours * 3600000);
};

// The Shabbat window containing `now`: from Friday's candle lighting to
// Saturday's havdalah (both real instants, DST-safe because the sunset is
// computed for the actual day).
export const shabbatWindow = (now = new Date()) => {
  const { year, month, day } = israelParts(now);
  const todayUtc = new Date(Date.UTC(year, month - 1, day));
  const weekday = todayUtc.getUTCDay(); // 0 = Sunday .. 6 = Saturday
  const friday = new Date(todayUtc);
  friday.setUTCDate(friday.getUTCDate() - ((weekday + 2) % 7));
  const saturday = new Date(friday);
  saturday.setUTCDate(saturday.getUTCDate() + 1);
  return {
    start: new Date(sunsetInstant(friday).getTime() - CANDLE_LIGHTING_MINUTES * 60000),
    end: new Date(sunsetInstant(saturday).getTime() + HAVDALAH_MINUTES * 60000),
  };
};

export const isShabbat = (now = new Date()) => {
  const { start, end } = shabbatWindow(now);
  return now >= start && now < end;
};

// The no-push window covering `now`: Shabbat and full Yom Tov days (Israel
// calendar), merged when adjacent (e.g. Rosh Hashanah Friday + Shabbat is one
// continuous block). Entry is candle lighting (sunset - 40 minutes) on the
// eve; exit is nightfall (sunset + 42 minutes) after the last holy day.
// Returns { start, end } while blocked, null otherwise.
export const blockedWindow = (now = new Date()) => {
  const { year, month, day } = israelParts(now);
  const todayUtc = Date.UTC(year, month - 1, day);
  const info = (utcDay) => {
    const d = new Date(utcDay);
    const yomTov = isYomTovDate(d);
    return { holy: d.getUTCDay() === 6 || yomTov, friday: d.getUTCDay() === 5, yomTov };
  };
  let start = null;
  // A Shabbat plus the longest holiday run spans 4 days; the scan covers the
  // whole window around any point inside it.
  for (let i = -4; i <= 4; i += 1) {
    const d = todayUtc + i * 86400000;
    const cur = info(d);
    const next = info(d + 86400000);
    if (start === null && !cur.holy && (cur.friday || next.yomTov)) {
      start = new Date(sunsetInstant(new Date(d)).getTime() - CANDLE_LIGHTING_MINUTES * 60000);
    }
    if (start !== null && cur.holy && !next.holy) {
      const end = new Date(sunsetInstant(new Date(d)).getTime() + HAVDALAH_MINUTES * 60000);
      if (now >= start && now < end) return { start, end };
      start = null;
    }
  }
  return null;
};

export const isPushBlocked = (now = new Date()) => blockedWindow(now) !== null;
