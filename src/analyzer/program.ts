import ts from 'typescript';
import path from 'node:path';

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  esModuleInterop: true,
  skipLibCheck: true,
  allowJs: true,
  noEmit: true,
};

interface ParsedConfig {
  configPath?: string;
  options: ts.CompilerOptions;
  fileNames: string[];
}

function parseConfig(configPath: string): ts.ParsedCommandLine | undefined {
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) return undefined;
  return ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath), undefined, configPath);
}

const norm = (p: string) => path.resolve(p).toLowerCase();

/**
 * Finds the compiler options that apply to `fileName`. Handles the Vite
 * template layout where tsconfig.json only holds `references` to
 * tsconfig.app.json / tsconfig.node.json.
 */
export function resolveConfigFor(fileName: string): ParsedConfig {
  const configPath = ts.findConfigFile(path.dirname(fileName), ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) return { options: DEFAULT_OPTIONS, fileNames: [] };

  const root = parseConfig(configPath);
  if (!root) return { configPath, options: DEFAULT_OPTIONS, fileNames: [] };

  const target = norm(fileName);
  const includes = (cfg: ts.ParsedCommandLine) => cfg.fileNames.some((f) => norm(f) === target);

  if (includes(root)) return { configPath, options: root.options, fileNames: root.fileNames };

  for (const ref of root.projectReferences ?? []) {
    const refPath = ts.resolveProjectReferencePath(ref);
    const parsed = parseConfig(refPath);
    if (parsed && includes(parsed)) {
      return { configPath: refPath, options: parsed.options, fileNames: parsed.fileNames };
    }
  }
  return { configPath, options: { ...DEFAULT_OPTIONS, ...root.options }, fileNames: [] };
}

const cache = new Map<string, ts.Program>();
const hosts = new Map<string, ts.CompilerHost>();

/** Parsed source files, reused across programs until the file's mtime changes. */
const sourceCache = new Map<string, { mtimeMs: number; target: ts.ScriptTarget; sf: ts.SourceFile }>();

function mtime(file: string): number {
  try {
    return ts.sys.getModifiedTime?.(file)?.getTime() ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Compiler host that keeps parsed files (React types, node_modules typings, every
 * unchanged project file) between analyses. Without it each Preview re-parses
 * everything the component imports, which is slow in large repos.
 */
function cachingHost(options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreate) => {
    const target = typeof languageVersionOrOptions === 'object' ? languageVersionOrOptions.languageVersion : languageVersionOrOptions;
    const m = mtime(fileName);
    const hit = sourceCache.get(fileName);
    if (hit && hit.mtimeMs === m && hit.target === target && !shouldCreate) return hit.sf;
    const sf = original(fileName, languageVersionOrOptions, onError, shouldCreate);
    if (sf) sourceCache.set(fileName, { mtimeMs: m, target, sf });
    return sf;
  };
  return host;
}

let pinned: ts.Program | undefined;

/**
 * Use one pre-built Program (e.g. for a whole project) for every analysis of files it
 * contains. Used by the audit script; pass undefined to go back to per-file programs.
 */
export function pinProgram(program: ts.Program | undefined): void {
  pinned = program;
}

/** Compiler options Fixturist analyses with for files under `fileName`'s tsconfig. */
export function analysisOptions(fileName: string): { key: string; options: ts.CompilerOptions } {
  const cfg = resolveConfigFor(fileName);
  return {
    key: cfg.configPath ?? '<default>',
    options: {
      ...cfg.options,
      noEmit: true,
      // Project-reference flags make createProgram expect built outputs.
      composite: false,
      incremental: false,
      tsBuildInfoFile: undefined,
    },
  };
}

/**
 * Creates (or incrementally updates) a Program rooted at just this file.
 * Rooting at a single file keeps analysis fast: only its imports get loaded.
 */
export function getProgram(fileName: string): ts.Program {
  if (pinned?.getSourceFile(fileName)) return pinned;
  const { key, options } = analysisOptions(fileName);
  let host = hosts.get(key);
  if (!host) {
    host = cachingHost(options);
    hosts.set(key, host);
  }
  const old = cache.get(key);
  const program = ts.createProgram({ rootNames: [fileName], options, host, oldProgram: old });
  cache.set(key, program);
  return program;
}

export function clearProgramCache(): void {
  cache.clear();
  hosts.clear();
  sourceCache.clear();
}
