// @vitest-environment jsdom
//
// The idle sign-out is for shared devices. Someone who ticked Remember Me on this
// device must not be signed out by it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

import IdleTimeoutWrapper from "./IdleTimeoutWrapper.jsx";
import { setStaySignedIn } from "../../features/auth/staySignedIn.js";

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderWrapper = (onLogout) =>
  render(
    <IdleTimeoutWrapper isAuthenticated onLogout={onLogout} timeout={1000}>
      <p>app</p>
    </IdleTimeoutWrapper>,
  );

describe("IdleTimeoutWrapper", () => {
  it("signs out after the idle time when Remember Me was not ticked", () => {
    const onLogout = vi.fn();
    renderWrapper(onLogout);
    vi.advanceTimersByTime(1001);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("keeps a Remember Me device signed in", () => {
    setStaySignedIn(true);
    const onLogout = vi.fn();
    renderWrapper(onLogout);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(onLogout).not.toHaveBeenCalled();
  });
});
