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
// The rule: outside shared/review-paths.ts and the generated types, no text in the code may hold a Review
// route segment: `api/`, `.well-known/` or `r/` as a whole path segment ("/api/…", "api/…", "…/r/…").
// How the text is used does not matter, and neither does what else is in it: a sentence that names a path is
// refused like a path. Three readings of each file, and a line any of them finds is reported:
//   1. the line pattern this check has always had, on the source with its comments blanked;
//   2. every piece of text in the syntax tree: a string, each literal part of a template, text between JSX tags;
//   3. every `+` chain and template as a whole, with the constants it names filled in (from this file or
//      another), so a segment split across pieces is found: "/ap" + "i/briefings".
// Comments are not text in the code. A regular expression that recognises a link is not text either.
// Text that holds a segment and is not a route (help text, an example, part of another site's address) is
// marked: a `// check-api: not-a-route` comment on its line, or on the line above.
const MARKER = "check-api: not-a-route";
const IS_MARKED = /\/[/*]\s*check-api: not-a-route\b/;
// A service path at the start of a string or template, or right after `${…}`: "/api/…", `${origin}/r/…`.
const HAND_PATH = /["'`}]\/(?:api|\.well-known|r)\//;
/** Stands for a part of a string that is only known at run time. It ends no segment and starts none. */
const UNKNOWN = "\uE000";
// A route segment: the name, then `/`, with nothing before it that could be more of the same segment.
const SEGMENT = /(?:api|\.well-known|r)\//;
const ROUTE = new RegExp(`(?:^|[^A-Za-z0-9_~%.${UNKNOWN}-])${SEGMENT.source}`);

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
/** Whether `node` is one piece of text in the code. */
const isPiece = (node) => isText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node);
/** Whether `node` builds a string from several pieces. */
const isBuilt = (node) => ts.isTemplateExpression(node) || isPlus(node);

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
  if (isText(node) || ts.isNumericLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => valueOf(span.expression, seen) + span.literal.text).join("");
  }
  if (isPlus(node)) return valueOf(node.left, seen) + valueOf(node.right, seen);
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

/** Whether `node` is one part of a larger `+` chain or template, which is read as a whole. */
function isPartOfBuilt(node) {
  let parent = node.parent;
  while (parent && bare(parent) !== parent) parent = parent.parent;
  return Boolean(parent) && (isPlus(parent) || ts.isTemplateSpan(parent));
}

/** The source with every comment blanked, line for line. */
function withoutComments(sourceFile) {
  const text = sourceFile.text;
  let code = "";
  let from = 0;
  const visit = (node) => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(sourceFile);
    if (children.length) return children.forEach(visit);
    // Between two tokens there is only space and comments. JSX text is a token that starts where it starts.
    const start = ts.isJsxText(node) ? node.pos : node.getStart(sourceFile);
    if (start < from) return;
    code += text.slice(from, start).replace(/[^\n]/g, " ") + text.slice(start, node.end);
    from = node.end;
  };
  visit(sourceFile);
  return code + text.slice(from).replace(/[^\n]/g, " ");
}

for (const file of scanned) {
  const sourceFile = program.getSourceFile(join(root, file));
  const lineAt = (position) => sourceFile.getLineAndCharacterOfPosition(position).line + 1;
  const found = new Set();

  // 1. The line pattern.
  const code = withoutComments(sourceFile);
  code
    .split("\n")
    .forEach((line, index) => {
      if (HAND_PATH.test(line)) found.add(index + 1);
    });

  const visit = (node) => {
    // 2. A piece of text. It is reported on the line the segment is on, where the source shows it as written.
    if (isPiece(node) && ROUTE.test(node.text)) {
      const written = node.getText(sourceFile);
      const at = ROUTE.exec(written);
      found.add(lineAt(node.getStart(sourceFile) + (at ? at.index + at[0].search(SEGMENT) : 0)));
    }
    // 3. A `+` chain or template as a whole, when no single piece of it was the find.
    if (isBuilt(node) && !isPartOfBuilt(node) && ROUTE.test(valueOf(node))) {
      let inPieces = false;
      const look = (part) => {
        if (isPiece(part) && ROUTE.test(part.text)) inPieces = true;
        else ts.forEachChild(part, look);
      };
      look(node);
      if (!inPieces) found.add(lineAt(node.getStart(sourceFile)));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  // Only a comment marks: the comments of each line, with the code blanked.
  const comments = sourceFile.text.split("").map((character, index) => (character === code[index] && character !== "\n" ? " " : character)).join("").split("\n");
  const marked = (line) => IS_MARKED.test(comments[line - 1] ?? "") || IS_MARKED.test(comments[line - 2] ?? "");
  for (const line of [...found].sort((a, b) => a - b)) {
    if (marked(line)) continue;
    problems.push(
      `${file}:${line}: a Review path written by hand; use PATHS in ${PATHS_MODULE}, or mark text that is not a route with \`// ${MARKER}\` on its line or the line above`,
    );
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`check-api: ${problem}`);
  process.exit(1);
}
console.log("check-api: ok");
