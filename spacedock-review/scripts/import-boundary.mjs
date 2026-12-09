// The import boundary: no file under shared/ or client/, and not the client entry either, may reach a
// module under server/ (or the server entry). Paseo refuses such a plugin, a type-only import included.
//
// The rule is decided on resolved module paths, and the compiler does the resolving. A TypeScript
// Program is built over those files with the package's compiler options, and the edges are what that
// Program resolved for each file: every module specifier with the resolution mode of its usage
// (imports, re-exports, import() types, JSDoc import types in JavaScript, tsconfig `paths`) and every
// reference directive. A comment or a string that only mentions a path is no edge, and how a
// specifier is spelled decides nothing. Local modules reached on the way are followed.
//
// Two rules sit on top, for what the compiler does not treat as an import: a require() call counts
// when `require` is the free global, and an import() or require() whose path is not statically known
// cannot be shown to stay off server/, so it is refused.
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

/** The string literal `expression` is statically known to be: itself, or the one a const of its file is bound to. */
function staticLiteral(expression, checker, depth = 0) {
  const inner = ts.skipOuterExpressions(expression);
  if (ts.isStringLiteralLike(inner)) return inner;
  if (!ts.isIdentifier(inner) || depth > 8) return undefined;
  const declarations = checker().getSymbolAtLocation(inner)?.declarations ?? [];
  const [declaration] = declarations;
  if (declarations.length !== 1 || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
  if (!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
  return staticLiteral(declaration.initializer, checker, depth + 1);
}

/** Whether `identifier` is the free global of that name: nothing binds it (a `declare` does not). */
function isFreeGlobal(identifier, checker) {
  const declarations = checker().getSymbolAtLocation(identifier)?.declarations ?? [];
  return declarations.every((declaration) => Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Ambient));
}

/** The `require` identifier when `node` is a call of something named require, else undefined. */
function requireCallee(node) {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = ts.skipOuterExpressions(node.expression);
  return ts.isIdentifier(callee) && callee.text === "require" ? callee : undefined;
}

/** The call a string literal is the argument of, looking through parentheses and type assertions. */
function callAround(literal) {
  let node = literal.parent;
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))) {
    node = node.parent;
  }
  return node && ts.isCallExpression(node) ? node : undefined;
}

/**
 * The import() and require() calls of a file, as { pos, load, literal }; `literal` is undefined when
 * the path is not statically known. `require` counts only as the free global, not as a local binding.
 */
function dynamicLoads(sourceFile, checker) {
  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const isImport = ts.skipOuterExpressions(node.expression).kind === ts.SyntaxKind.ImportKeyword;
      const callee = requireCallee(node);
      if (isImport || (callee && isFreeGlobal(callee, checker))) {
        const literal = node.arguments.length ? staticLiteral(node.arguments[0], checker) : undefined;
        found.push({ pos: node.getStart(sourceFile), load: isImport ? "import()" : "require()", literal });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function compilerOptions(root) {
  const configPath = nodePath.join(root, "tsconfig.json");
  let options = {};
  if (existsSync(configPath)) {
    const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
    // Only the options are wanted (`extends` followed, `paths` anchored); the files are listed below.
    // Naming the config file anchors its automatic type packages to the package, not to where this runs.
    ({ options } = ts.parseJsonConfigFileContent(config ?? {}, { ...ts.sys, readDirectory: () => [] }, root, undefined, configPath));
  }
  // The package's own options decide resolution. JavaScript and JSON are read as well, since a bundler
  // loads them, and the standard library is left out: nothing resolves into it and it is slow to load.
  return { ...options, allowJs: true, checkJs: true, resolveJsonModule: true, noEmit: true, noLib: true };
}

/**
 * A Program over `roots`, and what it resolved: `modules` maps each file to the specifier literals
 * the compiler resolved for it, `selected` maps a literal or a type reference to the file chosen.
 * The compiler asks the host for every resolution, with the usage's resolution mode; this host
 * answers with TypeScript's own resolver and keeps the answers.
 */
function resolvedProgram(roots, options) {
  const host = ts.createCompilerHost(options, true);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options);
  const typeCache = ts.createTypeReferenceDirectiveResolutionCache(
    host.getCurrentDirectory(),
    host.getCanonicalFileName,
    options,
    cache.getPackageJsonInfoCache(),
  );
  const modules = new Map();
  const selected = new Map();
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, opts, sourceFile) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(sourceFile, literal, opts);
      const result = ts.resolveModuleName(literal.text, containingFile, opts, host, cache, redirected, mode);
      selected.set(literal, result.resolvedModule?.resolvedFileName);
      modules.set(sourceFile, [...(modules.get(sourceFile) ?? []), literal]);
      return result;
    });
  host.resolveTypeReferenceDirectiveReferences = (references, containingFile, redirected, opts, sourceFile) =>
    references.map((reference) => {
      const named = typeof reference !== "string";
      const mode = named ? ts.getModeForFileReference(reference, sourceFile?.impliedNodeFormat) : undefined;
      const result = ts.resolveTypeReferenceDirective(named ? reference.fileName : reference, containingFile, opts, host, redirected, typeCache, mode);
      if (named) selected.set(reference, result.resolvedTypeReferenceDirective?.resolvedFileName);
      return result;
    });
  const program = ts.createProgram(roots, options, host);
  let checker;
  return { program, modules, selected, checker: () => (checker ??= program.getTypeChecker()) };
}

const isRelative = (specifier) => /^\.{1,2}([\\/]|$)/.test(specifier);

/**
 * Every edge out of a file, as { pos, verb, specifier, target }; `target` is the file selected, or
 * undefined when none is. A dynamic load with no known path has no specifier; `load` names the call.
 */
function edgesOf(sourceFile, { program, modules, selected, checker }, options) {
  const dir = nodePath.dirname(sourceFile.fileName);
  // What the compiler selected; where it did not treat the literal as an import, the same resolver
  // is asked; and only when nothing is selected, the path itself, as a file that exists.
  const targetOf = (literal, load) => {
    let target = selected.get(literal);
    if (!selected.has(literal)) {
      const mode = load === "require()" ? ts.ModuleKind.CommonJS : program.getModeForUsageLocation(sourceFile, literal);
      target = ts.resolveModuleName(literal.text, sourceFile.fileName, options, ts.sys, undefined, undefined, mode).resolvedModule?.resolvedFileName;
    }
    const exact = nodePath.resolve(dir, literal.text);
    return target ?? (isRelative(literal.text) && ts.sys.fileExists(exact) ? exact : undefined);
  };
  const edges = [];
  const taken = new Set();
  for (const { pos, load, literal } of dynamicLoads(sourceFile, checker)) {
    if (literal) taken.add(literal);
    edges.push({ pos, load, verb: "imports", specifier: literal?.text, target: literal && targetOf(literal, load) });
  }
  for (const literal of modules.get(sourceFile) ?? []) {
    // A synthetic specifier (the JSX runtime) has no place in the file; a require() call was decided above.
    if (taken.has(literal) || literal.pos < 0 || requireCallee(callAround(literal) ?? literal)) continue;
    edges.push({ pos: literal.getStart(sourceFile), verb: "imports", specifier: literal.text, target: targetOf(literal) });
  }
  for (const reference of sourceFile.referencedFiles) {
    const exact = nodePath.resolve(dir, reference.fileName);
    const target = [exact, `${exact}.ts`, `${exact}.tsx`, `${exact}.d.ts`].find((file) => program.getSourceFile(file));
    edges.push({ pos: reference.pos, verb: "references", specifier: reference.fileName, target });
  }
  for (const reference of sourceFile.typeReferenceDirectives) {
    edges.push({ pos: reference.pos, verb: "references", specifier: reference.fileName, target: selected.get(reference) });
  }
  return edges;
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
  const roots = new Set(starts);
  for (;;) {
    const resolved = resolvedProgram([...roots], options);
    // file -> the start file it was reached from
    const origin = new Map(starts.map((file) => [file, file]));
    const queue = [...starts];
    const problems = [];
    // Local files reached only by an edge the compiler does not follow; the Program is rebuilt with them.
    const missing = [];
    for (let file = queue.shift(); file; file = queue.shift()) {
      const sourceFile = resolved.program.getSourceFile(file);
      if (!sourceFile) {
        if (!roots.has(file)) missing.push(file);
        continue;
      }
      for (const edge of edgesOf(sourceFile, resolved, options)) {
        const line = sourceFile.getLineAndCharacterOfPosition(edge.pos).line + 1;
        const via = origin.get(file) === file ? "" : ` (reached from ${show(origin.get(file))})`;
        if (edge.specifier === undefined) {
          problems.push(
            `${show(file)}:${line} calls ${edge.load} with a path that is not a string literal or a const bound to one${via}: ` +
              "shared and client code must name what it loads, so it can be shown not to be server code",
          );
          continue;
        }
        if (!edge.target) continue;
        const targets = [nodePath.resolve(edge.target)];
        if (existsSync(targets[0])) targets.push(realpathSync(targets[0]));
        if (targets.some((target) => isServerModule(real, target))) {
          problems.push(`${show(file)}:${line} ${edge.verb} ${edge.specifier}${via}: shared and client code may not import from server/, types included`);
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
    if (!missing.length) return problems;
    for (const file of missing) roots.add(file);
  }
}
