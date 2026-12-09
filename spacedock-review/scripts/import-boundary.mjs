// The import boundary: no file under shared/ or client/, and not the client entry either, may reach a
// module under server/ (or the server entry). Paseo refuses such a plugin, a type-only import included.
//
// The rule is decided on resolved module paths. Every module reference is read from the TypeScript
// syntax tree, so a comment or a string that only mentions a path is not one, and what it reaches is
// the file TypeScript's resolver selects for it, tsconfig `paths` included; how the specifier is
// spelled decides nothing. Local modules reached on the way are followed. An import() or require()
// whose path is not statically known cannot be shown to stay off server/, so it is refused.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import nodePath from "node:path";
import ts from "typescript";

const SERVER_DIR = "server";
const SERVER_ENTRIES = ["index.server.ts", "index.server.tsx"];
const CLIENT_ENTRIES = ["index.client.tsx", "index.client.ts"];
const SOURCE = /\.[cm]?[jt]sx?$/;

/**
 * The parts of `file`'s path below `root`, or null when it is not below it. `path` is the platform's
 * path implementation; both separators are understood where the platform understands both.
 */
export function partsBelow(root, file, path = nodePath) {
  const rel = path.relative(root, file);
  if (rel === "" || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  return parts[0] === ".." ? null : parts;
}

/** Whether `file` is server code of the package at `root`: under server/, or the server entry. */
export function isServerModule(root, file, path = nodePath) {
  const parts = partsBelow(root, file, path);
  if (!parts) return false;
  // Windows file names are case-insensitive.
  const name = (part) => (path.sep === "\\" ? part.toLowerCase() : part);
  if (name(parts[0]) === SERVER_DIR) return true;
  return parts.length === 1 && SERVER_ENTRIES.includes(name(parts[0]));
}

/** The text of `expression` when it is statically known: a string literal, or a const of this file bound to one. */
function staticString(expression, checker, depth = 0) {
  const inner = ts.skipOuterExpressions(expression);
  if (ts.isStringLiteralLike(inner)) return inner.text;
  if (!ts.isIdentifier(inner) || depth > 8) return undefined;
  const declarations = checker.getSymbolAtLocation(inner)?.declarations ?? [];
  const [declaration] = declarations;
  if (declarations.length !== 1 || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
  if (!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
  return staticString(declaration.initializer, checker, depth + 1);
}

/** Whether `identifier` is the free global of that name: nothing in the file binds it (a `declare` does not). */
function isFreeGlobal(identifier, checker) {
  const declarations = checker.getSymbolAtLocation(identifier)?.declarations ?? [];
  return declarations.every((declaration) => Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Ambient));
}

/**
 * Every module reference in a source file, as { pos, kind, specifier }:
 * - kind "imports": import and export declarations, `import x = require()`, import() types, and
 *   import() and require() calls. `require` counts only as the free global, not as a local binding.
 * - kind "references": `/// <reference path>`; kind "types": `/// <reference types>`.
 * An import() or require() call whose argument is not statically known has no specifier; `load` names it.
 */
export function moduleReferences(sourceFile, checker) {
  const found = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) found.push({ specifier: node.text, pos: node.getStart(sourceFile), kind: "imports" });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      const callee = ts.skipOuterExpressions(node.expression);
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require" && isFreeGlobal(callee, checker);
      if (isImport || isRequire) {
        const specifier = node.arguments.length ? staticString(node.arguments[0], checker) : undefined;
        found.push({ specifier, pos: node.getStart(sourceFile), kind: "imports", load: isImport ? "import()" : "require()" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const ref of sourceFile.referencedFiles) found.push({ specifier: ref.fileName, pos: ref.pos, kind: "references" });
  for (const ref of sourceFile.typeReferenceDirectives) found.push({ specifier: ref.fileName, pos: ref.pos, kind: "types" });
  return found;
}

/** Parses one file alone, with a checker that knows the file's own bindings and nothing else. */
function parse(file, text) {
  const options = { noResolve: true, noLib: true, types: [], allowJs: true, jsx: ts.JsxEmit.Preserve };
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost(options, true);
  host.getSourceFile = (name) => (nodePath.resolve(name) === file ? sourceFile : undefined);
  const program = ts.createProgram([file], options, host);
  return { sourceFile, checker: program.getTypeChecker() };
}

const isFile = (file) => ts.sys.fileExists(file);

/**
 * The file a reference selects, or undefined when it selects none. Module and type references are
 * resolved by TypeScript with the package's compiler options. Only when it selects nothing is the
 * path itself tried, and then only as a file that exists: how a specifier is spelled decides nothing.
 */
function selectedFile({ specifier, kind }, file, options) {
  const exact = nodePath.resolve(nodePath.dirname(file), specifier);
  if (kind === "references") return [exact, `${exact}.ts`, `${exact}.tsx`, `${exact}.d.ts`].find(isFile);
  if (kind === "types") {
    return ts.resolveTypeReferenceDirective(specifier, file, options, ts.sys).resolvedTypeReferenceDirective?.resolvedFileName;
  }
  const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule?.resolvedFileName;
  if (resolved) return resolved;
  return /^\.{1,2}([\\/]|$)/.test(specifier) && isFile(exact) ? exact : undefined;
}

function compilerOptions(root) {
  const configPath = nodePath.join(root, "tsconfig.json");
  if (!existsSync(configPath)) return { allowJs: true, resolveJsonModule: true };
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  // Only the options are wanted (`extends` followed, `paths` anchored), so no source files are listed.
  const { options } = ts.parseJsonConfigFileContent(config ?? {}, { ...ts.sys, readDirectory: () => [] }, root);
  // Resolve what a bundler would load too, whatever the package's own settings say.
  return { ...options, allowJs: true, resolveJsonModule: true };
}

function sourcesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = nodePath.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourcesUnder(file);
    return SOURCE.test(entry.name) ? [file] : [];
  });
}

/**
 * The boundary's breaches in the package at `root`, one message per offending reference. Starts from
 * every source file under shared/ and client/ and the client entry, and follows local modules.
 */
export function serverImports(root) {
  const real = realpathSync(root);
  const options = compilerOptions(real);
  const show = (file) => (partsBelow(real, file) ?? [file]).join("/");
  const clientEntry = CLIENT_ENTRIES.map((name) => nodePath.join(real, name)).find((file) => existsSync(file));
  const starts = [...sourcesUnder(nodePath.join(real, "shared")), ...sourcesUnder(nodePath.join(real, "client")), ...(clientEntry ? [clientEntry] : [])];
  // file -> the start file it was reached from
  const origin = new Map(starts.map((file) => [file, file]));
  const queue = [...starts];
  const problems = [];
  for (let file = queue.shift(); file; file = queue.shift()) {
    const text = ts.sys.readFile(file);
    if (text === undefined) continue;
    const { sourceFile, checker } = parse(file, text);
    for (const reference of moduleReferences(sourceFile, checker)) {
      const line = sourceFile.getLineAndCharacterOfPosition(reference.pos).line + 1;
      const via = origin.get(file) === file ? "" : ` (reached from ${show(origin.get(file))})`;
      if (reference.specifier === undefined) {
        problems.push(
          `${show(file)}:${line} calls ${reference.load} with a path that is not a string literal or a const bound to one${via}: ` +
            "shared and client code must name what it loads, so it can be shown not to be server code",
        );
        continue;
      }
      const selected = selectedFile(reference, file, options);
      if (!selected) continue;
      const targets = [nodePath.resolve(selected)];
      if (existsSync(targets[0])) targets.push(realpathSync(targets[0]));
      if (targets.some((target) => isServerModule(real, target))) {
        const verb = reference.kind === "imports" ? "imports" : "references";
        problems.push(`${show(file)}:${line} ${verb} ${reference.specifier}${via}: shared and client code may not import from server/, types included`);
        continue;
      }
      for (const target of targets) {
        const parts = partsBelow(real, target);
        if (!parts || parts.includes("node_modules") || !SOURCE.test(target) || origin.has(target)) continue;
        origin.set(target, origin.get(file));
        queue.push(target);
      }
    }
  }
  return problems;
}
