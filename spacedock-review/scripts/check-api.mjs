#!/usr/bin/env node
// API check: the committed shared/generated/review-api.d.ts is exactly what the generator makes from
// openapi/review-api.json, and no source file spells a Review service path by hand: paths live in
// shared/review-paths.ts, where each use is checked against the generated types.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
// The package to check: this one, or the folder given as the first argument (the tests use a copy).
const root = resolve(process.argv[2] ?? here);
const problems = [];

const SPEC = "openapi/review-api.json";
const GENERATED = "shared/generated/review-api.d.ts";
const PATHS_MODULE = "shared/review-paths.ts";

// ------------------------------------------------------------------ generated file
const out = mkdtempSync(join(tmpdir(), "sdr-api-"));
try {
  const fresh = join(out, "review-api.d.ts");
  execFileSync(process.execPath, [join(here, "node_modules/openapi-typescript/bin/cli.js"), join(root, SPEC), "-o", fresh], {
    stdio: "pipe",
  });
  if (!existsSync(join(root, GENERATED))) {
    problems.push(`${GENERATED} is missing; run \`npm run gen:api\``);
  } else if (!readFileSync(fresh).equals(readFileSync(join(root, GENERATED)))) {
    problems.push(`${GENERATED} differs from what ${SPEC} generates; run \`npm run gen:api\` and commit the result`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

// ------------------------------------------------------------------ hand-written paths
// The rule: a Review service path (`/api/…`, `/.well-known/…`, `/r/…`) reaches executable code only through
// PATHS in shared/review-paths.ts, whose every use is checked against the generated types. So no text the code
// builds may be such a path. The syntax tree is read, not the source text:
//   - every string the code builds is worked out as far as the source gives it: a literal, a template, a `+`
//     chain, `.concat()`, an array `.join()`, and a constant named in any of these, in this file or another;
//   - a value that starts with a service path is one, and so is a service path right after a part only known
//     at run time (`${origin}/api/…`), and the pathname of a whole address ("https://host/api/…");
//   - where a value is used as an address (`new URL(value, base)`, `fetch(value)`) it is resolved as one, so
//     "api/…" and "./api/…" count too.
// Comments are not in the tree. A pattern that only recognises a link (a regular expression) builds no path.
// A sentence that names a path or an address (help text, an example) is not a path either: it has spaces.
const SERVICE_PATH = /^\/(?:api|\.well-known|r)\//;
const ABSOLUTE = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\//;
/** Stands for a part of a string that is only known at run time. Not a character an address is written with. */
const UNKNOWN = "\uE000";
const BASE = "https://base.invalid/";

function sources(dir) {
  const found = [];
  for (const name of readdirSync(join(root, dir))) {
    const file = dir === "." ? name : `${dir}/${name}`;
    if (statSync(join(root, file)).isDirectory()) {
      if (dir !== "." || ["client", "server", "shared"].includes(name)) found.push(...sources(file));
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      found.push(file);
    }
  }
  return found;
}

const scanned = sources(".").filter((file) => file !== PATHS_MODULE);
// Names are followed to their declarations, across files. Nothing is typechecked, so no library is loaded.
const program = ts.createProgram({
  rootNames: [...scanned, PATHS_MODULE].map((file) => join(root, file)),
  options: {
    noLib: true,
    noResolve: true,
    types: [],
    noEmit: true,
    allowJs: false,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  },
});
const checker = program.getTypeChecker();
const sameFile = (a, b) => resolve(a) === resolve(b);
const allowed = (sourceFile) =>
  sameFile(sourceFile.fileName, join(root, PATHS_MODULE)) || sourceFile.isDeclarationFile;

/** `node` without the wrappers that do not change its value: parentheses, `as`, `satisfies`, `!`. */
function bare(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

const isPlus = (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
const isText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const isMethodCall = (node, name) =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name;

/** Whether `node` builds a string from parts this check can read. */
const isBuilt = (node) =>
  isText(node) || ts.isTemplateExpression(node) || isPlus(node) || isMethodCall(node, "concat") || isMethodCall(node, "join");

/** The constant a name stands for, when the source gives it: the initializer of a `const`, a property or an enum member. */
function constantOf(node) {
  let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.declarations?.[0];
  if (!declaration || allowed(declaration.getSourceFile())) return undefined;
  if (ts.isVariableDeclaration(declaration)) {
    const isConst = ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const;
    return isConst ? declaration.initializer : undefined;
  }
  if (ts.isPropertyAssignment(declaration) || ts.isEnumMember(declaration)) return declaration.initializer;
  return undefined;
}

/**
 * The value of a string expression, as far as the source gives it. Each part only known at run time is one
 * UNKNOWN. A name that comes from PATHS, or from anywhere this check cannot read, is such a part.
 */
function valueOf(node, seen = new Set()) {
  node = bare(node);
  if (isText(node)) return node.text;
  if (ts.isNumericLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => valueOf(span.expression, seen) + span.literal.text).join("");
  }
  if (isPlus(node)) return valueOf(node.left, seen) + valueOf(node.right, seen);
  if (isMethodCall(node, "concat")) {
    return valueOf(node.expression.expression, seen) + node.arguments.map((argument) => valueOf(argument, seen)).join("");
  }
  if (isMethodCall(node, "join")) {
    const list = bare(node.expression.expression);
    const separator = node.arguments.length ? valueOf(node.arguments[0], seen) : ",";
    if (ts.isArrayLiteralExpression(list) && !list.elements.some(ts.isSpreadElement)) {
      return list.elements.map((element) => valueOf(element, seen)).join(separator);
    }
    return UNKNOWN;
  }
  if (ts.isConditionalExpression(node)) {
    // Either branch may be the value; both are checked on their own, and here neither is known.
    return UNKNOWN;
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const constant = constantOf(node);
    if (constant && !seen.has(constant)) {
      seen.add(constant);
      const value = valueOf(constant, seen);
      seen.delete(constant);
      return value;
    }
  }
  return UNKNOWN;
}

/** The pathname of `value` resolved as an address, or null when it is not one. */
function pathnameOf(value) {
  try {
    return new URL(value, BASE).pathname;
  } catch {
    return null;
  }
}

/** Whether `value` is, or holds, a service path. `asAddress`: the code uses it as an address. */
function isServicePath(value, asAddress) {
  // No address has a space in it: a value with one is a sentence that names a path, unless it is used as an address.
  if (/\s/.test(value) && !asAddress) return false;
  // A service path right after a part only known at run time: `${origin}/api/…`.
  if (value.split(UNKNOWN).slice(1).some((part) => SERVICE_PATH.test(part))) return true;
  if (value.startsWith(UNKNOWN)) return false;
  if (asAddress || ABSOLUTE.test(value)) return SERVICE_PATH.test(pathnameOf(value) ?? "");
  return SERVICE_PATH.test(value);
}

/** Whether `node` is the address argument of `new URL(…)` or of a call to `fetch`. */
function isAddressArgument(node) {
  let parent = node.parent;
  while (parent && bare(parent) !== parent) parent = parent.parent;
  if (!parent || !(ts.isNewExpression(parent) || ts.isCallExpression(parent))) return false;
  const first = parent.arguments?.[0];
  if (!first || bare(first) !== bare(node)) return false;
  const callee = bare(parent.expression);
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
  return ts.isNewExpression(parent) ? name === "URL" : name === "fetch";
}

/** Whether `node` is one part of a larger string this check reads as a whole. */
function isPartOfBuilt(node) {
  let child = node;
  let parent = node.parent;
  while (parent && bare(parent) !== parent) [child, parent] = [parent, parent.parent];
  if (!parent) return false;
  if (isPlus(parent) || ts.isTemplateSpan(parent)) return true;
  if (isMethodCall(parent, "concat")) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
    return isMethodCall(parent.parent, "concat") || isMethodCall(parent.parent, "join");
  }
  if (ts.isArrayLiteralExpression(parent)) {
    let list = parent;
    while (list.parent && bare(list.parent) !== list.parent) list = list.parent;
    return ts.isPropertyAccessExpression(list.parent) && isMethodCall(list.parent.parent, "join");
  }
  return false;
}

for (const file of scanned) {
  const sourceFile = program.getSourceFile(join(root, file));
  const lines = new Set();
  const visit = (node) => {
    // An import names a module, not an address.
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    const asAddress = ts.isExpression(node) && isAddressArgument(node);
    if ((isBuilt(node) && !isPartOfBuilt(node)) || (asAddress && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)))) {
      if (isServicePath(valueOf(node), asAddress)) {
        lines.add(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const line of [...lines].sort((a, b) => a - b)) {
    problems.push(`${file}:${line}: a Review path written by hand; use PATHS in ${PATHS_MODULE}`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`check-api: ${problem}`);
  process.exit(1);
}
console.log("check-api: ok");
