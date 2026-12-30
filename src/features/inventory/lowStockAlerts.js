// src/features/inventory/lowStockAlerts.js
import { getAccessToken } from "@/shared/utils/supabase";
import { LOW_STOCK_ROLES } from "@/shared/utils/notificationCatalog";
import { tellFollowers } from "@/shared/utils/platformFollowers";

// Set per person (Profile, or an admin in Settings → Users → Notifications), stored in
// notification_prefs (supabase/70). Before that, each person ticked a box on their own
// Profile page (profiles.receive_email_alerts). 70 copies those ticks across; until it
// has run, nobody has a saved switch, so the old tick still decides.
export function wantsLowStockAlert(user) {
  const saved = user?.notify?.["inventory.low_stock_alert"];
  return typeof saved === "boolean" ? saved : !!user?.receive_email_alerts;
}

// Email opted-in managers when an item's stock crosses its alert threshold
// downward (was above, now at/below). Crossing-only on purpose: an item that
// is already below threshold shouldn't fire another email on every pull.
//
// changes: [{ item, prevTotal, newTotal }] — item needs name/unit/alrt.
// Failures are reported with a warning toast instead of vanishing.
export async function sendLowStockAlerts(changes, users, showToast) {
  try {
    const crossed = (changes || []).filter((c) => {
      if (!c || !c.item) return false;
      const threshold = parseFloat(c.item.alrt);
      if (isNaN(threshold)) return false;
      return c.prevTotal > threshold && c.newTotal <= threshold;
    });
    if (crossed.length === 0) return;

    // Platform admins following the company (Settings → Company Alerts). Before the
    // recipient check: a company where no member wants this can still have followers.
    for (const c of crossed) if (c.item.id) tellFollowers("inventory.low_stock_alert", c.item.id);

    // Only people an admin has switched this on for. See wantsLowStockAlert.
    const recipients = (users || []).filter(
      (u) => LOW_STOCK_ROLES.includes(u.role) && u.active && wantsLowStockAlert(u) && u.email,
    );
    if (recipients.length === 0) return;

    const accessToken = await getAccessToken();
    let anyFailed = false;

    await Promise.all(
      crossed.flatMap((c) =>
        recipients.map(async (mgr) => {
          try {
            const res = await fetch("/.netlify/functions/send-alert", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                email: mgr.email,
                itemName: c.item.name,
                currentStock: c.newTotal,
                unit: c.item.unit,
                alertThreshold: c.item.alrt,
                accessToken,
              }),
            });
            if (!res.ok) anyFailed = true;
          } catch (err) {
            console.error("Low-stock alert email failed:", err);
            anyFailed = true;
          }
        }),
      ),
    );

    if (anyFailed) {
      showToast?.("Some low-stock alerts could not be sent.", "warning");
    }
  } catch (err) {
    console.error("Low-stock alert dispatch failed:", err);
    showToast?.("Low-stock alerts could not be sent.", "warning");
  }
}
