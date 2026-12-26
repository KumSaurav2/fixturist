import fs from 'node:fs';
import path from 'node:path';

export function stripExt(file: string): string {
  return file.replace(/\.(tsx|ts|jsx|js)$/, '');
}

/**
 * Button.tsx  + Button (or default) -> Button.fixture.ts
 * Cards.tsx   + UserCard            -> Cards.UserCard.fixture.ts
 */
export function fixturePathFor(componentFile: string, exportName: string): string {
  const dir = path.dirname(componentFile);
  const base = path.basename(stripExt(componentFile));
  const suffix = exportName === 'default' || exportName === base ? '' : `.${exportName}`;
  const preferred = path.join(dir, `${base}${suffix}.fixture.ts`);
  // Some projects already use *.fixture.ts for other things (API response fixtures…).
  // Never read or edit those: fall back to *.fixturist.ts.
  if (fs.existsSync(preferred) && !isFixturistFile(preferred)) {
    return path.join(dir, `${base}${suffix}.fixturist.ts`);
  }
  return preferred;
}

/** A fixture file Fixturist created (marker) or one in its format (`variants`). */
export function isFixturistFile(file: string): boolean {
  try {
    const head = fs.readFileSync(file, 'utf8');
    return head.includes('@fixturist-generated') || /\bvariants\s*:/.test(head);
  } catch {
    return false;
  }
}
