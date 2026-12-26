import fs from 'node:fs';
import path from 'node:path';
import { findComponent, type ComponentInfo } from '../analyzer/components';
import { buildVariants, type Variant, type VariantOptions } from '../generator/variants';
import { collectNeeds, emit, type Helper } from '../generator/values';
import { buildGraph, type Dep, type DepGraph } from '../graph/graph';
import { findProjectRoot } from '../project';

export const GENERATED_MARKER = '@fixturist-generated';
export { fixturePathFor } from './paths';
import { fixturePathFor, stripExt } from './paths';

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export interface RenderInput {
  componentFile: string;
  fixtureFile: string;
  exportName: string;
  displayName: string;
  variants: Variant[];
  /** Components and hooks the component uses; adds `deps` and `mocks` sections. */
  deps?: Dep[];
}

/** Keeps object keys like "src/a.ts#useX" quoted, plain identifiers bare. */
const objKey = (k: string) => (IDENT.test(k) ? k : JSON.stringify(k));

export function renderFixtureFile(input: RenderInput): string {
  const { componentFile, fixtureFile, exportName, displayName, variants, deps = [] } = input;
  const mocked = deps.filter((d) => d.kind === 'hook' && d.defaultMode === 'mock' && d.mock);
  let rel = path.relative(path.dirname(fixtureFile), stripExt(componentFile)).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;

  const reserved = new Set(['Props', 'action', 'auto', 'instance', 'base', 'createElement', 'forwardRef', 'ComponentProps']);
  const localName = IDENT.test(displayName) && !reserved.has(displayName) ? displayName : 'Component';
  const needs = new Set<Helper>();
  for (const v of [...variants.map((x) => x.props), ...mocked.map((d) => d.mock!)]) collectNeeds(v, needs);

  const lines: string[] = [];
  lines.push(`// ${GENERATED_MARKER} — created by Fixturist from ${displayName}'s prop types.`);
  lines.push(`// Edit freely: Fixturist only rewrites this file when you run "Fixturist: Regenerate Fixtures".`);
  const reactValues = (['createElement', 'forwardRef'] as const).filter((h) => needs.has(h));
  lines.push(
    reactValues.length
      ? `import { ${reactValues.join(', ')}, type ComponentProps } from 'react';`
      : `import type { ComponentProps } from 'react';`,
  );
  lines.push(
    exportName === 'default'
      ? `import type ${localName} from '${rel}';`
      : `import type { ${exportName}${localName !== exportName ? ` as ${localName}` : ''} } from '${rel}';`,
  );
  lines.push('');
  lines.push(`type Props = ComponentProps<typeof ${localName}>;`);
  lines.push('');
  if (needs.has('action')) {
    lines.push(`/** Callback props log to the Fixturist "Actions" panel. */`);
    lines.push(`const action =`);
    lines.push(`  (name: string) =>`);
    lines.push(`  (...args: unknown[]): any =>`);
    lines.push(`    (globalThis as any).__fixturist?.action(name, args);`);
    lines.push('');
  }
  if (needs.has('instance')) {
    lines.push(`/** A class instance (store, model, service): the fields listed here, every other member a logged no-op. */`);
    lines.push(`const instance = (name: string, data: object): any => (globalThis as any).__fixturist?.instance(name, data) ?? data;`);
    lines.push('');
  }
  if (needs.has('auto')) {
    lines.push(`/** A lazy stand-in for values too deep or large to write out: safe to read from or call. Replace with real data if a preview needs it. */`);
    lines.push(`const auto = (path: string): any => (globalThis as any).__fixturist?.auto(path);`);
    lines.push('');
  }
  const usesBase = variants.some((v) => v.patch);
  if (usesBase) {
    lines.push(`/** Shared by every variant below that spreads \`...base\`. */`);
    lines.push(`const base = ${emit(variants[0].props, 0)} satisfies Props;`);
    lines.push('');
  }
  lines.push(`export default {`);
  lines.push(`  component: ${JSON.stringify(exportName)},`);
  lines.push(`  variants: {`);
  variants.forEach((v, i) => {
    const key = IDENT.test(v.name) ? v.name : JSON.stringify(v.name);
    let body: string;
    if (usesBase && i === 0) body = 'base';
    else if (usesBase && v.patch) {
      const fields = v.patch.map((p) => `${IDENT.test(p.key) ? p.key : JSON.stringify(p.key)}: ${emit(p.value, 2)}`);
      body = `{ ...base, ${fields.join(', ')} }`;
    } else body = emit(v.props, 2);
    lines.push(`    ${key}: ${body},`);
  });
  lines.push(`  } satisfies Record<string, Props>,`);
  if (deps.length > 0) {
    lines.push('');
    lines.push(`  /**`);
    lines.push(`   * How each component and hook ${displayName} uses renders in the preview.`);
    lines.push(`   *   components: "fixture" (real; required props left undefined are filled from its fixtures) | "real" | "stub"`);
    lines.push(`   *   hooks:      "real" | "mock" (returns the value in \`mocks\`, or generated data)`);
    lines.push(`   */`);
    lines.push(`  deps: {`);
    for (const d of deps) {
      lines.push(`    ${objKey(d.key)}: ${JSON.stringify(d.defaultMode)},${d.reason ? ` // ${d.reason}` : ''}`);
    }
    lines.push(`  },`);
  }
  if (mocked.length > 0) {
    lines.push('');
    lines.push(`  /** Return values for mocked hooks. Edit to change what ${displayName} receives. */`);
    lines.push(`  mocks: {`);
    for (const d of mocked) lines.push(`    ${objKey(d.key)}: () => (${emit(d.mock!, 2)}),`);
    lines.push(`  },`);
  }
  lines.push(`};`);
  lines.push('');
  return lines.join('\n');
}

export interface GenerateResult {
  fixtureFile: string;
  /** False when an existing fixture file was kept. */
  written: boolean;
  variants: string[];
}

/** Generates fixture source for a component that has already been analyzed. */
export function fixtureSourceFor(
  component: ComponentInfo,
  componentFile: string,
  opts: VariantOptions & { graph?: DepGraph } = {},
) {
  const fixtureFile = fixturePathFor(componentFile, component.exportName);
  const variants = buildVariants(component, opts);
  const projectRoot = findProjectRoot(componentFile);
  const graph = opts.graph ?? (projectRoot ? buildGraph(componentFile, projectRoot, opts) : undefined);
  const source = renderFixtureFile({
    componentFile,
    fixtureFile,
    exportName: component.exportName,
    displayName: component.displayName,
    variants,
    deps: graph?.deps,
  });
  return { fixtureFile, source, variants, graph };
}

/**
 * Ensures a fixture file exists for the component. Existing files are kept
 * (they may hold hand edits) unless `overwrite` is set.
 */
export function ensureFixtures(
  componentFile: string,
  exportName: string,
  opts: VariantOptions & { overwrite?: boolean } = {},
): GenerateResult {
  const fixtureFile = fixturePathFor(componentFile, exportName);
  if (fs.existsSync(fixtureFile) && !opts.overwrite) {
    return { fixtureFile, written: false, variants: [] };
  }
  const component = findComponent(componentFile, exportName);
  const { source, variants } = fixtureSourceFor(component, componentFile, opts);
  fs.writeFileSync(fixtureFile, source, 'utf8');
  return { fixtureFile, written: true, variants: variants.map((v) => v.name) };
}
