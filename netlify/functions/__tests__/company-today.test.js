import { describe, it, expect } from "vitest";
import { companyTimeZone, companyToday, DEFAULT_COMPANY_TZ } from "../_shared/companyToday.js";

describe("companyToday", () => {
  it("names the day in the company's zone, not UTC", () => {
    // 9pm Eastern on Nov 30 is already Dec 1 in UTC.
    const now = new Date("2026-12-01T02:00:00Z");
    expect(new Date(now).toISOString().slice(0, 10)).toBe("2026-12-01");
    const t = companyToday("America/New_York", now);
    expect(t.iso).toBe("2026-11-30");
    expect(t.label).toBe("Monday, November 30, 2026");
  });

  it("falls back to Eastern for a missing, 'auto' or unknown zone", () => {
    const now = new Date("2026-12-01T02:00:00Z");
    for (const tz of [undefined, "auto", "Not/AZone"]) {
      const t = companyToday(tz, now);
      expect(t.timeZone).toBe(DEFAULT_COMPANY_TZ);
      expect(t.iso).toBe("2026-11-30");
    }
  });
});

describe("companyTimeZone", () => {
  it("uses the zone saved with the weather location", () => {
    expect(
      companyTimeZone({ weather: { lat: 39.7, lon: -104.9, timezone: "America/Denver" } }),
    ).toBe("America/Denver");
  });

  it("is Eastern when no location is saved", () => {
    expect(companyTimeZone({})).toBe(DEFAULT_COMPANY_TZ);
    expect(companyTimeZone(null)).toBe(DEFAULT_COMPANY_TZ);
  });
});
