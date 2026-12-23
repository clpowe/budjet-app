import { computed, onMounted, onScopeDispose } from "vue";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "tmt-theme";

let mediaQueryRef: MediaQueryList | null = null;
let mediaQueryListener: ((event: MediaQueryListEvent) => void) | null = null;
let activeListeners = 0;

function isThemePreference(value: string | null): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function applyThemeAttribute(preference: ThemePreference) {
  if (!import.meta.client) return;
  const root = document.documentElement;
  if (preference === "light" || preference === "dark") {
    root.dataset.modeTheme = preference;
  } else {
    delete root.dataset.modeTheme;
  }
}

export function useTheme() {
  const themePreference = useState<ThemePreference>("tmt-theme-preference", () => {
    if (import.meta.client) {
      try {
        const stored = window.localStorage.getItem(STORAGE_KEY);
        if (isThemePreference(stored)) return stored;
      } catch {
        // Ignore storage errors (e.g., private browsing restrictions)
      }
      const attr = document.documentElement.dataset.modeTheme;
      if (attr === "light" || attr === "dark") return attr;
    }
    return "system";
  });

  const systemPrefersDark = useState<boolean>("tmt-system-prefers-dark", () => {
    if (import.meta.client && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return false;
  });

  let cleanupListener: (() => void) | null = null;

  onScopeDispose(() => {
    cleanupListener?.();
    cleanupListener = null;
  });

  onMounted(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (isThemePreference(stored)) {
        themePreference.value = stored;
      }
    } catch {
      // Ignore storage read failures
    }
    applyThemeAttribute(themePreference.value);

    if (typeof window.matchMedia === "function") {
      if (!mediaQueryRef) {
        mediaQueryRef = window.matchMedia("(prefers-color-scheme: dark)");
        mediaQueryListener = (event: MediaQueryListEvent) => {
          systemPrefersDark.value = event.matches;
        };
        mediaQueryRef.addEventListener("change", mediaQueryListener);
      }
      systemPrefersDark.value = mediaQueryRef.matches;
      activeListeners += 1;

      let cleaned = false;
      cleanupListener = () => {
        if (cleaned) return;
        cleaned = true;
        activeListeners -= 1;
        if (activeListeners <= 0 && mediaQueryRef && mediaQueryListener) {
          mediaQueryRef.removeEventListener("change", mediaQueryListener);
          mediaQueryRef = null;
          mediaQueryListener = null;
          activeListeners = 0;
        }
      };
    }
  });

  const resolvedTheme = computed<ResolvedTheme>(() => {
    if (themePreference.value === "light" || themePreference.value === "dark") {
      return themePreference.value;
    }
    return systemPrefersDark.value ? "dark" : "light";
  });

  function setTheme(preference: ThemePreference) {
    themePreference.value = preference;
    applyThemeAttribute(preference);
    if (!import.meta.client) return;
    try {
      if (preference === "system") {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, preference);
      }
    } catch {
      // Ignore storage write failures
    }
  }

  return {
    themePreference,
    resolvedTheme,
    setTheme,
  };
}
