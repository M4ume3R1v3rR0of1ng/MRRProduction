import { describe, it, expect, vi } from "vitest";

vi.mock("@/shared/utils/supabase", () => ({ getAccessToken: async () => "token" }));

const { wantsLowStockAlert } = await import("./lowStockAlerts.js");

describe("wantsLowStockAlert", () => {
  it("follows the admin's switch once one is saved, whatever the old Profile tick said", () => {
    expect(
      wantsLowStockAlert({
        receive_email_alerts: true,
        notify: { "inventory.low_stock_alert": false },
      }),
    ).toBe(false);
    expect(wantsLowStockAlert({ notify: { "inventory.low_stock_alert": true } })).toBe(true);
  });

  it("falls back to the old Profile tick when no switch is saved", () => {
    expect(wantsLowStockAlert({ receive_email_alerts: true, notify: {} })).toBe(true);
    expect(wantsLowStockAlert({ notify: {} })).toBe(false);
  });
});
