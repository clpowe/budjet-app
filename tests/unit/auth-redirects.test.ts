// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";
import { getSafeAuthRedirect } from "../../app/utils/auth-redirects";

describe("getSafeAuthRedirect", () => {
  it("preserves a local destination with its query and fragment", () => {
    const destination = "/spending?date=2026-08-01&period=month#transactions";
    expect(getSafeAuthRedirect(destination)).toBe(destination);
  });

  it("rejects external destinations", () => {
    expect(getSafeAuthRedirect("https://example.com")).toBeNull();
    expect(getSafeAuthRedirect("//example.com")).toBeNull();
    expect(getSafeAuthRedirect("/\\example.com")).toBeNull();
  });

  it("prevents redirect loops through sign-in and onboarding", () => {
    expect(getSafeAuthRedirect("/auth/sign-in?redirect=/home")).toBeNull();
    expect(getSafeAuthRedirect("/onboarding")).toBeNull();
  });
});
