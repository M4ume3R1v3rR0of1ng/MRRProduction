// netlify/functions/_shared/companyToday.js
//
// "Today" as the company's crews mean it: the calendar day where they work, not
// in UTC. new Date().toISOString().slice(0, 10) turns over at 7-8pm Eastern, so
// an evening question about "today" was answered about tomorrow.
//
// The time zone is the one saved with the company's weather location (Settings >
// Warehouses), which is where the company says it is. Until one is set, Eastern,
// where every company on the platform is today.

import { parseWeatherLocation } from "./weatherLocation.js";

export const DEFAULT_COMPANY_TZ = "America/New_York";

function zoneOrDefault(tz) {
  if (!tz || tz === "auto") return DEFAULT_COMPANY_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_COMPANY_TZ;
  }
}

/** The company's time zone, from companies.branding. */
export function companyTimeZone(branding) {
  return zoneOrDefault(parseWeatherLocation(branding?.weather)?.timezone);
}

/**
 * { iso: "2026-11-30", label: "Monday, November 30, 2026", timeZone } for `now`
 * in the given zone.
 */
export function companyToday(timeZone, now = new Date()) {
  const tz = zoneOrDefault(timeZone);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(now);
  return { iso: `${parts.year}-${parts.month}-${parts.day}`, label, timeZone: tz };
}
