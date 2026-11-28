const STORAGE_KEY = "budgey-theme";

export type Theme = "light" | "dark";

export function getStoredTheme(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

export function getSystemTheme(): Theme {
  if (typeof window === "undefined") return "light";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function getEffectiveTheme(): Theme {
  return getStoredTheme() ?? getSystemTheme();
}

export function syncMetaThemeColor(theme: Theme): void {
  if (typeof document === "undefined") return;
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (meta) {
    meta.content = theme === "dark" ? "#0b0e14" : "#f3f4f6";
  }
}

export function applyTheme(theme: Theme): Theme {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage failures (e.g. private browsing restrictions)
    }
  }
  syncMetaThemeColor(theme);
  return theme;
}

export function initTheme(): Theme {
  const stored = getStoredTheme();
  if (stored && typeof document !== "undefined") {
    document.documentElement.dataset.theme = stored;
  }
  const effective = stored ?? getSystemTheme();
  syncMetaThemeColor(effective);
  return effective;
}
