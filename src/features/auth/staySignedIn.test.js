// @vitest-environment jsdom
//
// "Remember Me" used to save only the email address. The 30-minute idle sign-out
// still ran, so a crew member who ticked it had to type the password again every
// time the phone sat in a pocket for half an hour. Ticking it now also keeps this
// device signed in; leaving it unticked keeps the idle sign-out for shared devices.
import { describe, it, expect, beforeEach } from "vitest";
import { isStaySignedIn, setStaySignedIn } from "./staySignedIn.js";

beforeEach(() => localStorage.clear());

describe("stay signed in", () => {
  it("is off until someone ticks Remember Me", () => {
    expect(isStaySignedIn()).toBe(false);
  });

  it("is on after Remember Me, and off again when it is unticked", () => {
    setStaySignedIn(true);
    expect(isStaySignedIn()).toBe(true);
    setStaySignedIn(false);
    expect(isStaySignedIn()).toBe(false);
  });
});
