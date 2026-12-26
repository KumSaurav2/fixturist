import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { analysisOptions } from '../analyzer/program';
import { entryFiles } from '../setup/createSetup';

/**
 * Import cycles only work in the order the app loads them.
 *
 * In a cycle A → B → C → A, whichever module is imported first is evaluated last, so a module
 * in the cycle that calls an import at load time (`const X = lazyWithFallback(...)`) can hit
 * "Cannot access 'lazyWithFallback' before initialization" when the cycle is entered somewhere
 * else. The app enters each cycle at a fixed module; a preview enters it wherever the previewed
 * component happens to import it.
 *
 * This works out, for each cycle the component reaches, the module the app enters it at (by
 * walking the app's imports from its entry the way the browser evaluates them), so the preview
 * can import those modules first. Every module in a cycle is loaded anyway once the component
 * reaches it, so this changes only the order, never what gets loaded.
 */

interface FileImports {
  mtimeMs: number;
  /** Static value imports and re-exports, resolved, in source order. */
  static: string[];
  /** `import()` targets, resolved. */
  dynamic: string[];
}

const KEYWORD = /\b(import|export)\b/g;

/** Classifies each import specifier in `text` as static, dynamic or type-only, without a full parse. */
function scanImports(text: string): Array<{ spec: string; dynamic: boolean }> {
  const info = ts.preProcessFile(text, true, true);
  const out: Array<{ spec: string; dynamic: boolean }> = [];
  for (const ref of info.importedFiles) {
    // The `import` / `export` keyword this specifier belongs to.
    const window = text.slice(Math.max(0, ref.pos - 2000), ref.pos);
    let last: RegExpExecArray | undefined;
    for (const m of window.matchAll(KEYWORD)) last = m as RegExpExecArray;
    if (!last) {
      out.push({ spec: ref.fileName, dynamic: false }); // require('x')
      continue;
    }
    const clause = window.slice(last.index + last[0].length).trim();
    if (last[0] === 'import' && clause.startsWith('(')) {
      out.push({ spec: ref.fileName, dynamic: true });
      continue;
    }
    if (/^type\b/.test(clause) && !/^type\s*(from\b|,)/.test(clause)) continue; // import type / export type
    // import { type A, type B } from 'x' — every binding type-only.
    const braces = /^\{([^}]*)\}\s*from\s*["']?$/.exec(clause);
    if (braces) {
      const names = braces[1].split(',').map((s) => s.trim()).filter(Boolean);
      if (names.length > 0 && names.every((n) => /^type\s/.test(n))) continue;
    }
    out.push({ spec: ref.fileName, dynamic: false });
  }
  return out;
}

export class LoadOrder {
  private readonly files = new Map<string, FileImports>();
  private appOrder: Map<string, number> | undefined;
  private readonly options: ts.CompilerOptions;
  private readonly resolutionCache: ts.ModuleResolutionCache;

  constructor(private readonly projectRoot: string) {
    const entry = entryFiles(projectRoot)[0] ?? path.join(projectRoot, 'src', 'index.tsx');
    this.options = analysisOptions(entry).options;
    this.resolutionCache = ts.createModuleResolutionCache(projectRoot, (f) => f, this.options);
  }

  /** Forget a changed file (and the app order, which may depend on it). */
  invalidate(file: string): void {
    if (this.files.delete(path.resolve(file)) || /\.[cm]?[jt]sx?$/.test(file)) this.appOrder = undefined;
  }

  private isProjectCode(file: string): boolean {
    return (
      /\.[cm]?[jt]sx?$/.test(file) &&
      !file.endsWith('.d.ts') &&
      !/[\\/]node_modules[\\/]/.test(file) &&
      !path.relative(this.projectRoot, file).startsWith('..')
    );
  }

  private importsOf(file: string): FileImports {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
      return { mtimeMs, static: [], dynamic: [] };
    }
    const hit = this.files.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit;
    const entry: FileImports = { mtimeMs, static: [], dynamic: [] };
    for (const { spec, dynamic } of scanImports(fs.readFileSync(file, 'utf8'))) {
      const resolved = ts.resolveModuleName(spec, file, this.options, ts.sys, this.resolutionCache).resolvedModule;
      if (!resolved || resolved.isExternalLibraryImport) continue;
      const target = path.resolve(resolved.resolvedFileName);
      if (!this.isProjectCode(target)) continue;
      const list = dynamic ? entry.dynamic : entry.static;
      if (!list.includes(target)) list.push(target);
    }
    this.files.set(file, entry);
    return entry;
  }

  /**
   * The order the app first enters each module: a depth-first walk of static imports from the
   * entry (how ES modules evaluate), then each `import()` target once the static graph is done.
   */
  private order(): Map<string, number> {
    if (this.appOrder) return this.appOrder;
    const order = new Map<string, number>();
    const roots = entryFiles(this.projectRoot);
    for (let r = 0; r < roots.length; r++) {
      if (order.has(roots[r])) continue;
      order.set(roots[r], order.size);
      const stack: Array<{ file: string; next: number }> = [{ file: roots[r], next: 0 }];
      while (stack.length) {
        const top = stack[stack.length - 1];
        const imports = this.importsOf(top.file);
        if (top.next === 0) for (const d of imports.dynamic) if (!order.has(d)) roots.push(d);
        if (top.next >= imports.static.length) {
          stack.pop();
          continue;
        }
        const child = imports.static[top.next++];
        if (order.has(child)) continue;
        order.set(child, order.size);
        stack.push({ file: child, next: 0 });
      }
    }
    this.appOrder = order;
    return order;
  }

  /** Static imports reachable from `files` (including them). */
  private closure(files: string[]): string[] {
    const seen = new Set(files);
    const queue = [...files];
    while (queue.length) {
      for (const next of this.importsOf(queue.shift()!).static) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return [...seen];
  }

  /** Strongly connected components (import cycles) among `nodes`, by Tarjan's algorithm, iteratively. */
  private cycles(nodes: string[]): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const out: string[][] = [];
    let counter = 0;
    for (const start of nodes) {
      if (index.has(start)) continue;
      const work: Array<{ node: string; next: number }> = [{ node: start, next: 0 }];
      index.set(start, counter);
      low.set(start, counter++);
      stack.push(start);
      onStack.add(start);
      while (work.length) {
        const frame = work[work.length - 1];
        const edges = this.importsOf(frame.node).static;
        if (frame.next < edges.length) {
          const w = edges[frame.next++];
          if (!index.has(w)) {
            index.set(w, counter);
            low.set(w, counter++);
            stack.push(w);
            onStack.add(w);
            work.push({ node: w, next: 0 });
          } else if (onStack.has(w)) {
            low.set(frame.node, Math.min(low.get(frame.node)!, index.get(w)!));
          }
          continue;
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1].node;
          low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!));
        }
        if (low.get(frame.node) === index.get(frame.node)) {
          const scc: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            scc.push(w);
          } while (w !== frame.node);
          if (scc.length > 1) out.push(scc);
        }
      }
    }
    return out;
  }

  /**
   * Modules to import before `files` (the component, and any project files the preview imports
   * ahead of it, like the setup file) so every import cycle they reach is entered where the app
   * enters it, in the app's order. Empty when there are no cycles (or none of a cycle's modules
   * is reachable from the app's entry, so its order is unknown).
   */
  preloadsFor(files: string | string[]): string[] {
    const roots = (Array.isArray(files) ? files : [files]).map((f) => path.resolve(f));
    const order = this.order();
    const picks: Array<{ file: string; at: number }> = [];
    for (const scc of this.cycles(this.closure(roots))) {
      let best: { file: string; at: number } | undefined;
      for (const m of scc) {
        const at = order.get(m);
        if (at !== undefined && (!best || at < best.at)) best = { file: m, at };
      }
      if (best) picks.push(best);
    }
    return picks.sort((a, b) => a.at - b.at).map((p) => p.file);
  }
}
