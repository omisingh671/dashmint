export const THEMES = [
  { id: "theme_indigo_violet", name: "Indigo Violet" },
  { id: "theme_obsidian_amber", name: "Obsidian Amber" },
  { id: "theme_charcoal_mint", name: "Charcoal Mint" },
  { id: "theme_plum_noir_coral", name: "Plum Noir Coral" },
  { id: "theme_midnight_cyan", name: "Midnight Cyan" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "theme_indigo_violet";

export const THEME_STORAGE_KEY = "dashmint.theme";

export function resolveTheme(value: string | null | undefined): ThemeId {
  return THEMES.find((theme) => theme.id === value)?.id ?? DEFAULT_THEME;
}

let themeFrame = 0;

export function applyTheme(theme: ThemeId) {
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  root.dataset.themeChanging = "";
  root.dataset.theme = theme;

  // Allow the new palette to paint together while keeping ordinary hover transitions.
  cancelAnimationFrame(themeFrame);
  themeFrame = requestAnimationFrame(() => {
    themeFrame = requestAnimationFrame(() => {
      delete root.dataset.themeChanging;
    });
  });
}

// The root document runs this synchronously before the workspace can paint.
export const THEME_BOOTSTRAP = `(()=>{try{const key=${JSON.stringify(THEME_STORAGE_KEY)};const value=localStorage.getItem(key);if(${JSON.stringify(THEMES.map((theme) => theme.id))}.includes(value))document.documentElement.dataset.theme=value}catch{}})()`;

export interface ChartThemeTokens {
  palette: string[];
  textMuted: string;
  cardBorder: string;
  surfaceSubtle: string;
  cardBg: string;
  foreground: string;
}

export const DEFAULT_CHART_TOKENS: ChartThemeTokens = {
  palette: [
    '#4338ca',
    '#0ea5e9',
    '#8b5cf6',
    '#10b981',
    '#f59e0b',
    '#ec4899',
    '#14b8a6',
    '#f97316',
  ],
  textMuted: '#484f6b',
  cardBorder: '#d4daef',
  surfaceSubtle: '#e9ecf8',
  cardBg: '#ffffff',
  foreground: '#14172b',
};

export function readChartThemeTokens(): ChartThemeTokens {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_CHART_TOKENS;
  }
  const styles = window.getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    palette: DEFAULT_CHART_TOKENS.palette.map((fallback, idx) => pick(`--chart-${idx + 1}`, fallback)),
    textMuted: pick('--text-muted', DEFAULT_CHART_TOKENS.textMuted),
    cardBorder: pick('--card-border', DEFAULT_CHART_TOKENS.cardBorder),
    surfaceSubtle: pick('--surface-subtle', DEFAULT_CHART_TOKENS.surfaceSubtle),
    cardBg: pick('--card-bg', DEFAULT_CHART_TOKENS.cardBg),
    foreground: pick('--foreground', DEFAULT_CHART_TOKENS.foreground),
  };
}
