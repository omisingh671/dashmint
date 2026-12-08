import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');

const SPACING_PREFIX_RE =
  /\b((?:w|h|min-w|max-w|min-h|max-h|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap))-\[(\d+)px\]/g;
const GRADIENT_RE = /\bbg-gradient-to-([trbl]{1,2})\b/g;
const SCROLLBAR_RE = /\[scrollbar-width:none\]/g;
const FLEX_SHRINK_RE = /\bflex-shrink-0\b/g;
const FLEX_GROW_RE = /\bflex-grow\b/g;

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(tsx|ts|jsx|js|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const issues = [];

for (const file of walk(srcDir)) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const rel = path.relative(path.resolve(__dirname, '..'), file);

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;

    for (const m of line.matchAll(GRADIENT_RE)) {
      issues.push(`${rel}:${lineNo} Use "bg-linear-to-${m[1]}" instead of "${m[0]}"`);
    }

    for (const m of line.matchAll(SPACING_PREFIX_RE)) {
      const px = Number(m[2]);
      if (px % 2 === 0 && px > 0) {
        const scale = px / 4;
        issues.push(`${rel}:${lineNo} Use "${m[1]}-${scale}" instead of "${m[0]}"`);
      }
    }

    for (const m of line.matchAll(SCROLLBAR_RE)) {
      issues.push(`${rel}:${lineNo} Use "scrollbar-none" instead of "${m[0]}"`);
    }

    for (const m of line.matchAll(FLEX_SHRINK_RE)) {
      issues.push(`${rel}:${lineNo} Use "shrink-0" instead of "${m[0]}"`);
    }

    for (const m of line.matchAll(FLEX_GROW_RE)) {
      issues.push(`${rel}:${lineNo} Use "grow" instead of "${m[0]}"`);
    }
  });
}

if (issues.length > 0) {
  console.error('Found non-canonical Tailwind CSS v4 classes:\n' + issues.map(i => `  - ${i}`).join('\n'));
  process.exit(1);
}

console.log('Tailwind CSS v4 canonical check passed (0 issues).');
