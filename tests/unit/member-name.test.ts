import { describe, expect, it } from "vite-plus/test";
import {
  getMemberDisplayName,
  getMemberEmailPrefix,
  getMemberFirstName,
  getMemberInitial,
  trimMemberName,
} from "../../app/utils/member-name";

describe("member name helpers", () => {
  it("trims member names and handles missing or whitespace-only values", () => {
    expect(trimMemberName("  Alice   Smith  ")).toBe("Alice   Smith");
    expect(trimMemberName("   \t\n  ")).toBe("");
    expect(trimMemberName(null)).toBe("");
    expect(trimMemberName(undefined)).toBe("");
  });

  it("extracts the first name from multiword and padded names", () => {
    expect(getMemberFirstName("  Alice   Bob  Carol ")).toBe("Alice");
    expect(getMemberFirstName("Sam")).toBe("Sam");
    expect(getMemberFirstName("   ")).toBe("");
    expect(getMemberFirstName(null)).toBe("");
    expect(getMemberFirstName(undefined)).toBe("");
  });

  it("extracts trimmed email prefixes and handles empty emails", () => {
    expect(getMemberEmailPrefix("alice.smith@example.com")).toBe("alice.smith");
    expect(getMemberEmailPrefix("  bob @example.com")).toBe("bob");
    expect(getMemberEmailPrefix("@example.com")).toBe("");
    expect(getMemberEmailPrefix("   ")).toBe("");
    expect(getMemberEmailPrefix("")).toBe("");
    expect(getMemberEmailPrefix(null)).toBe("");
    expect(getMemberEmailPrefix(undefined)).toBe("");
  });

  it("computes uppercase initials and falls back to '?' when empty", () => {
    expect(getMemberInitial("alice")).toBe("A");
    expect(getMemberInitial("Sam")).toBe("S");
    expect(getMemberInitial("")).toBe("?");
  });

  it("resolves display names with full-name, first-name, email-prefix, and fallback rules", () => {
    expect(getMemberDisplayName({ name: "  Alice   Smith ", email: "alice@example.com" })).toBe(
      "Alice   Smith",
    );
    expect(
      getMemberDisplayName(
        { name: "  Alice   Smith ", email: "alice@example.com" },
        { firstName: true },
      ),
    ).toBe("Alice");
    expect(getMemberDisplayName({ name: "   ", email: "  bob @example.com" })).toBe("bob");
    expect(
      getMemberDisplayName({ name: "   ", email: "  bob @example.com" }, { firstName: true }),
    ).toBe("bob");
    expect(getMemberDisplayName({ name: null, email: "@example.com" })).toBe("Member");
    expect(getMemberDisplayName({ name: "", email: "" })).toBe("Member");
  });
});
