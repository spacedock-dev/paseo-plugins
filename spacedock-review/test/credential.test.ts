// The device credential the plugin shares with rr: path, file rules, and creation by the service's rules.
// Every credential here is made up or created inside a temporary XDG_STATE_HOME.
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base32,
  canonicalOrigin,
  CredentialError,
  credentialPath,
  ensureCredential,
  escapeOrigin,
  loadCredential,
  readPrivateFile,
} from "../server/credential";
import { parseStrict } from "../server/strict-json";
import { rrDir, tempState } from "./helpers";

const ORIGIN = "https://review.example";
let state: Awaited<ReturnType<typeof tempState>>;

beforeEach(async () => {
  state = await tempState();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await state.cleanup();
});

const VALID = { deviceId: `dev_${"a".repeat(26)}`, secret: `sec_${"b".repeat(51)}a` };

async function place(body: string, fileMode = 0o600, dirMode = 0o700) {
  await mkdir(rrDir(state.dir), { recursive: true });
  await chmod(rrDir(state.dir), dirMode);
  const file = join(rrDir(state.dir), escapeOrigin(ORIGIN));
  await writeFile(file, body, { mode: fileMode });
  await chmod(file, fileMode);
  return file;
}

describe("the rr-compatible path", () => {
  it("escapes every byte but [a-z0-9.-] as uppercase %HH", () => {
    expect(escapeOrigin("https://review.example")).toBe("https%3A%2F%2Freview.example.json");
    expect(escapeOrigin("http://127.0.0.1:8080")).toBe("http%3A%2F%2F127.0.0.1%3A8080.json");
    expect(escapeOrigin("https://a_b~c")).toBe("https%3A%2F%2Fa%5Fb%7Ec.json");
  });

  it("lives under XDG_STATE_HOME, or ~/.local/state when it is blank", () => {
    expect(credentialPath(ORIGIN)).toBe(join(state.dir, "subspace", "relay", "https%3A%2F%2Freview.example.json"));
    vi.stubEnv("XDG_STATE_HOME", "  ");
    vi.stubEnv("HOME", "/tmp/sdr-home-test");
    expect(credentialPath(ORIGIN)).toBe(
      join("/tmp/sdr-home-test", ".local", "state", "subspace", "relay", "https%3A%2F%2Freview.example.json"),
    );
  });

  it.each([
    ["https://review.spacedock.md", true],
    ["http://127.0.0.1:4000", true],
    ["http://localhost:4000", true],
    ["http://review.example", false],
    ["https://Review.example", false],
    ["https://review.example/", false],
    ["https://review.example:443", false],
    ["https://review.example.", false],
    ["https://user@review.example", false],
    ["https://[::1]", false],
    ["https://300.1.1.1", false],
  ])("canonical origin %s → %s", (origin, ok) => {
    expect(canonicalOrigin(origin) !== null).toBe(ok);
  });

  it("base32 is lowercase RFC 4648 without padding", () => {
    expect(base32(Buffer.from("foobar"))).toBe("mzxw6ytboi");
    expect(base32(new Uint8Array(16)).length).toBe(26);
    expect(base32(new Uint8Array(32)).length).toBe(52);
  });
});

describe("loadCredential", () => {
  it("is null when there is none", async () => {
    expect(await loadCredential(ORIGIN)).toBeNull();
  });

  it("reads a valid private file", async () => {
    await place(JSON.stringify(VALID));
    expect(await loadCredential(ORIGIN)).toEqual(VALID);
  });

  it.each([
    ["a file readable by others", JSON.stringify(VALID), 0o644, 0o700],
    ["a folder open to others", JSON.stringify(VALID), 0o600, 0o755],
    ["malformed JSON", "{", 0o600, 0o700],
    ["a bad device id", JSON.stringify({ ...VALID, deviceId: "dev_FAKE" }), 0o600, 0o700],
    ["a bad secret", JSON.stringify({ ...VALID, secret: "sec_short" }), 0o600, 0o700],
  ])("refuses %s and leaves it as it is", async (_name, body, fileMode, dirMode) => {
    const file = await place(body, fileMode, dirMode);
    const error = await loadCredential(ORIGIN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CredentialError);
    expect(String(error)).not.toContain(VALID.secret);
    expect(await readFile(file, "utf8")).toBe(body);
    await expect(ensureCredential(ORIGIN)).rejects.toBeInstanceOf(CredentialError);
    expect(await readFile(file, "utf8")).toBe(body);
  });

  it("reads through one descriptor opened without following links: a symlink to a valid private file is refused", async () => {
    await mkdir(rrDir(state.dir), { recursive: true, mode: 0o700 });
    await chmod(rrDir(state.dir), 0o700);
    const real = join(state.dir, "valid.json");
    await writeFile(real, JSON.stringify(VALID), { mode: 0o600 });
    await chmod(real, 0o600);
    await symlink(real, credentialPath(ORIGIN));
    // A check by path then a read by path would accept this; O_NOFOLLOW refuses it at open.
    await expect(readPrivateFile(credentialPath(ORIGIN))).rejects.toThrow("not a regular file");
    await expect(loadCredential(ORIGIN)).rejects.toThrow("not a regular file");
    expect(await readPrivateFile(real)).toEqual(Buffer.from(JSON.stringify(VALID)));
  });

  it("refuses a FIFO in the credential's place without hanging", async () => {
    await mkdir(rrDir(state.dir), { recursive: true, mode: 0o700 });
    await chmod(rrDir(state.dir), 0o700);
    execFileSync("mkfifo", ["-m", "600", credentialPath(ORIGIN)]);
    await expect(loadCredential(ORIGIN)).rejects.toThrow("not a regular file");
  });

  it("refuses a symlink", async () => {
    await mkdir(rrDir(state.dir), { recursive: true, mode: 0o700 });
    const real = join(state.dir, "elsewhere.json");
    await writeFile(real, JSON.stringify(VALID), { mode: 0o600 });
    await symlink(real, credentialPath(ORIGIN));
    await expect(loadCredential(ORIGIN)).rejects.toBeInstanceOf(CredentialError);
    await expect(ensureCredential(ORIGIN)).rejects.toBeInstanceOf(CredentialError);
  });
});

describe("ensureCredential", () => {
  it("reuses rr's credential and never rewrites it", async () => {
    const file = await place(JSON.stringify(VALID));
    const before = await lstat(file);
    expect(await ensureCredential(ORIGIN)).toEqual(VALID);
    const after = await lstat(file);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
  });

  it("creates one at rr's path: folder 700, file 600, dev_ + 26 / sec_ + 52 base32, no temp file left", async () => {
    const made = await ensureCredential(ORIGIN);
    expect(made.deviceId).toMatch(/^dev_[a-z2-7]{25}[aeimquy4]$/);
    expect(made.secret).toMatch(/^sec_[a-z2-7]{51}[aq]$/);
    expect((await lstat(rrDir(state.dir))).mode & 0o777).toBe(0o700);
    const info = await lstat(credentialPath(ORIGIN));
    expect(info.mode & 0o777).toBe(0o600);
    expect(info.nlink).toBe(1);
    expect(await readdir(rrDir(state.dir))).toEqual([escapeOrigin(ORIGIN)]);
    expect(parseStrict(await readFile(credentialPath(ORIGIN), "utf8"))).toEqual(made);
    // A second call reads the same one.
    expect(await ensureCredential(ORIGIN)).toEqual(made);
  });

  it("concurrent creations agree on one winner", async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => ensureCredential(ORIGIN)));
    expect(new Set(all.map((c) => c.deviceId)).size).toBe(1);
    expect(await readdir(rrDir(state.dir))).toEqual([escapeOrigin(ORIGIN)]);
  });

  it("refuses an origin that is not canonical, creating nothing", async () => {
    await expect(ensureCredential("https://Review.example")).rejects.toBeInstanceOf(CredentialError);
    await expect(readdir(rrDir(state.dir))).rejects.toThrow();
  });
});

describe("parseStrict", () => {
  it("refuses duplicate members at any depth and escaped member names", () => {
    expect(() => parseStrict('{"outer":{"x":1,"x":2}}')).toThrow();
    expect(parseStrict('{"outer":{"x":1,"y":2}}')).toEqual({ outer: { x: 1, y: 2 } });
    expect(() => parseStrict('{"a\\u0062":1}')).toThrow();
    expect(parseStrict('{"a":"x\\"y","b":["a","a"],"c":[{"k":1},{"k":2}]}')).toMatchObject({ a: 'x"y' });
    expect(() => parseStrict("{} {}")).toThrow();
    expect(() => parseStrict(`"${"x".repeat(70_000)}"`)).toThrow();
  });
});
