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
//     chain, `.concat()`, an array `.join()`, and a constant named in any of these, in this file or another.
//     Where the source gives a choice (`a ? b : c`, `a || b`), every value it may have is worked out;
//   - a value that starts with a service path is one, and so is a service path right after a part only known
//     at run time (`${origin}/api/…`), and the pathname of a whole address ("https://host/api/…");
//   - where a value is used as an address (`fetch(value)`, `new URL(value, base)`, a redirect target, an
//     assignment to `.pathname`: see `addressUse`) it is read as the URL standard reads it, against the base
//     the code gives, so "api/…", "./api/…" and an address with a space in it count too.
// One value that is a service path is enough to fail.
// Comments are not in the tree. A pattern that only recognises a link (a regular expression) builds no path.
// A sentence that names a path or an address (help text, an example) is not a path either: it has spaces,
// and is not used as an address.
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

/** How many values one expression may have before it counts as not known. */
const MOST_VALUES = 1024;
const NOT_KNOWN = [UNKNOWN];
const unique = (values) => (new Set(values).size > MOST_VALUES ? NOT_KNOWN : [...new Set(values)]);
/** Every value of `a` followed by every value of `b`. */
const each = (a, b) => (a.length * b.length > MOST_VALUES ? NOT_KNOWN : unique(a.flatMap((left) => b.map((right) => left + right))));
const isChoice = (node) =>
  ts.isBinaryExpression(node) &&
  [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(node.operatorToken.kind);

/**
 * Every value a string expression may have, as far as the source gives it. A choice (`a ? b : c`, `a || b`,
 * `a ?? b`, `a && b`) gives the values of each side, and what is built from a choice has one value for each
 * combination. Each part only known at run time is one UNKNOWN. A name that comes from PATHS, or from
 * anywhere this check cannot read, is such a part.
 */
function valuesOf(node, seen = new Set()) {
  node = bare(node);
  if (isText(node) || ts.isNumericLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce((built, span) => each(each(built, valuesOf(span.expression, seen)), [span.literal.text]), [node.head.text]);
  }
  if (isPlus(node)) return each(valuesOf(node.left, seen), valuesOf(node.right, seen));
  if (isMethodCall(node, "concat")) {
    return node.arguments.reduce((built, argument) => each(built, valuesOf(argument, seen)), valuesOf(node.expression.expression, seen));
  }
  if (isMethodCall(node, "join")) {
    const list = bare(node.expression.expression);
    const separators = node.arguments.length ? valuesOf(node.arguments[0], seen) : [","];
    if (!ts.isArrayLiteralExpression(list) || list.elements.some(ts.isSpreadElement)) return NOT_KNOWN;
    return list.elements.reduce((built, element, index) => each(index ? each(built, separators) : built, valuesOf(element, seen)), [""]);
  }
  if (ts.isConditionalExpression(node)) return unique([...valuesOf(node.whenTrue, seen), ...valuesOf(node.whenFalse, seen)]);
  if (isChoice(node)) return unique([...valuesOf(node.left, seen), ...valuesOf(node.right, seen)]);
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const constant = constantOf(node);
    if (constant && !seen.has(constant)) {
      seen.add(constant);
      const values = valuesOf(constant, seen);
      seen.delete(constant);
      return values;
    }
  }
  return NOT_KNOWN;
}

/** `base` as something to resolve against: itself when it is known, its path at any origin when only its origin is not. */
function knownBase(base) {
  if (!base.includes(UNKNOWN)) return base;
  const path = base.slice(UNKNOWN.length);
  return base.startsWith(UNKNOWN) && !path.includes(UNKNOWN) && /^(?:\/(?!\/)|$)/.test(path) ? `https://base.invalid${path}` : BASE;
}

/** The pathname `value` has once it is resolved against `base` as the URL standard resolves it, or null. */
function resolved(value, base) {
  try {
    return new URL(value, knownBase(base)).pathname;
  } catch {
    return null;
  }
}

/** The pathname a URL has after `value` is assigned to its `.pathname`. */
function assigned(value) {
  const url = new URL(BASE);
  url.pathname = value;
  return url.pathname;
}

/**
 * Whether `value` is, or holds, a service path. `use` says how the code uses it: undefined for a plain string,
 * or an address context (see `addressUse`) with the values its base may have.
 */
function isServicePath(value, use) {
  if (!use) {
    // No address has a space in it: a plain string with one is a sentence that names a path.
    if (/\s/.test(value)) return false;
  } else {
    // What the URL standard does to an address before reading it: tabs and line ends are dropped, the ends
    // are trimmed, and `\` is read as `/`.
    value = value.replace(/[\t\n\r]/g, "").replace(/^[\0- ]+|[\0- ]+$/g, "").replaceAll("\\", "/");
  }
  // A service path right after a part only known at run time: `${origin}/api/…`.
  if (value.split(UNKNOWN).slice(1).some((part) => SERVICE_PATH.test(part))) return true;
  if (value.startsWith(UNKNOWN)) return false;
  if (use?.kind === "pathname") return SERVICE_PATH.test(assigned(value));
  if (use) return use.bases.some((base) => SERVICE_PATH.test(resolved(value, base) ?? ""));
  if (ABSOLUTE.test(value)) return SERVICE_PATH.test(resolved(value, BASE) ?? "");
  return SERVICE_PATH.test(value);
}

const nameOf = (node) =>
  ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node)
        ? nameOf(bare(node.argumentExpression))
        : "";

/** How a property of this name uses the value it is given. */
function propertyUse(name) {
  if (name === "pathname") return { kind: "pathname" };
  return name === "href" || name.toLowerCase() === "location" ? { kind: "address", bases: [BASE] } : undefined;
}

/**
 * How the code uses `node` as an address, or undefined when it does not. The address contexts:
 *   - the first argument of `new URL(…)`, `new Request(…)`, `fetch(…)` and `redirect(…)`;
 *   - a redirect target: the value of a `Location` header, set by name or in a list of headers;
 *   - what is assigned to, or given as, `.href`, `.location` or `.pathname`.
 * In these a string is read as the URL standard reads it, against the base the code gives when it is known.
 */
function addressUse(node) {
  let child = node;
  let parent = node.parent;
  while (parent && bare(parent) !== parent) [child, parent] = [parent, parent.parent];
  if (!parent) return undefined;
  if (ts.isNewExpression(parent) || ts.isCallExpression(parent)) {
    const [first, second] = parent.arguments ?? [];
    const name = nameOf(bare(parent.expression));
    if (first === child) {
      const takesAddress = ts.isNewExpression(parent) ? ["URL", "Request"].includes(name) : ["fetch", "redirect"].includes(name);
      if (!takesAddress) return undefined;
      return { kind: "address", bases: second && name === "URL" ? valuesOf(second) : [BASE] };
    }
    const setsHeader = ts.isCallExpression(parent) && second === child && ["set", "append"].includes(name);
    return setsHeader && valuesOf(first).some((header) => header.toLowerCase() === "location") ? propertyUse("location") : undefined;
  }
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === child) {
    return propertyUse(nameOf(bare(parent.left)));
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === child) return propertyUse(nameOf(parent.name));
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) parent = parent.parent;
  if (ts.isJsxAttribute(parent) && ts.isIdentifier(parent.name)) return propertyUse(parent.name.text);
  return undefined;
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
    // A value used as an address is read whatever builds it; any other string is read once, as a whole.
    const use = ts.isExpression(node) || ts.isJsxExpression(node) ? addressUse(node) : undefined;
    if ((use && !ts.isJsxExpression(node)) || (isBuilt(node) && !isPartOfBuilt(node))) {
      if (valuesOf(node).some((value) => isServicePath(value, use))) {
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
