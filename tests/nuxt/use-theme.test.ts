import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { effectScope, nextTick } from "vue";
import { useTheme } from "../../app/composables/use-theme";
import { THEME_STORAGE_KEY } from "../../shared/utils/theme";

function createThemeScope() {
  const scope = effectScope();
  const theme = scope.run(() => useTheme());
  if (!theme) throw new Error("Expected useTheme to return an object inside effectScope");
  return { scope, ...theme };
}

describe("useTheme", () => {
  let activeScope: ReturnType<typeof effectScope> | null = null;

  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.modeTheme;
  });

  afterEach(() => {
    activeScope?.stop();
    activeScope = null;
    localStorage.clear();
    delete document.documentElement.dataset.modeTheme;
  });

  it("switches between dark, light, and back to system with the attribute absent", async () => {
    const { scope, themePreference, setTheme } = createThemeScope();
    activeScope = scope;

    expect(themePreference.value).toBe("system");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.hasAttribute("data-mode-theme")).toBe(false);

    setTheme("dark");
    await nextTick();
    expect(themePreference.value).toBe("dark");
    expect(document.documentElement.dataset.modeTheme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    setTheme("light");
    await nextTick();
    expect(themePreference.value).toBe("light");
    expect(document.documentElement.dataset.modeTheme).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

    setTheme("system");
    await nextTick();
    expect(themePreference.value).toBe("system");
    expect(document.documentElement.hasAttribute("data-mode-theme")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
  });

  it("restores a valid stored preference on initialization", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");

    const { scope, themePreference } = createThemeScope();
    activeScope = scope;

    expect(themePreference.value).toBe("dark");
    expect(document.documentElement.dataset.modeTheme).toBe("dark");
  });

  it("falls back to system and clears the attribute for an invalid stored value", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    document.documentElement.dataset.modeTheme = "dark";

    const { scope, themePreference } = createThemeScope();
    activeScope = scope;

    expect(themePreference.value).toBe("system");
    expect(document.documentElement.hasAttribute("data-mode-theme")).toBe(false);
  });
});
