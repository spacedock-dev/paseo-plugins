// The import boundary: no file under shared/ or client/, and not the client entry either, may reach a
// module under server/ (or the server entry). Paseo refuses such a plugin, a type-only import included.
//
// The rule is decided on resolved module paths. Every module reference is read from the TypeScript
// syntax tree, so a comment or a string that only mentions a path is not one, and is resolved the way
// the compiler resolves it, tsconfig `paths` included. Local modules reached on the way are followed.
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

/** Every module reference in a source file: { specifier, pos, kind } with kind "imports" or "references". */
export function moduleReferences(sourceFile) {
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
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isImport || isRequire) add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const ref of sourceFile.referencedFiles) found.push({ specifier: ref.fileName, pos: ref.pos, kind: "references" });
  return found;
}

function compilerOptions(root) {
  const configPath = nodePath.join(root, "tsconfig.json");
  if (!existsSync(configPath)) return {};
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  // Only the options are wanted (`extends` followed, `paths` anchored), so no source files are listed.
  return ts.parseJsonConfigFileContent(config ?? {}, { ...ts.sys, readDirectory: () => [] }, root).options;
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
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    for (const { specifier, pos, kind } of moduleReferences(sourceFile)) {
      const targets = new Set();
      if (kind === "references" || /^\.{1,2}([\\/]|$)/.test(specifier) || nodePath.isAbsolute(specifier)) {
        // Where a relative path points, whether or not a module is there yet.
        targets.add(nodePath.resolve(nodePath.dirname(file), specifier));
      }
      const resolved = kind === "imports" ? ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule?.resolvedFileName : undefined;
      if (resolved) targets.add(nodePath.resolve(resolved));
      for (const target of [...targets]) if (existsSync(target)) targets.add(realpathSync(target));
      if ([...targets].some((target) => isServerModule(real, target))) {
        const line = sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
        const via = origin.get(file) === file ? "" : ` (reached from ${show(origin.get(file))})`;
        problems.push(`${show(file)}:${line} ${kind} ${specifier}${via}: shared and client code may not import from server/, types included`);
        continue;
      }
      for (const target of targets) {
        const parts = partsBelow(real, target);
        if (!parts || parts.includes("node_modules") || !SOURCE.test(target) || origin.has(target)) continue;
        if (!existsSync(target)) continue;
        origin.set(target, origin.get(file));
        queue.push(target);
      }
    }
  }
  return problems;
}
