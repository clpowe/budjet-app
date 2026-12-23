import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { describe, expect, it, vi } from "vite-plus/test";

const useState = vi.hoisted(() => vi.fn());
mockNuxtImport("useState", () => useState);

const { useConnected } = await import("../../app/composables/use-connected");

describe("useConnected", () => {
  it("uses the shared connected state key and forwards an initializer", () => {
    const state = { value: false };
    useState.mockReturnValue(state);
    const initializer = () => false;

    expect(useConnected(initializer)).toBe(state);
    expect(useState).toHaveBeenCalledWith("connected", initializer);
  });

  it("allows consumers to omit the initializer", () => {
    const state = { value: true };
    useState.mockReturnValue(state);

    expect(useConnected()).toBe(state);
    expect(useState).toHaveBeenCalledWith("connected", undefined);
  });
});
