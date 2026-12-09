#!/usr/bin/env node
// API check: the committed shared/generated/review-api.d.ts is exactly what the generator makes from
// openapi/review-api.json, and no source file spells a Review service path by hand: paths live in
// shared/review-paths.ts, where each use is checked against the generated types.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { GENERATED, generateSync, SPEC } from "./generator.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
// The package to check: this one, or the folder given as the first argument (the tests use a copy).
const root = resolve(process.argv[2] ?? here);
const problems = [];

const PATHS_MODULE = "shared/review-paths.ts";

// ------------------------------------------------------------------ generated file
const out = mkdtempSync(join(tmpdir(), "sdr-api-"));
try {
  const fresh = join(out, "review-api.d.ts");
  generateSync(join(root, SPEC), fresh);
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
// route segment: `api`, `.well-known` or `r` as a whole path segment ("/api/…", "api/…", "…/r/…", "…/r").
// How the text is used does not matter, and neither does what else is in it: a sentence that names a path is
// refused like a path. Three readings of each file, and a line any of them finds is reported:
//   1. the line pattern this check has always had, on the source with its comments and regular
//      expressions blanked;
//   2. every piece of text in the syntax tree: a string, each literal part of a template, text between JSX tags;
//   3. every `+` chain and template as a whole, with the constants it names filled in (from this file or
//      another), so a segment split across pieces is found: "/ap" + "i/briefings".
// Comments are not text in the code. A regular expression that recognises a link is not text either.
// Text that holds a segment and is not a route (help text, an example, part of another site's address) is
// marked: a `// check-api: not-a-route` comment on its line, or on the line above. The mark excuses what is
// found on those two lines and nothing else: each find has its own line.
const MARKER = "check-api: not-a-route";
const IS_MARKED = /\/[/*]\s*check-api: not-a-route\b/;
// A service path at the start of a string or template, or right after `${…}`: "/api/…", `${origin}/r/…`.
const HAND_PATH = /["'`}]\/(?:api|\.well-known|r)\//;
/** Stands for a part of a string that is only known at run time. It ends no segment and starts none. */
const UNKNOWN = "\uE000";
// A route segment: the name between two ends of a segment. A segment ends at a `/` and at either end of the
// text, and nowhere else: "key:api" is another segment.
const SEGMENT = /(?<=^|\/)(?:api|\.well-known|r)(?=\/|$)/g;

/** Where `text` holds a route segment: `{ index, end }` of each. A text that is only the name holds no path. */
function segmentsIn(text) {
  return [...text.matchAll(SEGMENT)]
    .filter((match) => match[0].length !== text.length)
    .map((match) => ({ index: match.index, end: match.index + match[0].length }));
}

function sources(dir) {
  const found = [];
  for (const name of readdirSync(join(root, dir))) {
    // From the root, joined with `/` on every platform, so a report reads the same everywhere. The name is
    // kept exactly as the folder gives it: on POSIX a `\` is part of a file's name, not a separator.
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
 * The parts of a string expression, in order, as far as the source gives them: `{ text, node, piece }`. A part
 * only known at run time has UNKNOWN as its text; a name that comes from PATHS, or from anywhere this check
 * cannot read, is such a part. `node` is where the part is in the expression itself: for what a constant holds,
 * the name that stands for it. `piece` says the part is one piece of text written in the expression.
 */
function partsOf(node, seen = new Set(), name = undefined) {
  node = bare(node);
  if (isText(node) || ts.isNumericLiteral(node)) return [{ text: node.text, node: name ?? node, piece: !name && isText(node) }];
  if (ts.isTemplateExpression(node)) {
    const literal = (part) => ({ text: part.text, node: name ?? part, piece: !name });
    return [literal(node.head), ...node.templateSpans.flatMap((span) => [...partsOf(span.expression, seen, name), literal(span.literal)])];
  }
  if (isPlus(node)) return [...partsOf(node.left, seen, name), ...partsOf(node.right, seen, name)];
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const constant = constantOf(node);
    if (constant && !seen.has(constant)) {
      seen.add(constant);
      const parts = partsOf(constant, seen, name ?? node);
      seen.delete(constant);
      return parts;
    }
  }
  return [{ text: UNKNOWN, node: name ?? node, piece: false }];
}

/** Whether `node` is one part of a larger `+` chain or template, which is read as a whole. */
function isPartOfBuilt(node) {
  let parent = node.parent;
  while (parent && bare(parent) !== parent) parent = parent.parent;
  return Boolean(parent) && (isPlus(parent) || ts.isTemplateSpan(parent));
}

/**
 * The source as two layers, each as long as the source and line for line with it: `code` has every comment
 * and every regular expression blanked, `comments` has everything but the comments blanked.
 */
function layersOf(sourceFile) {
  const text = sourceFile.text;
  const blank = (from, to) => text.slice(from, to).replace(/[^\n]/g, " ");
  let code = "";
  let comments = "";
  let from = 0;
  const visit = (node) => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(sourceFile);
    if (children.length) return children.forEach(visit);
    // Between two tokens there is only space and comments. JSX text is a token that starts where it starts.
    const start = ts.isJsxText(node) ? node.pos : node.getStart(sourceFile);
    if (start < from) return;
    code += blank(from, start) + (ts.isRegularExpressionLiteral(node) ? blank(start, node.end) : text.slice(start, node.end));
    comments += text.slice(from, start) + blank(start, node.end);
    from = node.end;
  };
  visit(sourceFile);
  return { code: code + blank(from), comments: comments + text.slice(from) };
}

/** Where the text of a piece starts and ends in the source, inside its quotes or `}` and `${`. */
function written(piece, sourceFile) {
  if (ts.isJsxText(piece)) return { from: piece.pos, to: piece.end };
  const closing = ts.isTemplateHead(piece) || ts.isTemplateMiddle(piece) ? 2 : 1;
  return { from: piece.getStart(sourceFile) + 1, to: piece.end - closing };
}

const ESCAPES = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/**
 * For a piece of text as the source spells it, where each character of its value is written: `starts[i]` is
 * the offset in `source` at which character `i` of the value starts. An escape is one or two characters of the
 * value, written where the escape starts. Null when what this reads is not `value`, so nothing is mapped wrongly.
 */
function startsIn(source, value, isTemplate) {
  const starts = [];
  let read = "";
  const add = (text, at) => {
    read += text;
    for (let unit = 0; unit < text.length; unit += 1) starts.push(at);
  };
  for (let at = 0; at < source.length; ) {
    const character = source[at];
    if (isTemplate && character === "\r") {
      // A line end in a template is one "\n", however the file ends its lines.
      add("\n", at);
      at += source[at + 1] === "\n" ? 2 : 1;
    } else if (character !== "\\") {
      add(character, at);
      at += 1;
    } else {
      const rest = source.slice(at + 1);
      const coded = /^(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|u\{([0-9A-Fa-f]+)\})/.exec(rest);
      const octal = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(rest);
      const lineEnd = /^(?:\r\n|[\n\r\u2028\u2029])/.exec(rest);
      if (coded) {
        const point = parseInt(coded[1] ?? coded[2] ?? coded[3], 16);
        if (point > 0x10ffff) return null;
        add(String.fromCodePoint(point), at);
        at += 1 + coded[0].length;
      } else if (octal) {
        add(String.fromCharCode(parseInt(octal[0], 8)), at);
        at += 1 + octal[0].length;
      } else if (lineEnd) {
        at += 1 + lineEnd[0].length;
      } else if (rest === "") {
        return null;
      } else {
        const next = String.fromCodePoint(rest.codePointAt(0));
        add(ESCAPES[next] ?? next, at);
        at += 1 + next.length;
      }
    }
  }
  return read === value ? starts : null;
}

for (const file of scanned) {
  const sourceFile = program.getSourceFile(join(root, file));
  const lineAt = (position) => sourceFile.getLineAndCharacterOfPosition(position).line + 1;
  const { code, comments } = layersOf(sourceFile);
  // Every find, by the line it is on.
  const found = new Set();

  // 1. The line pattern.
  code.split("\n").forEach((line, index) => {
    if (HAND_PATH.test(line)) found.add(index + 1);
  });

  /**
   * The source line on which character `offset` of the value of `node` is written. For a piece of text that is
   * the line of that character itself, escapes and line ends counted as the source has them; for a name or any
   * other part, the line it starts on. A piece this cannot read character by character gives every line it is on.
   */
  const linesOf = (node, offset) => {
    if (!isPiece(node)) return [lineAt(node.getStart(sourceFile))];
    const { from, to } = written(node, sourceFile);
    const source = sourceFile.text.slice(from, to);
    const starts = ts.isJsxText(node) ? undefined : startsIn(source, node.text, !ts.isStringLiteral(node));
    if (ts.isJsxText(node) && source === node.text) return [lineAt(from + offset)];
    if (starts) return [lineAt(from + starts[offset])];
    const every = [];
    for (let line = lineAt(from); line <= lineAt(to); line += 1) every.push(line);
    return every;
  };

  const visit = (node) => {
    // 2. A piece of text: each segment in it.
    if (isPiece(node)) {
      for (const { index } of segmentsIn(node.text)) linesOf(node, index).forEach((line) => found.add(line));
    }
    // 3. A `+` chain or template as a whole: each segment that no single piece of it holds, where it starts.
    if (isBuilt(node) && !isPartOfBuilt(node)) {
      const parts = partsOf(node);
      for (const { index, end } of segmentsIn(parts.map((part) => part.text).join(""))) {
        let start = 0;
        const part = parts.find((each) => (start += each.text.length) > index);
        // A piece reports the segments it holds by itself (2); a piece that is only the name holds none.
        const inOnePiece = part.piece && end <= start && end - index !== part.text.length;
        if (!inOnePiece) linesOf(part.node, index - (start - part.text.length)).forEach((line) => found.add(line));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  // Only a comment marks, and only the finds on its own line and the line below.
  const commentLines = comments.split("\n");
  const marked = (line) => IS_MARKED.test(commentLines[line - 1] ?? "") || IS_MARKED.test(commentLines[line - 2] ?? "");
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
