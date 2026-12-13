export interface AssetTheme {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  borderStrong: string;
  grid: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  accentBg: string;
  accentText: string;
  accentSoftBg: string;
  accentSoftBorder: string;
  accentSoftText: string;
  blueprintBg: string;
  blueprintBorder: string;
  laterBg: string;
  laterBorder: string;
  laterText: string;
}

export const THEMES: {
  light: AssetTheme;
  dark: AssetTheme;
};

export function buildHeroSvg(themeKey?: 'light' | 'dark', width?: number, height?: number): string;
export function buildLifecycleSvg(themeKey?: 'light' | 'dark'): string;
export function renderSvgToPng(svgString: string, zoom?: number): Uint8Array;
export function renderAllAssets(): void;
