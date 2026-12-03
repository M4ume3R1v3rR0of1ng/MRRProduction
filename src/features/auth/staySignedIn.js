// src/features/auth/staySignedIn.js
//
// "Remember Me" on the sign-in screen means two things on this device: the email
// address is filled in next time, and the 30-minute idle sign-out does not run.
// Without the second half, the box did nothing a crew member could feel — the
// phone sat in a pocket for half an hour and the password was asked for again.
//
// The password itself is never stored by the app. The Supabase session (already
// kept in local storage) is what keeps someone signed in; the phone's own password
// manager is what fills the password when one is asked for.
//
// Storage can be unavailable (private mode, blocked site data). Then this reads
// as off, which keeps the idle sign-out — the safe side for a shared device.

const KEY = "sw_stay_signed_in";

export function isStaySignedIn() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setStaySignedIn(on) {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable — stays off, see above.
  }
}
