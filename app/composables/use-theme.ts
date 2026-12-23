import { useStorage } from "@vueuse/core";
import { watch } from "vue";
import { THEME_STORAGE_KEY } from "../../shared/utils/theme";

export type ThemePreference = "system" | "light" | "dark";

function isThemePreference(value: string): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function applyThemeAttribute(preference: ThemePreference) {
  if (!import.meta.client) return;
  if (preference === "light" || preference === "dark") {
    document.documentElement.dataset.modeTheme = preference;
  } else {
    delete document.documentElement.dataset.modeTheme;
  }
}

export function useTheme() {
  const themePreference = useStorage<ThemePreference>(THEME_STORAGE_KEY, "system", undefined, {
    writeDefaults: false,
    serializer: {
      read: (value) => (isThemePreference(value) ? value : "system"),
      write: (value) => value,
    },
    onError: () => {},
  });

  watch(themePreference, applyThemeAttribute, { immediate: true });

  const setTheme = (preference: ThemePreference) => {
    themePreference.value = preference;
  };

  return {
    themePreference,
    setTheme,
  };
}
