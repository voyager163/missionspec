import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES } from '../../scripts/render-assets.mjs';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const transform = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * transform(r) + 0.7152 * transform(g) + 0.0722 * transform(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexToRgb(hexA));
  const lumB = relativeLuminance(hexToRgb(hexB));
  const brightest = Math.max(lumA, lumB);
  const darkest = Math.min(lumA, lumB);
  return (brightest + 0.05) / (darkest + 0.05);
}

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

describe('Hero Banner, Lifecycle Diagram & Font Assets (P0-T3)', () => {
  const rootDir = path.resolve(import.meta.dirname, '../..');
  const assetsDir = path.join(rootDir, 'assets');

  it('commits open-licensed fonts and OFL.txt in assets/fonts/', () => {
    expect(fs.existsSync(path.join(assetsDir, 'fonts/Inter-Regular.ttf'))).toBe(true);
    expect(fs.existsSync(path.join(assetsDir, 'fonts/Inter-SemiBold.ttf'))).toBe(true);
    expect(fs.existsSync(path.join(assetsDir, 'fonts/Inter-Bold.ttf'))).toBe(true);
    expect(fs.existsSync(path.join(assetsDir, 'fonts/JetBrainsMono-Medium.ttf'))).toBe(true);
    expect(fs.existsSync(path.join(assetsDir, 'fonts/OFL.txt'))).toBe(true);
  });

  it('renders valid SVG and 2x PNG hero, lifecycle, and social preview files', () => {
    expect(fs.existsSync(path.join(assetsDir, 'missionspec-hero.svg'))).toBe(true);
    expect(fs.existsSync(path.join(assetsDir, 'missionspec-lifecycle.svg'))).toBe(true);

    const heroLight = readPngDimensions(path.join(assetsDir, 'missionspec-hero-light.png'));
    expect(heroLight).toEqual({ width: 2560, height: 800 });

    const heroDark = readPngDimensions(path.join(assetsDir, 'missionspec-hero-dark.png'));
    expect(heroDark).toEqual({ width: 2560, height: 800 });

    const social = readPngDimensions(path.join(assetsDir, 'social-preview.png'));
    expect(social).toEqual({ width: 1280, height: 640 });

    const lifecycleLight = readPngDimensions(
      path.join(assetsDir, 'missionspec-lifecycle-light.png'),
    );
    expect(lifecycleLight).toEqual({ width: 2240, height: 1640 });

    const lifecycleDark = readPngDimensions(path.join(assetsDir, 'missionspec-lifecycle-dark.png'));
    expect(lifecycleDark).toEqual({ width: 2240, height: 1640 });
  });

  it('enforces WCAG AA >= 4.5:1 text contrast across light and dark themes', () => {
    for (const [themeName, t] of Object.entries(THEMES)) {
      expect(contrastRatio(t.ink, t.bg), `${themeName} ink on bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.ink, t.surface), `${themeName} ink on surface`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastRatio(t.inkMuted, t.surface),
        `${themeName} inkMuted on surface`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(t.accentText, t.accentBg),
        `${themeName} accentText on accentBg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(t.accentSoftText, t.accentSoftBg),
        `${themeName} accentSoftText on accentSoftBg`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
