import { writeFile } from 'node:fs/promises';
import { foundation, darkFoundation, VALUE_COLOR_STOPS } from '../lib/design/tokens.ts';
const gradient = VALUE_COLOR_STOPS.map(({ value, color }) => `${color} ${(value + 2) / 4 * 100}%`).join(', ');
const darkBlock = Object.entries(darkFoundation).map(([name, value]) => `  --${name}: ${value};`).join('\n');
const css = `/* Generated from lib/design/tokens.ts. Run node scripts/generate-design-tokens.mjs. */
:root {
${Object.entries(foundation).map(([name, value]) => `  --${name}: ${value};`).join('\n')}
  --value-gradient: linear-gradient(90deg, ${gradient});
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${darkBlock.replace(/^/gm, '  ')}
  }
}

:root[data-theme="dark"] {
${darkBlock}
}

@media (prefers-contrast: more) {
  :root:not([data-theme="dark"]) {
    --text-secondary: rgba(60, 60, 67, 0.88);
    --text-muted: rgba(60, 60, 67, 0.84);
    --border-default: rgba(60, 60, 67, 0.34);
  }
}

@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --text-secondary: rgba(235, 235, 245, 0.88);
    --text-muted: rgba(235, 235, 245, 0.82);
    --border-default: rgba(142, 142, 147, 0.72);
  }
}

@media (prefers-contrast: more) {
  :root[data-theme="dark"] {
    --text-secondary: rgba(235, 235, 245, 0.88);
    --text-muted: rgba(235, 235, 245, 0.82);
    --border-default: rgba(142, 142, 147, 0.72);
  }
}
`;
await writeFile(new URL('../app/design-foundation.css', import.meta.url), css);
