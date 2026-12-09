// How a file reaches the type generator, and how a path is written when it is compared or printed.
//
// Rule 1: every file reaches the generator as a file URL built by scripts/generator.mjs, never as a path.
// Rule 2: a path that is compared or printed is written with `/`, the same on POSIX and on Windows.
//
// The Windows cases use node:path's win32 implementation, so they run on any platform.
import { readFile } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fileUrl, generatorArgs, relativeTo, slashed } from "../scripts/generator.mjs";

const WINDOWS = { windows: true };
const POSIX = { windows: false };

describe("rule 1: a file reaches the generator as a file URL", () => {
  it.each([
    ["a drive letter", "C:\\work\\repo\\openapi\\review-api.json", "file:///C:/work/repo/openapi/review-api.json"],
    ["a UNC share", "\\\\server\\share\\repo\\openapi\\review-api.json", "file://server/share/repo/openapi/review-api.json"],
    ["mixed separators", "C:\\work/repo\\openapi/review-api.json", "file:///C:/work/repo/openapi/review-api.json"],
    ["a # in a folder name", "C:\\x#y\\openapi\\review-api.json", "file:///C:/x%23y/openapi/review-api.json"],
    ["a space in a folder name", "C:\\x y\\openapi\\review-api.json", "file:///C:/x%20y/openapi/review-api.json"],
    ["a % and a ? in a folder name", "D:\\50%?\\review-api.json", "file:///D:/50%25%3F/review-api.json"],
  ])("Windows: %s", (_name, path, url) => {
    expect(fileUrl(path, WINDOWS)).toBe(url);
    // The URL names the same file: nothing is cut at `#`, and no drive letter is read as a scheme.
    expect(fileURLToPath(url, WINDOWS)).toBe(win32.normalize(path));
    expect(new URL(url).protocol).toBe("file:");
    expect(new URL(url).hash).toBe("");
    expect(new URL(url).search).toBe("");
  });

  it.each([
    ["a # in a folder name", "/tmp/x#y/openapi/review-api.json", "file:///tmp/x%23y/openapi/review-api.json"],
    ["a space in a folder name", "/tmp/x y/openapi/review-api.json", "file:///tmp/x%20y/openapi/review-api.json"],
    ["a % and a ? in a folder name", "/tmp/50%?/review-api.json", "file:///tmp/50%25%3F/review-api.json"],
    ["a backslash in a name, which POSIX allows", "/tmp/a\\b/review-api.json", "file:///tmp/a%5Cb/review-api.json"],
  ])("POSIX: %s", (_name, path, url) => {
    expect(fileUrl(path, POSIX)).toBe(url);
    expect(fileURLToPath(url, POSIX)).toBe(path);
    expect(new URL(url).hash).toBe("");
    expect(new URL(url).search).toBe("");
  });

  it.each([
    ["Windows", "C:\\a*b\\review-api.json", WINDOWS, "file:///C:/a%2Ab/review-api.json"],
    ["POSIX", "/tmp/a*b/**/review-api.json", POSIX, "file:///tmp/a%2Ab/%2A%2A/review-api.json"],
  ])("%s: a * in a name is escaped, so the generator does not take the path for a glob", (_name, path, options, url) => {
    expect(fileUrl(path, options)).toBe(url);
    expect(fileUrl(path, options)).not.toContain("*");
    expect(fileURLToPath(url, options)).toBe(path);
  });

  it("leaves no glob character the generator looks for: ? is escaped, and [ ] { } name the same file", () => {
    const path = "/tmp/a?b [c] {d}/review-api.json";
    const url = fileUrl(path, POSIX);
    expect(url).not.toMatch(/[*?]/);
    expect(fileURLToPath(url, POSIX)).toBe(path);
  });

  it("gives the generator the document and the output as file URLs, and nothing else", () => {
    const spec = "C:\\x#y z\\openapi\\review-api.json";
    const out = "\\\\server\\share\\x#y z\\review-api.d.ts";
    const args = generatorArgs(spec, out, WINDOWS);
    expect(args).toEqual(["file:///C:/x%23y%20z/openapi/review-api.json", "-o", "file://server/share/x%23y%20z/review-api.d.ts"]);
    expect(args).not.toContain(spec);
    expect(args).not.toContain(out);
  });

  it("refuses a path that is not absolute, which the generator would resolve against the working folder", () => {
    expect(() => fileUrl("openapi\\review-api.json", WINDOWS)).toThrow(TypeError);
    expect(() => fileUrl("C:review-api.json", WINDOWS)).toThrow(TypeError);
    expect(() => fileUrl("openapi/review-api.json", POSIX)).toThrow(TypeError);
  });

  it("names the refused path with /, the same for the same path on either platform", () => {
    const message = "The generator takes absolute paths; got openapi/review.json";
    expect(() => fileUrl("openapi\\review.json", WINDOWS)).toThrow(message);
    expect(() => fileUrl("openapi/review.json", WINDOWS)).toThrow(message);
    expect(() => fileUrl("openapi/review.json", POSIX)).toThrow(message);
    expect(() => fileUrl("x#y z\\openapi/review.json", WINDOWS)).toThrow("got x#y z/openapi/review.json");
  });

  it("is the only place that names the generator: gen:api, check-api and the drift test call it", async () => {
    const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
    const scripts = (JSON.parse(await read("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["gen:api"]).toBe("node scripts/generator.mjs");
    expect(scripts["check:api"]).toBe("node scripts/check-api.mjs");
    for (const caller of ["scripts/check-api.mjs", "test/api-drift.test.ts"]) {
      const source = await read(caller);
      expect(source, caller).toMatch(/from "\.\.?\/(scripts\/)?generator\.mjs"/);
      expect(source, caller).not.toContain("openapi-typescript");
      expect(source, caller).not.toContain("cli.js");
    }
    expect(Object.values(scripts).join("\n")).not.toContain("openapi-typescript");
  });
});

describe("rule 2: a compared or printed path is written with /", () => {
  // The same file under the same root, as each platform writes it. All of them read "server/review-api.ts".
  it.each([
    ["a drive letter", "C:\\work\\repo", "C:\\work\\repo\\server\\review-api.ts"],
    ["a UNC share", "\\\\server\\share\\repo", "\\\\server\\share\\repo\\server\\review-api.ts"],
    ["mixed separators", "C:\\work/repo", "C:/work\\repo/server\\review-api.ts"],
    ["a # in a folder name", "C:\\x#y", "C:\\x#y\\server\\review-api.ts"],
    ["a space in a folder name", "C:\\x y", "C:\\x y\\server\\review-api.ts"],
    ["a drive letter in the other case", "c:\\work\\repo", "C:\\work\\repo\\server\\review-api.ts"],
  ])("Windows: %s", (_name, root, file) => {
    expect(relativeTo(root, file, win32)).toBe("server/review-api.ts");
  });

  it.each([
    ["a plain folder", "/work/repo", "/work/repo/server/review-api.ts"],
    ["a # in a folder name", "/tmp/x#y", "/tmp/x#y/server/review-api.ts"],
    ["a space in a folder name", "/tmp/x y", "/tmp/x y/server/review-api.ts"],
  ])("POSIX: %s", (_name, root, file) => {
    expect(relativeTo(root, file, posix)).toBe("server/review-api.ts");
  });

  it("writes a file outside the root with / too", () => {
    expect(relativeTo("C:\\work\\repo\\spacedock-review", "C:\\work\\repo\\node_modules\\x\\index.d.ts", win32)).toBe("../node_modules/x/index.d.ts");
    expect(relativeTo("/work/repo/spacedock-review", "/work/repo/node_modules/x/index.d.ts", posix)).toBe("../node_modules/x/index.d.ts");
  });

  it("writes every separator as /, whatever mix the platform gave", () => {
    expect(slashed("C:\\work/repo\\server/review-api.ts")).toBe("C:/work/repo/server/review-api.ts");
    expect(slashed("\\\\server\\share\\repo")).toBe("//server/share/repo");
    expect(slashed("server/review-api.ts")).toBe("server/review-api.ts");
    expect(slashed("C:\\x#y z\\a.ts")).toBe("C:/x#y z/a.ts");
  });
});
