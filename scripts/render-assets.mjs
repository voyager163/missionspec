import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const assetsDir = path.join(rootDir, 'assets');
const fontsDir = path.join(assetsDir, 'fonts');

const fontFiles = [
  path.join(fontsDir, 'Inter-Regular.ttf'),
  path.join(fontsDir, 'Inter-SemiBold.ttf'),
  path.join(fontsDir, 'Inter-Bold.ttf'),
  path.join(fontsDir, 'JetBrainsMono-Medium.ttf'),
];

export const THEMES = {
  light: {
    bg: '#FAF8F5',
    surface: '#FFFFFF',
    surfaceAlt: '#F3EFEA',
    border: '#CBD5E1',
    borderStrong: '#475569',
    grid: '#E2E8F0',
    ink: '#0F172A',
    inkMuted: '#334155',
    inkSubtle: '#475569',
    accentBg: '#047857',
    accentText: '#FFFFFF',
    accentSoftBg: '#ECFDF5',
    accentSoftBorder: '#059669',
    accentSoftText: '#065F46',
    blueprintBg: '#F8FAFC',
    blueprintBorder: '#334155',
    laterBg: '#F8FAFC',
    laterBorder: '#64748B',
    laterText: '#334155',
  },
  dark: {
    bg: '#0B0F17',
    surface: '#111827',
    surfaceAlt: '#1E293B',
    border: '#334155',
    borderStrong: '#94A3B8',
    grid: '#1E293B',
    ink: '#F8FAFC',
    inkMuted: '#E2E8F0',
    inkSubtle: '#CBD5E1',
    accentBg: '#065F46',
    accentText: '#ECFDF5',
    accentSoftBg: '#064E3B',
    accentSoftBorder: '#10B981',
    accentSoftText: '#D1FAE5',
    blueprintBg: '#0F172A',
    blueprintBorder: '#64748B',
    laterBg: '#0F172A',
    laterBorder: '#64748B',
    laterText: '#CBD5E1',
  },
};

export function buildHeroSvg(themeKey = 'light', width = 1280, height = 400) {
  const t = THEMES[themeKey];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <defs>
    <pattern id="grid-${themeKey}" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="${t.grid}" stroke-width="1" />
    </pattern>
  </defs>

  <!-- Background -->
  <rect width="${width}" height="${height}" fill="${t.bg}" />
  <rect width="${width}" height="${height}" fill="url(#grid-${themeKey})" opacity="0.65" />
  <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="none" stroke="${t.border}" stroke-width="1.5" />

  <!-- Header: Wordmark & Tagline -->
  <g transform="translate(48, 44)">
    <rect x="0" y="2" width="12" height="32" rx="3" fill="${t.accentBg}" />
    <text x="22" y="28" font-family="Inter" font-weight="700" font-size="30" fill="${t.ink}" letter-spacing="-0.5">MissionSpec</text>
    <rect x="218" y="6" width="54" height="24" rx="6" fill="${t.surfaceAlt}" stroke="${t.borderStrong}" stroke-width="1.2" />
    <text x="245" y="22" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="13" fill="${t.ink}">v1.0</text>
    <text x="0" y="58" font-family="Inter" font-weight="400" font-size="16" fill="${t.inkMuted}">Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository.</text>
  </g>

  <!-- Direction 2: Split Blueprint & Terminal Gate Trajectory -->
  <!-- Left Panel: Spec Blueprint Card -->
  <g transform="translate(48, 132)">
    <rect x="0" y="0" width="320" height="212" rx="10" fill="${t.surface}" stroke="${t.blueprintBorder}" stroke-width="1.8" />
    <rect x="0" y="0" width="320" height="36" rx="10" fill="${t.surfaceAlt}" />
    <line x1="0" y1="36" x2="320" y2="36" stroke="${t.border}" stroke-width="1.2" />
    <text x="16" y="23" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">.missionspec/changes/repeat-init/</text>

    <!-- Waypoints 1 & 2 Badges -->
    <rect x="16" y="50" width="136" height="30" rx="6" fill="${t.blueprintBg}" stroke="${t.borderStrong}" stroke-width="1.2" />
    <text x="84" y="69" text-anchor="middle" font-family="Inter" font-weight="600" font-size="13" fill="${t.ink}">1 · Discover</text>

    <rect x="168" y="50" width="136" height="30" rx="6" fill="${t.blueprintBg}" stroke="${t.borderStrong}" stroke-width="1.2" />
    <text x="236" y="69" text-anchor="middle" font-family="Inter" font-weight="600" font-size="13" fill="${t.ink}">2 · Draft + Tasks</text>

    <!-- Stable IDs inside Blueprint -->
    <rect x="16" y="94" width="288" height="30" rx="5" fill="${t.surfaceAlt}" />
    <text x="26" y="114" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">R-8f42…  Preserve edited skills</text>

    <rect x="16" y="132" width="288" height="30" rx="5" fill="${t.surfaceAlt}" />
    <text x="26" y="152" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">AC-934a… Exit 4 &amp; keep user file</text>

    <rect x="16" y="170" width="288" height="30" rx="5" fill="${t.surfaceAlt}" />
    <text x="26" y="190" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">T-31c0…  dependsOn -&gt; check:local</text>
  </g>

  <!-- Connector: Blueprint -> Review Seal -->
  <line x1="368" y1="238" x2="432" y2="238" stroke="${t.borderStrong}" stroke-width="2.5" stroke-dasharray="5,4" />
  <polygon points="432,238 422,232 422,244" fill="${t.borderStrong}" />

  <!-- Center Panel: Waypoint 3 Review & Cryptographic Approval Gate Seal -->
  <g transform="translate(436, 132)">
    <rect x="0" y="0" width="368" height="212" rx="12" fill="${t.accentSoftBg}" stroke="${t.accentSoftBorder}" stroke-width="2.5" />

    <!-- Seal Header Pill -->
    <rect x="20" y="18" width="328" height="36" rx="8" fill="${t.accentBg}" />
    <text x="184" y="41" text-anchor="middle" font-family="Inter" font-weight="700" font-size="15" fill="${t.accentText}">3 · Review — Developer Approval Gate</text>

    <!-- Terminal Command Box -->
    <rect x="20" y="68" width="328" height="74" rx="8" fill="${t.surface}" stroke="${t.accentSoftBorder}" stroke-width="1.5" />
    <text x="34" y="92" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.inkMuted}">$ missionspec approve repeat-init \\</text>
    <text x="34" y="112" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">    --revision sha256:3f9a8c4e…</text>
    <text x="34" y="131" font-family="JetBrains Mono" font-weight="500" font-size="11" fill="${t.accentSoftText}">RFC 8785 JCS · Interactive TTY Only</text>

    <!-- Approved Revision Seal Stamp -->
    <rect x="20" y="156" width="328" height="38" rx="8" fill="${t.surface}" stroke="${t.accentSoftBorder}" stroke-width="1.5" />
    <circle cx="42" cy="175" r="7" fill="${t.accentBg}" />
    <text x="58" y="180" font-family="JetBrains Mono" font-weight="500" font-size="12.5" fill="${t.ink}">APPROVED · history/3f9a8c4e/plan/</text>
  </g>

  <!-- Verified Solid Connector: Review Seal -> Implement & Archive -->
  <line x1="804" y1="238" x2="868" y2="238" stroke="${t.accentSoftBorder}" stroke-width="3" />
  <polygon points="868,238 858,232 858,244" fill="${t.accentSoftBorder}" />

  <!-- Right Panel: Waypoints 4 (Implement) & 5 (Archive) -->
  <g transform="translate(872, 132)">
    <!-- Waypoint 4: Implement -->
    <rect x="0" y="0" width="360" height="98" rx="10" fill="${t.surface}" stroke="${t.borderStrong}" stroke-width="1.8" />
    <rect x="16" y="14" width="134" height="28" rx="6" fill="${t.accentBg}" />
    <text x="83" y="33" text-anchor="middle" font-family="Inter" font-weight="700" font-size="13" fill="${t.accentText}">4 · Implement</text>
    <text x="162" y="33" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">writer gen 1 · fenced</text>
    <text x="16" y="62" font-family="Inter" font-weight="600" font-size="13" fill="${t.ink}">Run approved checks &amp; track cursor</text>
    <text x="16" y="82" font-family="JetBrains Mono" font-weight="500" font-size="11.5" fill="${t.inkMuted}">attempt #1 : passed (tree: 9b1d…)</text>

    <!-- Vertical Arrow 4 -> 5 -->
    <line x1="180" y1="98" x2="180" y2="114" stroke="${t.accentSoftBorder}" stroke-width="2.5" />

    <!-- Waypoint 5: Archive -->
    <rect x="0" y="114" width="360" height="98" rx="10" fill="${t.surface}" stroke="${t.borderStrong}" stroke-width="1.8" />
    <rect x="16" y="128" width="134" height="28" rx="6" fill="${t.accentBg}" />
    <text x="83" y="147" text-anchor="middle" font-family="Inter" font-weight="700" font-size="13" fill="${t.accentText}">5 · Archive</text>
    <text x="162" y="147" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.ink}">.missionspec/specs/</text>
    <text x="16" y="176" font-family="Inter" font-weight="600" font-size="13" fill="${t.ink}">Merge canonical specs &amp; retain history</text>
    <text x="16" y="196" font-family="JetBrains Mono" font-weight="500" font-size="11.5" fill="${t.inkMuted}">archive/repeat-init/ · writer released</text>
  </g>

  <!-- Footer Bar: Router + Pause & Resume across all 6 clients -->
  <g transform="translate(48, 356)">
    <text x="0" y="16" font-family="JetBrains Mono" font-weight="500" font-size="12" fill="${t.inkMuted}">8 Skills · Router + Pause &amp; Resume at every step · Copilot CLI &amp; App · Codex CLI &amp; ChatGPT · Claude Code &amp; Desktop</text>
  </g>
</svg>`;
}

export function buildLifecycleSvg(themeKey = 'light') {
  const t = THEMES[themeKey];
  const width = 1120;
  const height = 820;

  const skillStep = (y, num, title, subtitle) => `
    <g transform="translate(48, ${y})">
      <rect x="0" y="0" width="520" height="62" rx="9" fill="${t.surface}" stroke="${t.borderStrong}" stroke-width="1.8" />
      <rect x="14" y="14" width="34" height="34" rx="7" fill="${t.surfaceAlt}" stroke="${t.borderStrong}" stroke-width="1.2" />
      <text x="31" y="36" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="15" fill="${t.ink}">${num}</text>
      <text x="62" y="28" font-family="Inter" font-weight="700" font-size="15.5" fill="${t.ink}">${title}</text>
      <text x="62" y="48" font-family="Inter" font-weight="400" font-size="13" fill="${t.inkMuted}">${subtitle}</text>
    </g>`;

  const downArrow = (x, y1, y2) => `
    <line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${t.borderStrong}" stroke-width="2" />
    <polygon points="${x},${y2} ${x - 5},${y2 - 8} ${x + 5},${y2 - 8}" fill="${t.borderStrong}" />`;

  const biArrow = (x1, x2, y) => `
    <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${t.laterBorder}" stroke-width="2" stroke-dasharray="6,4" />
    <polygon points="${x1},${y} ${x1 + 8},${y - 5} ${x1 + 8},${y + 5}" fill="${t.laterBorder}" />
    <polygon points="${x2},${y} ${x2 - 8},${y - 5} ${x2 - 8},${y + 5}" fill="${t.laterBorder}" />`;

  const laterBox = (y, title, line1, line2, badge = 'OPTIONAL / LATER') => `
    <g transform="translate(632, ${y})">
      <rect x="0" y="0" width="440" height="62" rx="9" fill="${t.laterBg}" stroke="${t.laterBorder}" stroke-width="1.8" stroke-dasharray="7,5" />
      <rect x="292" y="10" width="134" height="20" rx="4" fill="${t.surfaceAlt}" />
      <text x="359" y="24" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="10.5" fill="${t.laterText}">${badge}</text>
      <text x="18" y="27" font-family="Inter" font-weight="700" font-size="15" fill="${t.ink}">${title}</text>
      <text x="18" y="47" font-family="Inter" font-weight="400" font-size="13" fill="${t.inkMuted}">${line1}${line2 ? ' · ' + line2 : ''}</text>
    </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" fill="${t.bg}" />
  <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="none" stroke="${t.border}" stroke-width="1.5" />

  <!-- Title Header -->
  <text x="48" y="52" font-family="Inter" font-weight="700" font-size="22" fill="${t.ink}">MissionSpec v1 Lifecycle &amp; Eight First-Party Agent Skills</text>
  <text x="48" y="76" font-family="Inter" font-weight="400" font-size="14" fill="${t.inkMuted}">Standalone workflow on the left · Optional Liftoff and Mission Context interfaces on the right (dashed)</text>

  <!-- Setup Row -->
  <g transform="translate(48, 96)">
    <rect x="0" y="0" width="520" height="58" rx="9" fill="${t.surfaceAlt}" stroke="${t.borderStrong}" stroke-width="1.8" />
    <text x="18" y="25" font-family="Inter" font-weight="700" font-size="15" fill="${t.ink}">Direct MissionSpec setup (missionspec init)</text>
    <text x="18" y="45" font-family="Inter" font-weight="400" font-size="13" fill="${t.inkMuted}">Install CLI, 8 canonical skills, and MISSIONSPEC.md in the worktree.</text>
  </g>
  ${laterBox(96, 'Liftoff project setup', 'Provision MissionSpec; add engineering skills.', '', 'POST-V1')}
  ${downArrow(308, 154, 174)}
  <path d="M 852 158 L 852 164 L 322 164 L 322 174" fill="none" stroke="${t.laterBorder}" stroke-width="1.8" stroke-dasharray="6,4" />

  <!-- 1 Router -->
  ${skillStep(174, '1', 'Router (missionspec)', 'Resolve natural-language request, status, and change or topic ID.')}
  ${downArrow(308, 236, 254)}

  <!-- 2 Discovery -->
  ${skillStep(254, '2', 'Discovery (missionspec-discovery)', 'Investigate code &amp; specs read-only; stop here or capture findings.')}
  ${biArrow(568, 632, 285)}
  ${laterBox(254, 'Liftoff diagnosis', 'Read-only scratch investigation; no change ID.', '', 'POST-V1')}
  ${downArrow(308, 316, 334)}

  <!-- 3 Draft -->
  ${skillStep(334, '3', 'Draft (missionspec-draft)', 'Name change, prioritize first outcome, and set R- / AC- criteria.')}
  ${downArrow(308, 396, 414)}

  <!-- 4 Task Breakdown -->
  ${skillStep(414, '4', 'Task Breakdown (missionspec-task-breakdown)', 'Map verifiable T- slices to criteria, checks, and DAG dependencies.')}
  ${downArrow(308, 476, 494)}

  <!-- 5 Review (Approval Gate Highlighted) -->
  <g transform="translate(48, 494)">
    <rect x="0" y="0" width="520" height="66" rx="9" fill="${t.accentSoftBg}" stroke="${t.accentSoftBorder}" stroke-width="2.4" />
    <rect x="14" y="15" width="34" height="34" rx="7" fill="${t.accentBg}" />
    <text x="31" y="37" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="15" fill="${t.accentText}">5</text>
    <text x="62" y="28" font-family="Inter" font-weight="700" font-size="15.5" fill="${t.ink}">Review (missionspec-review) · Approval Gate</text>
    <text x="62" y="49" font-family="JetBrains Mono" font-weight="500" font-size="11.5" fill="${t.accentSoftText}">Terminal: missionspec approve &lt;id&gt; --revision &lt;sha256&gt;</text>
  </g>
  ${downArrow(308, 560, 578)}

  <!-- 6 Implement -->
  ${skillStep(578, '6', 'Implement (missionspec-implement)', 'Claim fenced worktree writer; advance tasks &amp; record check attempts.')}
  ${biArrow(568, 632, 609)}
  ${laterBox(578, 'Assigned runner', 'Local project check (v1) or Liftoff workflow (later).', '', 'V1 + LATER')}
  ${downArrow(308, 640, 658)}

  <!-- 7 Archive -->
  ${skillStep(658, '7', 'Archive (missionspec-archive)', 'Verify fresh evidence, merge into canonical specs, release writer.')}

  <!-- Divider for Pause and Resume -->
  <line x1="48" y1="734" x2="1072" y2="734" stroke="${t.border}" stroke-width="1.5" />
  <text x="48" y="752" font-family="Inter" font-weight="600" font-size="12.5" fill="${t.inkSubtle}">AVAILABLE AT EVERY STEP ACROSS ALL SIX CLI &amp; DESKTOP CLIENTS</text>

  <!-- 8 Pause and Resume -->
  <g transform="translate(48, 762)">
    <rect x="0" y="0" width="520" height="42" rx="8" fill="${t.surface}" stroke="${t.borderStrong}" stroke-width="1.8" />
    <rect x="12" y="8" width="26" height="26" rx="5" fill="${t.accentBg}" />
    <text x="25" y="26" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="13" fill="${t.accentText}">8</text>
    <text x="48" y="26" font-family="Inter" font-weight="700" font-size="13.5" fill="${t.ink}">Pause &amp; Resume · Snapshot Git index &amp; files · Resume via Router</text>
  </g>
  ${biArrow(568, 632, 783)}
  <g transform="translate(632, 762)">
    <rect x="0" y="0" width="440" height="42" rx="8" fill="${t.laterBg}" stroke="${t.laterBorder}" stroke-width="1.8" stroke-dasharray="7,5" />
    <text x="18" y="26" font-family="Inter" font-weight="600" font-size="13.5" fill="${t.ink}">Mission Context · later — publish &amp; retrieve decisions</text>
  </g>
</svg>`;
}

export function renderSvgToPng(svgString, zoom = 2) {
  const resvg = new Resvg(svgString, {
    fitTo: {
      mode: 'zoom',
      value: zoom,
    },
    font: {
      fontFiles,
      loadSystemFonts: false,
      defaultFontFamily: 'Inter',
    },
  });
  return resvg.render().asPng();
}

export function renderAllAssets() {
  fs.mkdirSync(assetsDir, { recursive: true });

  const heroLightSvg = buildHeroSvg('light', 1280, 400);
  const heroDarkSvg = buildHeroSvg('dark', 1280, 400);
  const socialSvg = buildHeroSvg('dark', 1280, 640);
  const lifecycleLightSvg = buildLifecycleSvg('light');
  const lifecycleDarkSvg = buildLifecycleSvg('dark');

  fs.writeFileSync(path.join(assetsDir, 'missionspec-hero.svg'), heroLightSvg, 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'missionspec-lifecycle.svg'), lifecycleLightSvg, 'utf8');

  fs.writeFileSync(
    path.join(assetsDir, 'missionspec-hero-light.png'),
    renderSvgToPng(heroLightSvg, 2),
  );
  fs.writeFileSync(
    path.join(assetsDir, 'missionspec-hero-dark.png'),
    renderSvgToPng(heroDarkSvg, 2),
  );
  fs.writeFileSync(path.join(assetsDir, 'social-preview.png'), renderSvgToPng(socialSvg, 1));
  fs.writeFileSync(
    path.join(assetsDir, 'missionspec-lifecycle-light.png'),
    renderSvgToPng(lifecycleLightSvg, 2),
  );
  fs.writeFileSync(
    path.join(assetsDir, 'missionspec-lifecycle-dark.png'),
    renderSvgToPng(lifecycleDarkSvg, 2),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  renderAllAssets();
  process.stderr.write('Rendered MissionSpec SVG and PNG assets successfully.\n');
}
