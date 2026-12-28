// src/shared/utils/pushRegistration.js
//
// Registers this device for APNs push (oil-due heads-up / urgent alerts, see
// netlify/functions/send-maintenance-push-notices.js, and the Settings →
// Automations pushes) and routes a tapped notification back into the app.
//
// Same IS_IOS_APP-gated, dynamically-imported shape as capturePhoto() in
// photoCapture.js: the plugin only exists in the iOS build, and the dynamic
// import lets Rollup drop it from the web bundle entirely rather than
// shipping dead code (and an unusable permission prompt) to every browser.
//
// WHY IT REPORTS ITS STATUS
//
// Registration has three steps — iOS permission, a token from Apple, the token
// sent to register-push-token — and every one of them used to fail into
// console.error, which on a phone nobody can read without a Mac. In December 2026
// register-push-token went a week without a single call while two people with
// notifications allowed in iOS got their emails and never a push, and there was
// no way to tell which step had stopped. Now each step records where it got to
// (Settings → Automations shows it) and every failure goes to Sentry, tagged
// with the step.
import { IS_IOS_APP } from "@/core/platform";
import { getAccessToken } from "./supabase";
import { captureException } from "./sentry";

const registerEndpoint = "/.netlify/functions/register-push-token";

// Apple answers register() with a token or an error, normally within a second or
// two. Silence past this is itself the failure, and the one that was invisible.
export const APPLE_TIMEOUT_MS = 20000;

/**
 * Where this device got to. `state` is one of:
 *   unsupported  not the iOS app (the website cannot receive push)
 *   idle         not tried yet this session (not signed in)
 *   asking       waiting for the iOS permission answer
 *   denied       notifications are off for Steadwerk in iOS Settings
 *   waiting      permission granted, waiting for Apple's token
 *   sending      token received, sending it to the server
 *   registered   the server has this device
 *   error        a step failed; `step` and `error` say which and why
 */
let status = { state: IS_IOS_APP ? "idle" : "unsupported", step: null, error: null, at: null };
const subscribers = new Set();

function setStatus(next) {
  status = { step: null, error: null, ...next, at: new Date().toISOString() };
  for (const fn of subscribers) fn(status);
}

export const getPushStatus = () => status;

/** Calls `fn` with every status change. Returns the unsubscribe. */
export function subscribePushStatus(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function fail(step, err, level = "error") {
  const message = err?.message || err?.error || String(err || "Unknown error");
  const error = err instanceof Error ? err : new Error(message);
  captureException(error, { level, tags: { area: "push-registration", step } });
  setStatus({ state: "error", step, error: message });
}

async function sendTokenToServer(token) {
  const accessToken = await getAccessToken();
  const response = await fetch(registerEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, platform: "ios", accessToken }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || `Server returned ${response.status}`);
  }
}

// Guards against registering listeners twice across repeated logins/remounts
// in the same session — addListener would otherwise stack duplicate
// handlers, firing onNotificationTap once per accumulated login.
let listenersAttached = false;
let appleTimer = null;
let lastOpts = {};

/**
 * Ask for push permission, register this device, and wire up delivery. A
 * no-op outside the iOS build.
 *
 * @param {{ onNotificationTap?: (data: Record<string, unknown>) => void }} [opts]
 *   onNotificationTap fires with the notification's `data` payload (e.g.
 *   { type: "oil_due", vehicleId }) when the user taps a delivered push.
 */
export async function registerForPushNotifications(opts = {}) {
  if (!IS_IOS_APP) return;
  lastOpts = opts;
  const { onNotificationTap } = opts;

  let PushNotifications;
  try {
    ({ PushNotifications } = await import("@capacitor/push-notifications"));
  } catch (err) {
    fail("plugin", err);
    return;
  }

  try {
    setStatus({ state: "asking" });
    const permission = await PushNotifications.requestPermissions();
    if (permission.receive !== "granted") {
      // A person's choice, not a bug, but exactly what has to be known when
      // someone says they get no pushes. Sent at "info" so it is not an alert.
      captureException(new Error(`Push permission is "${permission.receive}"`), {
        level: "info",
        tags: { area: "push-registration", step: "permission" },
      });
      setStatus({ state: "denied", step: "permission", error: permission.receive });
      return;
    }

    if (!listenersAttached) {
      listenersAttached = true;

      PushNotifications.addListener("registration", (token) => {
        clearTimeout(appleTimer);
        setStatus({ state: "sending" });
        sendTokenToServer(token.value)
          .then(() => setStatus({ state: "registered" }))
          .catch((err) => fail("server", err));
      });

      // iOS gives no error code here, only message text.
      PushNotifications.addListener("registrationError", (err) => {
        clearTimeout(appleTimer);
        fail("apple", err);
      });

      if (onNotificationTap) {
        PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
          (lastOpts.onNotificationTap || onNotificationTap)(action?.notification?.data || {});
        });
      }
    }

    setStatus({ state: "waiting" });
    clearTimeout(appleTimer);
    appleTimer = setTimeout(() => {
      if (status.state === "waiting") {
        fail("apple", new Error(`Apple sent no push token within ${APPLE_TIMEOUT_MS / 1000}s`));
      }
    }, APPLE_TIMEOUT_MS);
    await PushNotifications.register();
  } catch (err) {
    clearTimeout(appleTimer);
    fail("setup", err);
  }
}

/** Run registration again, e.g. from the Retry button in Settings. */
export function retryPushRegistration() {
  return registerForPushNotifications(lastOpts);
}
