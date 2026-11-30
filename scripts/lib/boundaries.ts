// Boundary rules (Requirement 7): where vendor SDKs may be imported, and the skeleton's public entry.
// Imports are found by a real parse. Package aliases (`"oai": "npm:openai"`), createRequire and
// module.require, paths into node_modules, absolute paths and `#` subpath imports are all followed back
// to what they load; an import whose specifier isn't a constant string is reported, because it can't be checked.
import path from "node:path";
import ts from "typescript";

export type RuleId = "model-vendor-sdk" | "elevenlabs-server-sdk" | "elevenlabs-browser-sdk" | "skeleton-internals" | "dynamic-import";

export interface Violation {
  file: string;
  line: number;
  specifier: string;
  rule: RuleId;
  message: string;
}

export interface Rule {
  id: Exclude<RuleId, "skeleton-internals" | "dynamic-import">;
  /** Exact package names, or "@scope/*" for a whole scope. */
  packages: readonly string[];
  /** Repo-relative folder prefixes (with trailing slash) where the import is allowed. */
  allowedUnder: readonly string[];
  message: string;
}

export const PROVIDERS_DIR = "packages/skeleton/src/gateway/providers/";
export const SEANCE_APP_DIR = "apps/seance/src/app/";
export const SKELETON_DIR = "packages/skeleton";
export const SKELETON_PACKAGE = "@ossuary/skeleton";

/** The one list of restricted packages. Order matters: the first matching rule wins. */
export const RESTRICTED: readonly Rule[] = [
  {
    id: "elevenlabs-browser-sdk",
    packages: ["@elevenlabs/react", "@elevenlabs/client"],
    allowedUnder: [SEANCE_APP_DIR],
    message: `the ElevenLabs browser SDK is allowed only under ${SEANCE_APP_DIR} (D-18)`,
  },
  {
    id: "elevenlabs-server-sdk",
    packages: ["@elevenlabs/*", "@11labs/*", "elevenlabs"],
    allowedUnder: [],
    message: "the ElevenLabs server SDK is not allowed; fetch signed URLs with plain fetch in packages/skeleton/src/harness/voice/ (D-18, D-21)",
  },
  {
    id: "model-vendor-sdk",
    packages: [
      "@anthropic-ai/*",
      "openai",
      "@openai/*",
      "@google/genai",
      "@google/generative-ai",
      "@google-cloud/vertexai",
      "@mistralai/*",
      "cohere-ai",
      "groq-sdk",
      "@ai-sdk/*",
      "@aws-sdk/client-bedrock-runtime",
      "@huggingface/inference",
      "together-ai",
      "@deepseek/*",
      "@xai/*",
      "ollama",
    ],
    allowedUnder: [PROVIDERS_DIR],
    message: `model vendor SDKs may be imported only in ${PROVIDERS_DIR} (MODEL-01)`,
  },
];

/**
 * Files that may import a specifier that isn't a constant string, and why. Everywhere else such an import
 * is reported, since the lint can't tell what it loads. The gateway providers may always do it.
 */
export const DYNAMIC_IMPORT_ALLOWED: Readonly<Record<string, string>> = {
  "packages/skeleton/src/evals/run.ts": "loads an app's evals/eval.config.ts by path (D-99)",
  "packages/skeleton/src/test-apps.test.ts": "loads each test app by folder name (D-114)",
  "packages/skeleton/src/workers/bundle-files.ts": "loads an app's next.config.ts by path to read its tracing includes (D-173)",
};

/** The package a bare specifier refers to, or null for relative, absolute, URL and node: specifiers. */
export function packageName(specifier: string): string | null {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || specifier.includes(":") || specifier.includes("\\")) {
    return null;
  }
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  return parts[0] ?? null;
}

export function matchesPackage(pkg: string, pattern: string): boolean {
  if (pattern.endsWith("/*")) return pkg.startsWith(pattern.slice(0, -1));
  return pkg === pattern;
}

export function ruleFor(pkg: string): Rule | undefined {
  return RESTRICTED.find((rule) => rule.packages.some((pattern) => matchesPackage(pkg, pattern)));
}

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export interface FoundImport {
  /** The module specifier; for a non-constant one, the expression's source text. */
  specifier: string;
  line: number;
  /** False when the specifier isn't a constant string, so the lint can't tell what it loads. */
  constant: boolean;
}

const MODULE_BUILTINS = new Set(["module", "node:module"]);

/** Every module the file imports or requires, by a real parse (strings and comments are ignored). */
export function findImports(fileName: string, text: string): FoundImport[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  // First pass: `const` initialisers (for constant folding), local names of createRequire, and names
  // bound to a require function (`const r = createRequire(import.meta.url)`, `const r = require`).
  const consts = new Map<string, ts.Expression | null>();
  const createRequireNames = new Set(["createRequire"]);
  const declared: ts.VariableDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && MODULE_BUILTINS.has(node.moduleSpecifier.text)) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) if ((el.propertyName ?? el.name).text === "createRequire") createRequireNames.add(el.name.text);
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      declared.push(node);
      if (node.parent.flags & ts.NodeFlags.Const) consts.set(node.name.text, consts.has(node.name.text) ? null : node.initializer);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const unwrap = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    return e;
  };
  const isCreateRequire = (callee: ts.Expression): boolean => {
    const c = unwrap(callee);
    return (ts.isIdentifier(c) && createRequireNames.has(c.text)) || (ts.isPropertyAccessExpression(c) && c.name.text === "createRequire");
  };
  const requireNames = new Set(["require"]);
  const isRequireFn = (e: ts.Expression): boolean => {
    const c = unwrap(e);
    if (ts.isIdentifier(c)) return requireNames.has(c.text);
    if (ts.isPropertyAccessExpression(c)) return c.name.text === "require";
    return ts.isCallExpression(c) && isCreateRequire(c.expression);
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of declared) {
      const name = (d.name as ts.Identifier).text;
      if (!requireNames.has(name) && isRequireFn(d.initializer!)) {
        requireNames.add(name);
        changed = true;
      }
    }
  }

  /** The string an expression always evaluates to, or undefined when it isn't constant. */
  const constant = (node: ts.Expression, depth = 0): string | undefined => {
    if (depth > 20) return undefined;
    const e = unwrap(node);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isNumericLiteral(e)) return e.text;
    if (ts.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const span of e.templateSpans) {
        const v = constant(span.expression, depth + 1);
        if (v === undefined) return undefined;
        out += v + span.literal.text;
      }
      return out;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = constant(e.left, depth + 1);
      const r = l === undefined ? undefined : constant(e.right, depth + 1);
      return r === undefined ? undefined : l! + r;
    }
    if (ts.isIdentifier(e)) {
      const init = consts.get(e.text);
      return init ? constant(init, depth + 1) : undefined;
    }
    return undefined;
  };

  const found: FoundImport[] = [];
  const add = (node: ts.Expression | undefined): void => {
    if (!node) return;
    const value = constant(node);
    found.push(value === undefined ? { specifier: node.getText(sf).slice(0, 120), line: lineOf(node), constant: false } : { specifier: value, line: lineOf(node), constant: true });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequireFn(node.expression)) add(node.arguments[0]);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      add(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export interface CheckContext {
  /** Keys of the skeleton package's `exports`, such as ".", "./ui". */
  skeletonExports: readonly string[];
  /** Package aliases declared anywhere in the repo: alias name → the package it installs. */
  aliases?: ReadonlyMap<string, string>;
  /**
   * Resolve a `#` subpath import for a file: its targets, with relative targets made repo-relative, or null
   * when no package.json `imports` entry matches.
   */
  resolveSubpath?: (file: string, specifier: string) => string[] | null;
}

/** The package a path into node_modules loads, such as `../node_modules/openai/index.js` → openai. */
function nodeModulesPackage(p: string): string | null {
  const i = p.lastIndexOf("node_modules/");
  return i === -1 ? null : packageName(p.slice(i + "node_modules/".length));
}

/** An absolute path or file: URL as a POSIX path, or null for anything else. */
function absolutePath(specifier: string): string | null {
  let s = specifier;
  if (/^file:/i.test(s)) s = decodeURIComponent(s.replace(/^file:(\/\/[^/]*)?/i, ""));
  s = s.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(s)) s = s.slice(2);
  return s.startsWith("/") ? path.posix.normalize(s) : null;
}

/** Check one file. `file` is a repo-relative POSIX path. */
export function checkFile(file: string, text: string, ctx: CheckContext): Violation[] {
  const violations: Violation[] = [];
  const inApp = /^(apps|examples)\/[^/]+\//.test(file); // examples/ apps follow the same rule (D-96)
  const internals = (specifier: string, line: number, message = `apps import the skeleton only as ${SKELETON_PACKAGE}, never by path (ARCH-02)`) =>
    violations.push({ file, line, specifier, rule: "skeleton-internals", message });
  const vendor = (pkg: string | null, specifier: string, line: number, via = ""): void => {
    const rule = pkg ? ruleFor(pkg) : undefined;
    if (rule && !rule.allowedUnder.some((prefix) => file.startsWith(prefix))) violations.push({ file, line, specifier, rule: rule.id, message: `${rule.message}${via}` });
  };

  /** Check one specifier. A relative one resolves against `fromDir` (the file's folder, or a package's for `#` targets). */
  const check = (specifier: string, line: number, fromDir: string, shown = specifier): void => {
    if (specifier.startsWith("#")) {
      const targets = ctx.resolveSubpath?.(file, specifier) ?? null;
      if (targets === null) {
        if (inApp) internals(shown, line, "a # subpath import with no package.json imports entry can't be checked (ARCH-02)");
        return;
      }
      for (const t of targets) {
        if (t.startsWith("#")) internals(`${shown} → ${t}`, line, "a # subpath import that maps to another # import can't be checked (ARCH-02)");
        else check(t, line, "", `${shown} → ${t}`);
      }
      return;
    }
    const abs = absolutePath(specifier);
    if (abs !== null) {
      vendor(nodeModulesPackage(abs), shown, line, " (imported by path)");
      if (inApp && /(^|\/)packages\/skeleton(\/|$)/.test(abs)) internals(shown, line);
      return;
    }
    if (specifier.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(fromDir, specifier));
      vendor(nodeModulesPackage(resolved), shown, line, " (imported by path)");
      if (inApp && (resolved === SKELETON_DIR || resolved.startsWith(`${SKELETON_DIR}/`))) internals(shown, line);
      return;
    }
    const pkg = packageName(specifier);
    if (!pkg) return;
    const real = ctx.aliases?.get(pkg);
    if (real && real !== pkg) vendor(real, shown, line, ` ("${pkg}" is an alias of ${real})`);
    else vendor(pkg, shown, line);
    if (inApp && pkg === SKELETON_PACKAGE && specifier !== SKELETON_PACKAGE) {
      const sub = `./${specifier.slice(SKELETON_PACKAGE.length + 1)}`;
      if (!ctx.skeletonExports.includes(sub)) internals(shown, line, `${sub} is not in ${SKELETON_PACKAGE}'s exports; import from ${SKELETON_PACKAGE} (ARCH-02, D-07)`);
    }
  };

  for (const { specifier, line, constant } of findImports(file, text)) {
    if (constant) check(specifier, line, path.posix.dirname(file));
    else if (!file.startsWith(PROVIDERS_DIR) && !Object.hasOwn(DYNAMIC_IMPORT_ALLOWED, file)) {
      violations.push({
        file,
        line,
        specifier,
        rule: "dynamic-import",
        message: "an import or require whose specifier isn't a constant string can't be checked; use a string literal (MODEL-01, ARCH-02)",
      });
    }
  }
  return violations;
}

/** An `npm:` alias's target package: `npm:openai@7` → openai, `npm:@anthropic-ai/sdk` → @anthropic-ai/sdk. */
export function aliasTarget(version: unknown): string | null {
  if (typeof version !== "string" || !version.startsWith("npm:")) return null;
  const spec = version.slice(4);
  const at = spec.indexOf("@", 1);
  return packageName(at === -1 ? spec : spec.slice(0, at));
}

const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

/** The `npm:` aliases a package.json declares, as [alias, target, line]. */
export function packageAliases(text: string): [alias: string, target: string, line: number][] {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return [];
  }
  const out: [string, string, number][] = [];
  for (const field of DEP_FIELDS) {
    const deps = pkg[field];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, version] of Object.entries(deps as Record<string, unknown>)) {
      const target = aliasTarget(version);
      if (target) out.push([name, target, text.slice(0, Math.max(0, text.indexOf(`"${name}"`))).split("\n").length]);
    }
  }
  return out;
}

/** Violations for a manifest that aliases a restricted package: the alias hides the real name from the lint. */
export function aliasViolations(file: string, aliases: readonly [alias: string, target: string, line: number][]): Violation[] {
  return aliases.flatMap(([alias, target, line]) => {
    const rule = ruleFor(target);
    return rule ? [{ file, line, specifier: `${alias} → npm:${target}`, rule: rule.id, message: `a package alias hides ${target}; declare it by its own name (${rule.message})` }] : [];
  });
}

/** Match a `#` specifier against a package.json `imports` field (exact keys, then one-`*` patterns). */
export function resolveImportsField(imports: unknown, specifier: string): string[] | null {
  if (!imports || typeof imports !== "object") return null;
  const map = imports as Record<string, unknown>;
  const strings = (target: unknown, star?: string): string[] => {
    if (typeof target === "string") return [star === undefined ? target : target.replaceAll("*", star)];
    if (Array.isArray(target)) return target.flatMap((t) => strings(t, star));
    if (target && typeof target === "object") return Object.values(target).flatMap((t) => strings(t, star));
    return [];
  };
  if (Object.hasOwn(map, specifier)) return strings(map[specifier]);
  for (const [key, target] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (specifier.startsWith(head) && specifier.endsWith(tail) && specifier.length >= key.length - 1) {
      return strings(target, specifier.slice(head.length, specifier.length - tail.length));
    }
  }
  return null;
}

/** Read the export keys of a package.json `exports` field. */
export function exportKeys(exportsField: unknown): string[] {
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return ["."];
  if (exportsField && typeof exportsField === "object") {
    const keys = Object.keys(exportsField);
    return keys.some((k) => k.startsWith(".")) ? keys.filter((k) => k.startsWith(".")) : ["."];
  }
  return [];
}
