import fs from 'node:fs';
import path from 'node:path';

const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs', 'vite.config.cts'];

/**
 * Nearest directory above `file` that holds a Vite config, or a package.json
 * that depends on vite. Stops at `stopAt` if given.
 */
export function findProjectRoot(file: string, stopAt?: string): string | undefined {
  let dir = path.dirname(path.resolve(file));
  const stop = stopAt ? path.resolve(stopAt) : undefined;
  let pkgFallback: string | undefined;
  for (;;) {
    if (VITE_CONFIGS.some((c) => fs.existsSync(path.join(dir, c)))) return dir;
    const pkg = path.join(dir, 'package.json');
    if (!pkgFallback && fs.existsSync(pkg)) {
      try {
        const json = JSON.parse(fs.readFileSync(pkg, 'utf8'));
        if (json.dependencies?.vite || json.devDependencies?.vite) pkgFallback = dir;
      } catch {
        /* ignore malformed package.json */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir || dir === stop) return pkgFallback;
    dir = parent;
  }
}

/** Stable, project-relative id for an export: "src/hooks/useUser.ts#useUser". */
export function depKey(projectRoot: string, file: string, exportName: string): string {
  return `${path.relative(projectRoot, file).split(path.sep).join('/')}#${exportName}`;
}

/**
 * The project's date-time string format, e.g. yyyy-MM-dd HH:mm:ss (date-fns) or
 * YYYY-MM-DD HH:mm:ss (moment/dayjs), found as the most common format literal in its
 * source. Generated date-like strings use it so the app's own parsing accepts them.
 * Undefined means ISO 8601.
 */
const dateFormatCache = new Map<string, string | undefined>();
const FORMAT_LITERAL = /['"`]((?:yyyy|YYYY)-MM-(?:dd|DD)(?:[ T]|'T')HH:mm(?::ss)?)['"`]/g;

export function projectDateFormat(projectRoot: string, maxFiles = 20000): string | undefined {
  if (dateFormatCache.has(projectRoot)) return dateFormatCache.get(projectRoot);
  const counts = new Map<string, number>();
  let seen = 0;
  const src = fs.existsSync(path.join(projectRoot, 'src')) ? path.join(projectRoot, 'src') : projectRoot;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen > maxFiles) return;
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.(test|spec|fixture)\./.test(e.name)) {
        seen++;
        const text = fs.readFileSync(p, 'utf8');
        if (!text.includes('HH:mm')) continue;
        for (const m of text.matchAll(FORMAT_LITERAL)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
      }
    }
  };
  walk(src);
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  dateFormatCache.set(projectRoot, best);
  return best;
}

/** Formats a date with the yyyy/YYYY, MM, dd/DD, HH, mm, ss tokens (UTC). */
export function formatDate(date: Date, format: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return format
    .replace(/'T'/g, 'T')
    .replace(/yyyy|YYYY/, String(date.getUTCFullYear()))
    .replace('MM', pad(date.getUTCMonth() + 1))
    .replace(/dd|DD/, pad(date.getUTCDate()))
    .replace('HH', pad(date.getUTCHours()))
    .replace('mm', pad(date.getUTCMinutes()))
    .replace('ss', pad(date.getUTCSeconds()));
}
