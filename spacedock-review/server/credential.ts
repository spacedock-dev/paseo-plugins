// This computer's device credential for one Review origin, in the file rr (subspace-relay-client) uses, so
// rr and the plugin are one device and one pairing covers both. The rules are the service's own (/pair.md):
// the file is `<state>/subspace/relay/<escaped origin>.json`, its folder a real mode-700 folder and the file
// a regular mode-600 file, both owned by this user; an existing file is never replaced, and a new one is
// installed with a no-clobber hard link. The secret is never logged, returned to a client or put in an
// error message.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { rrCredentialDir } from "./relay";

export interface DeviceCredential {
  deviceId: string;
  secret: string;
}

/** The credential is there but may not be used: wrong owner, mode, kind or contents. Never replaced. */
export class CredentialError extends Error {}

const DEVICE_ID = /^dev_[a-z2-7]{25}[aeimquy4]$/;
const SECRET = /^sec_[a-z2-7]{51}[aq]$/;

/**
 * The origin as the credential's identity: https (http only for localhost or 127.0.0.1), a lowercase DNS
 * name or IPv4 address, no default port, nothing after the authority. Null for any other spelling: the plugin
 * stops rather than choose another credential identity.
 */
export function canonicalOrigin(origin: string): string | null {
  const match = /^(https|http):\/\/([a-z0-9][a-z0-9.-]*)(?::([0-9]+))?$/.exec(origin);
  if (!match) return null;
  const [, scheme, host, port] = match;
  if (host.includes("..") || host.endsWith(".") || host.length > 253) return null;
  const labels = host.split(".");
  if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) && label.length <= 63)) return null;
  if (/^[0-9.]+$/.test(host)) {
    if (labels.length !== 4) return null;
    if (!labels.every((label) => /^(0|[1-9][0-9]{0,2})$/.test(label) && Number(label) <= 255)) return null;
  }
  if (port !== undefined) {
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return null;
    if ((scheme === "https" && port === "443") || (scheme === "http" && port === "80")) return null;
  }
  if (scheme === "http" && host !== "localhost" && host !== "127.0.0.1") return null;
  return origin;
}

/** The file name rr gives an origin: every byte but `[a-z0-9.-]` as uppercase `%HH`, then `.json`. */
export function escapeOrigin(origin: string): string {
  let out = "";
  for (const byte of Buffer.from(origin, "utf8")) {
    const c = String.fromCharCode(byte);
    out += /[a-z0-9.-]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `${out}.json`;
}

export function credentialPath(origin: string): string {
  return join(rrCredentialDir(), escapeOrigin(origin));
}

const uid = () => (typeof process.getuid === "function" ? process.getuid() : -1);

async function checkDir(dir: string): Promise<void> {
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new CredentialError("The credential folder is not a real folder.");
  if (uid() !== -1 && info.uid !== uid()) throw new CredentialError("The credential folder belongs to another user.");
  if ((info.mode & 0o777) !== 0o700) throw new CredentialError("The credential folder is not private (mode 700).");
}

/** Lowercase RFC 4648 base32, no padding. */
export function base32(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

/**
 * The bytes of the private file at `file`, or null when there is none. The file is opened without following a
 * symbolic link (O_NOFOLLOW) and checked on that same descriptor (a regular file of this user, mode 600)
 * before it is read from it, so nothing swapped in between a check and the read is ever read.
 */
export async function readPrivateFile(file: string): Promise<Buffer | null> {
  let handle;
  try {
    // O_NONBLOCK: a FIFO put in its place cannot hang the open.
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP" || code === "EMLINK") throw new CredentialError("The credential is not a regular file.");
    throw new CredentialError("The credential file cannot be read.");
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new CredentialError("The credential is not a regular file.");
    if (uid() !== -1 && info.uid !== uid()) throw new CredentialError("The credential file belongs to another user.");
    if ((info.mode & 0o777) !== 0o600) throw new CredentialError("The credential file is not private (mode 600).");
    if (info.size > 4096) throw new CredentialError("The credential file is not valid.");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * The credential for `origin`, checked as /pair.md requires; null when there is none. A file that is there
 * but unsafe or malformed throws CredentialError and is left as it is.
 */
export async function loadCredential(origin: string): Promise<DeviceCredential | null> {
  const file = credentialPath(origin);
  let exists = true;
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false;
    else throw new CredentialError("The credential file cannot be read.");
  }
  if (!exists) return null;
  await checkDir(rrCredentialDir()).catch((error: unknown) => {
    throw error instanceof CredentialError ? error : new CredentialError("The credential folder cannot be read.");
  });
  const bytes = await readPrivateFile(file);
  if (!bytes) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new CredentialError("The credential file is not valid.");
  }
  const { deviceId, secret } = (raw ?? {}) as Record<string, unknown>;
  if (typeof raw !== "object" || Array.isArray(raw) || typeof deviceId !== "string" || typeof secret !== "string") {
    throw new CredentialError("The credential file is not valid.");
  }
  if (!DEVICE_ID.test(deviceId) || !SECRET.test(secret)) throw new CredentialError("The credential file is not valid.");
  return { deviceId, secret };
}

/** SHA-256 of the credential file's bytes, to tell later whether a pairing record still fits it. */
export async function credentialHash(origin: string): Promise<string> {
  const bytes = await readPrivateFile(credentialPath(origin));
  if (!bytes) throw new CredentialError("The credential file is gone.");
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The credential for `origin`: rr's (or an earlier one of the plugin's) when there is one, else a new one
 * created at the same path. A concurrent creation by rr wins: the plugin then uses the winner.
 */
export async function ensureCredential(origin: string): Promise<DeviceCredential> {
  if (!canonicalOrigin(origin)) throw new CredentialError("The Review address is not in canonical form.");
  const existing = await loadCredential(origin);
  if (existing) return existing;
  const dir = rrCredentialDir();
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  } catch {
    throw new CredentialError("The credential folder cannot be created.");
  }
  await checkDir(dir);
  const device = randomBytes(16);
  const secretBytes = randomBytes(32);
  const deviceId = `dev_${base32(device)}`;
  const secret = `sec_${base32(secretBytes)}`;
  if (!DEVICE_ID.test(deviceId) || !SECRET.test(secret)) throw new CredentialError("Could not create a credential.");
  const tmp = join(dir, `.credential.${randomBytes(6).toString("hex")}`);
  const handle = await open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify({ deviceId, secret }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(tmp, credentialPath(origin));
  } catch (error) {
    // Another process installed one first: keep theirs.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      await unlink(tmp).catch(() => {});
      throw new CredentialError("Could not install the credential.");
    }
  }
  await unlink(tmp).catch(() => {});
  const winner = await loadCredential(origin);
  if (!winner) throw new CredentialError("Could not install the credential.");
  return winner;
}
