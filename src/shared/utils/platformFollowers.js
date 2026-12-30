// src/shared/utils/platformFollowers.js
//
// Tells any platform admin following this company (Settings → Company Alerts,
// supabase/72 and 74) that something happened. Only the event and the record id are
// sent: the server reads the record, checks the company's Automations switches and each
// follower's choices, and writes the message.
//
// Call it after the change is saved, and do not await it. It never throws, because no
// job or ticket may fail on account of an alert.
import { getAccessToken } from "./supabase";

export async function tellFollowers(event, recordId) {
  if (!recordId) return;
  try {
    const accessToken = await getAccessToken();
    const res = await fetch("/.netlify/functions/notify-platform-followers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, recordId, accessToken }),
    });
    if (!res.ok) console.error("platformFollowers: not sent:", res.status);
  } catch (err) {
    console.error("platformFollowers: not sent:", err?.message || err);
  }
}
