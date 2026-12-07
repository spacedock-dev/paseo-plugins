// A fake rr for the pairing tests: a real executable, found through PASEO_REVIEW_RR, that prints the
// placeholder JSON events a scenario lists. It never contacts anything. Demo values only.
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import { PAIR_EVENT_NAMES as N } from "../server/rr-pair-events";

export const DEMO_ORIGIN = "https://review.example";
export const DEMO_CODE = "ABCD-1234";
export const DEMO_LINK = "https://review.example/pair/demo";
export const DEMO_EMAIL = "demo@example.com";

/** One step of a run: print a line, print to stderr, sleep, wait for a file, write rr's credential, exit. */
export type Step =
  | { out: string }
  | { err: string }
  | { sleep: number }
  | { waitFile: string }
  | { credential: string }
  | { exit: number }
  | { hold: true };

export interface Scenario {
  /** The steps of each `rr pair` run that starts a pairing, in order. */
  runs: Step[][];
  /** What `rr pair --status` prints. */
  status?: { stdout: string; exit?: number; waitFile?: string };
  /** Lines printed when rr gets SIGTERM, before it exits. */
  onTerm?: string[];
  /** rr ignores SIGTERM (only SIGKILL ends it). */
  ignoreTerm?: boolean;
}

export const ev = {
  started: (link = DEMO_LINK, code = DEMO_CODE, expiresInMs = 9 * 60_000) =>
    JSON.stringify({
      event: N.started,
      origin: DEMO_ORIGIN,
      link,
      code,
      expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    }),
  pending: (fields: Record<string, unknown> = {}) => JSON.stringify({ event: N.pending, ...fields }),
  paired: (email = DEMO_EMAIL) => JSON.stringify({ event: N.paired, origin: DEMO_ORIGIN, account: { email, name: "Demo" } }),
  expired: () => JSON.stringify({ event: N.expired }),
  cancelled: () => JSON.stringify({ event: N.cancelled }),
};

const SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_RR_SCENARIO, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_RR_LOG, JSON.stringify(args) + "\\n");
fs.appendFileSync(process.env.FAKE_RR_LOG + (args.includes("--status") ? ".status-pids" : ".pids"), process.pid + "\\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on("SIGTERM", () => {
  if (scenario.ignoreTerm) return;
  for (const line of scenario.onTerm || []) process.stdout.write(line + "\\n");
  process.stdout.write("", () => process.exit(0));
});
async function main() {
  if (args.includes("--status")) {
    const status = scenario.status || { stdout: "", exit: 1 };
    if (status.waitFile) while (!fs.existsSync(status.waitFile)) await sleep(10);
    process.stdout.write(status.stdout, () => process.exit(status.exit || 0));
    return;
  }
  const runs = fs.readFileSync(process.env.FAKE_RR_LOG, "utf8").trim().split("\\n")
    .map((l) => JSON.parse(l)).filter((a) => !a.includes("--status")).length;
  const steps = scenario.runs[runs - 1] || [];
  for (const step of steps) {
    if ("out" in step) process.stdout.write(step.out + "\\n");
    else if ("err" in step) process.stderr.write(step.err + "\\n");
    else if ("sleep" in step) await sleep(step.sleep);
    else if ("waitFile" in step) while (!fs.existsSync(step.waitFile)) await sleep(10);
    else if ("credential" in step) {
      const dir = path.join(process.env.XDG_STATE_HOME, "subspace", "relay");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, encodeURIComponent(step.credential) + ".json"), "{}");
    } else if ("exit" in step) { process.stdout.write("", () => process.exit(step.exit)); return; }
    else if ("hold" in step) { setInterval(() => {}, 1000); return; }
  }
}
main();
`;

/** Installs the fake rr in `dir` and points PASEO_REVIEW_RR at it. Returns a reader of its argv log. */
export async function installFakeRr(
  dir: string,
  scenario: Scenario,
): Promise<{ calls: () => Promise<string[][]>; pids: () => Promise<number[]>; statusPids: () => Promise<number[]> }> {
  const bin = join(dir, "rr");
  const log = join(dir, "rr-calls.log");
  const file = join(dir, "rr-scenario.json");
  await writeFile(bin, SCRIPT);
  await chmod(bin, 0o755);
  await writeFile(log, "");
  await writeFile(file, JSON.stringify(scenario));
  vi.stubEnv("PASEO_REVIEW_RR", bin);
  vi.stubEnv("FAKE_RR_LOG", log);
  vi.stubEnv("FAKE_RR_SCENARIO", file);
  await writeFile(`${log}.pids`, "");
  await writeFile(`${log}.status-pids`, "");
  const pidsIn = async (file: string) =>
    (await readFile(file, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map(Number);
  return {
    statusPids: () => pidsIn(`${log}.status-pids`),
    pids: async () =>
      (await readFile(`${log}.pids`, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map(Number),
    calls: async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
  };
}
