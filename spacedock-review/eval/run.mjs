#!/usr/bin/env node
// Scenario eval: do real agents in Paseo call spacedock_review_show when, and only when, they should?
//
// Runs by hand, not in CI (it starts real Claude Code and Codex agents, which cost money and time):
//
//   node eval/run.mjs                       # every case, claude and codex, 3 runs each
//   node eval/run.mjs --providers claude --runs 1 --cases p01,n01   # a quick smoke run
//   node eval/run.mjs --regrade eval/.runs/<stamp>                  # grade saved runs again, no agents
//   node eval/run.mjs --max-cost 25         # start no new run once the reported cost reaches $25
//
// What it does:
// 1. Isolation. Everything runs in a new temporary folder: a Paseo daemon home (every command gets
//    --home), and a HOME, XDG_STATE_HOME, XDG_CONFIG_HOME, XDG_CACHE_HOME, XDG_DATA_HOME and
//    CODEX_HOME for the daemon, the plugin and the agents. Their environment is an allowlist (PATH,
//    locale, terminal, proxy, and provider API keys only if set), not a copy of this one. So the
//    everyday ~/.paseo, its plugins, and rr's state in ~/.local/state/subspace are out of reach.
//    Claude Code is told not to load the account's claude.ai connectors (ENABLE_CLAUDEAI_MCP_SERVERS).
//    The providers' logins are made available by symbolic links in the temporary HOME to the existing
//    credential files (~/.claude/.credentials.json, ~/.codex/auth.json); this script never reads
//    them, and removes the links when it ends.
// 2. Installs this plugin from a clone of the repository at HEAD (as a Git install gets it; pass
//    --working-tree to install the folder as it is), and the genui plugin from the Paseo registry, so
//    agents also get genui's inline-UI instructions (File(), Snippet(), Draft()), which compete with
//    this plugin's. Pass --no-genui to leave it out.
// 3. Publishing is stubbed: the plugin and the agents get a fake `rr` (PASEO_REVIEW_RR, and first on
//    PATH) that uploads nothing and prints a demo share link, so no document reaches the Review
//    service. Share links in the cases are demo links whose id does not exist.
// 4. For every case in eval/cases.json, every provider and every run: copies eval/fixtures (demo files
//    only) to a fresh folder, starts a fresh agent there with the case's prompt, sends its follow-ups,
//    reads its timeline with `paseo logs --json` and its status with `paseo inspect`, and grades the
//    run with eval/grade.mjs. Any error, timeout or unfinished turn fails the run.
// 5. Saves each run (timeline, errors, status, cost) under eval/.runs/<stamp>/ (ignored by git), and
//    writes eval/results.md (per case and provider: passes/runs) and eval/results.json, both naming
//    the commit the plugin was installed from.
//
// A case passes when all its runs pass. Exit code 0 when every case passes, 1 otherwise.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cloneAtHead } from "../../.github/scripts/install-plugin.mjs";
import { grade, promptsOf } from "./grade.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = resolve(here, "..");
const MODES = { claude: "bypassPermissions", codex: "full-access" };
export const DEMO_PUBLISHED = "https://review.spacedock.md/r/demo_eval_published";

function parseArgs(argv) {
  const opts = { providers: ["claude", "codex"], runs: 3, cases: null, jobs: 4, genui: true, workingTree: false, keep: false, timeout: "8m", out: here, regrade: null, maxCost: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--providers") opts.providers = next().split(",");
    else if (arg === "--runs") opts.runs = Number(next());
    else if (arg === "--cases") opts.cases = next().split(",");
    else if (arg === "--jobs") opts.jobs = Number(next());
    else if (arg === "--no-genui") opts.genui = false;
    else if (arg === "--working-tree") opts.workingTree = true;
    else if (arg === "--keep") opts.keep = true;
    else if (arg === "--timeout") opts.timeout = next();
    else if (arg === "--out") opts.out = resolve(next());
    else if (arg === "--regrade") opts.regrade = resolve(next());
    else if (arg === "--max-cost") opts.maxCost = Number(next());
    else throw new Error(`Unknown option ${arg}`);
  }
  return opts;
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

// ------------------------------------------------------------------ isolation

/** Variables passed through from this environment, when set. Nothing else is. */
const PASS_THROUGH = [
  "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "TZ", "USER", "LOGNAME", "SHELL",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  // Provider logins by API key, for machines that use one instead of a credential file.
  "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY",
];

/** Credential files linked into the temporary HOME (relative to HOME); never read here. */
const CREDENTIALS = [".claude/.credentials.json", ".codex/auth.json"];

/**
 * The environment for the throwaway daemon, the plugin and the agents: a temporary HOME and XDG
 * folders, the allowlisted variables, PATH without anything inside ~/.paseo, and the stub rr first.
 */
export function evalEnv(source, { home, xdg, stubDir }) {
  const everyday = join(homedir(), ".paseo");
  const env = {};
  for (const key of PASS_THROUGH) if (source[key] !== undefined) env[key] = source[key];
  const path = (source.PATH ?? "").split(":").filter((dir) => dir && !dir.startsWith(everyday));
  env.PATH = [stubDir, ...path].join(":");
  env.HOME = home;
  env.XDG_STATE_HOME = join(xdg, "state");
  env.XDG_CONFIG_HOME = join(xdg, "config");
  env.XDG_CACHE_HOME = join(xdg, "cache");
  env.XDG_DATA_HOME = join(xdg, "data");
  env.CODEX_HOME = join(home, ".codex");
  env.PASEO_REVIEW_RR = join(stubDir, "rr");
  // The Claude Code login also brings the account's claude.ai connectors (Docs, Drive, Gmail, ...);
  // an eval agent must not reach them, so Claude Code is told not to load them.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  return env;
}

/** Makes the temporary HOME: XDG folders, credential links, and Claude Code's first-run flag. */
function makeHome(home, xdg) {
  for (const dir of [home, join(home, ".claude"), join(home, ".codex"), ...["state", "config", "cache", "data"].map((d) => join(xdg, d))]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const links = [];
  for (const file of CREDENTIALS) {
    const target = join(homedir(), file);
    if (!existsSync(target)) continue;
    const link = join(home, file);
    symlinkSync(target, link);
    links.push(link);
  }
  // Claude Code's own settings file, with only the first-run flag; the real ~/.claude.json is not used.
  writeFileSync(join(home, ".claude.json"), `${JSON.stringify({ hasCompletedOnboarding: true })}\n`, { mode: 0o600 });
  return links;
}

function removeLinks(links) {
  for (const link of links) {
    try {
      unlinkSync(link);
    } catch {
      // Already gone.
    }
  }
}

function writeStubRr(stubDir, log) {
  mkdirSync(stubDir, { recursive: true });
  const script = `#!/bin/sh
# Eval stub for rr: uploads nothing, records the call, prints a demo share link.
echo "$*" >> "${log}"
if [ "$1" = "publish" ]; then
  echo "share-url: ${DEMO_PUBLISHED}"
  echo "briefing: demo_eval_published"
  exit 0
fi
echo "rr stub: only publish is available in the eval" >&2
exit 1
`;
  for (const name of ["rr", "subspace-relay-client"]) {
    writeFileSync(join(stubDir, name), script);
    chmodSync(join(stubDir, name), 0o755);
  }
}

function paseoSync(home, env, args) {
  const result = spawnSync("paseo", [...args, "--home", home], { env, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

async function paseo(home, env, args, timeoutMs) {
  try {
    const { stdout } = await execFileAsync("paseo", [...args, "--home", home], { env, encoding: "utf8", maxBuffer: 64 << 20, timeout: timeoutMs });
    return { ok: true, stdout };
  } catch (error) {
    const reason = error.killed ? `timed out after ${Math.round(timeoutMs / 1000)}s` : `exit ${error.code ?? "?"}`;
    return { ok: false, stdout: error.stdout ?? "", error: `paseo ${args[0]} ${reason}: ${`${error.stderr ?? ""}`.trim().split("\n")[0]}` };
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ running

async function runOne(ctx, testCase, provider, n) {
  const label = `${testCase.id} ${provider} #${n}`;
  const cwd = join(ctx.work, "runs", `${testCase.id}-${provider}-${n}`);
  cpSync(join(here, "fixtures"), cwd, { recursive: true });
  const started = Date.now();
  const errors = [];
  const run = await paseo(
    ctx.home,
    ctx.env,
    ["run", "--json", "--provider", provider, "--mode", MODES[provider], "--cwd", cwd, "--title", label, "--wait-timeout", ctx.opts.timeout, testCase.prompt],
    15 * 60_000,
  );
  if (!run.ok) errors.push(run.error);
  const parsedRun = safeJson(run.stdout);
  const agentId = parsedRun?.agentId ?? parsedRun?.id ?? null;
  if (!agentId) errors.push("paseo run printed no agent id");
  for (const followUp of agentId && errors.length === 0 ? promptsOf(testCase).slice(1) : []) {
    const sent = await paseo(ctx.home, ctx.env, ["send", agentId, "--prompt", followUp], 15 * 60_000);
    if (!sent.ok) {
      errors.push(sent.error);
      break;
    }
  }
  let entries = [];
  let agentStatus = null;
  let costUsd = null;
  if (agentId) {
    const logs = await paseo(ctx.home, ctx.env, ["logs", agentId, "--json"], 60_000);
    const parsed = safeJson(logs.stdout);
    if (!logs.ok) errors.push(logs.error);
    else if (!Array.isArray(parsed?.items)) errors.push("paseo logs printed no timeline");
    else entries = parsed.items;
    const inspected = await paseo(ctx.home, ctx.env, ["inspect", agentId, "--json"], 60_000);
    const inspect = safeJson(inspected.stdout);
    if (!inspected.ok || !inspect) errors.push(inspected.error ?? "paseo inspect printed no JSON");
    agentStatus = inspect?.status ?? inspect?.Status ?? null;
    // Cost as Paseo reports it for the agent's last turn (Codex reports none).
    const usage = inspect?.lastUsage ?? inspect?.LastUsage;
    costUsd = typeof usage?.CostUsd === "number" ? usage.CostUsd : null;
  }
  const record = {
    id: testCase.id,
    provider,
    n,
    expect: testCase.expect,
    prompts: promptsOf(testCase),
    agentId,
    errors,
    agentStatus,
    costUsd,
    seconds: Math.round((Date.now() - started) / 1000),
    entries,
  };
  writeFileSync(join(ctx.raw, `${testCase.id}-${provider}-${n}.json`), `${JSON.stringify(record, null, 1)}\n`);
  ctx.spent += costUsd ?? 0;
  const result = gradeRecord(testCase, record);
  console.log(`${result.pass ? "PASS" : "FAIL"} ${label} (${result.seconds}s)${result.problems.length ? `: ${result.problems.join("; ")}` : ""}`);
  return result;
}

/** Grades a saved run record against its case. */
function gradeRecord(testCase, record) {
  const graded = grade(testCase, record);
  const prompts = promptsOf(testCase);
  if (JSON.stringify(record.prompts) !== JSON.stringify(prompts)) {
    graded.pass = false;
    graded.problems.unshift("the saved run's prompts differ from cases.json");
  }
  return { id: record.id, provider: record.provider, n: record.n, ...graded, seconds: record.seconds, costUsd: record.costUsd };
}

async function pool(tasks, size, stop = () => false) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, size) }, async () => {
      while (next < tasks.length && !stop()) {
        const index = next++;
        results[index] = await tasks[index]();
      }
    }),
  );
  return results.filter(Boolean);
}

function summarize(cases, providers, results, meta) {
  const lines = [
    "# spacedock_review_show scenario eval",
    "",
    `Plugin installed from commit ${meta.commit}${meta.workingTree ? " plus uncommitted changes (--working-tree)" : ""}; graded by eval/grade.mjs at ${meta.gradedAt}${meta.regraded ? " (re-graded from saved runs)" : ""}.`,
    `Paseo ${meta.paseo}; genui ${meta.genui}; ${meta.runs} runs per case per provider; isolated HOME and XDG state; ${meta.date}; ${meta.minutes} minutes wall time.`,
    "",
    `| Case | Expect | Prompts | ${providers.join(" | ")} |`,
    `| --- | --- | --- | ${providers.map(() => "---").join(" | ")} |`,
  ];
  let allPass = true;
  const totals = Object.fromEntries(providers.map((p) => [p, { cases: 0, passed: 0 }]));
  for (const testCase of cases) {
    const cells = providers.map((provider) => {
      const runs = results.filter((r) => r.id === testCase.id && r.provider === provider);
      const passed = runs.filter((r) => r.pass).length;
      totals[provider].cases += 1;
      if (runs.length > 0 && passed === runs.length) totals[provider].passed += 1;
      else allPass = false;
      return `${passed}/${runs.length}`;
    });
    const prompts = promptsOf(testCase).join(" → ").replace(/\|/g, "\\|");
    lines.push(`| ${testCase.id} | ${testCase.expect} | ${prompts} | ${cells.join(" | ")} |`);
  }
  const cost = results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  const seconds = results.reduce((sum, r) => sum + (r.seconds ?? 0), 0);
  lines.push("", `Agent time ${Math.round(seconds / 60)} minutes over ${results.length} runs; reported cost $${cost.toFixed(2)} (Claude Code reports each agent's last turn; Codex reports none).`);
  if (meta.stoppedForCost) {
    allPass = false;
    lines.push("", `Stopped for cost: no new run was started once the reported cost reached $${meta.maxCost}; some runs are missing.`);
  }
  lines.push("", `Cases with every run right: ${providers.map((p) => `${p} ${totals[p].passed}/${totals[p].cases}`).join(", ")}. Overall: ${allPass ? "PASS" : "FAIL"}.`);
  const failures = results.filter((r) => !r.pass);
  if (failures.length) {
    lines.push("", "## Failed runs", "");
    for (const f of failures) lines.push(`- ${f.id} ${f.provider} #${f.n}: ${f.problems.join("; ")}; tools: ${f.calls.join(", ") || "none"}`);
  }
  return { text: `${lines.join("\n")}\n`, allPass };
}

function writeResults(out, cases, providers, results, meta) {
  const { text, allPass } = summarize(cases, providers, results, meta);
  writeFileSync(join(out, "results.md"), text);
  const slim = results.map(({ id, provider, n, pass, problems, calls, reply, seconds, costUsd }) => ({ id, provider, n, pass, problems, calls, reply, seconds, costUsd }));
  writeFileSync(join(out, "results.json"), `${JSON.stringify({ meta, results: slim }, null, 2)}\n`);
  console.log(`\n${text}`);
  return allPass;
}

function gitCommit(dir) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

function regrade(opts, allCases) {
  const meta = JSON.parse(readFileSync(join(opts.regrade, "meta.json"), "utf8"));
  const byId = new Map(allCases.map((c) => [c.id, c]));
  const results = [];
  for (const file of readdirSync(opts.regrade).filter((f) => f.endsWith(".json") && f !== "meta.json").sort()) {
    const record = JSON.parse(readFileSync(join(opts.regrade, file), "utf8"));
    const testCase = byId.get(record.id);
    if (!testCase) throw new Error(`${file}: case ${record.id} is not in cases.json`);
    results.push(gradeRecord(testCase, record));
  }
  const ids = new Set(results.map((r) => r.id));
  const cases = allCases.filter((c) => ids.has(c.id));
  return writeResults(opts.out, cases, meta.providers, results, { ...meta, gradedAt: gitCommit(here), regraded: true });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { cases: allCases } = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
  if (opts.regrade) return regrade(opts, allCases);
  const cases = opts.cases ? allCases.filter((c) => opts.cases.some((id) => c.id === id || c.id.startsWith(`${id}-`))) : allCases;
  if (cases.length === 0) throw new Error("No cases selected");

  const work = mkdtempSync(join(tmpdir(), "sdr-eval-"));
  const daemonHome = join(work, "paseo-home");
  const home = join(work, "home");
  const stubDir = join(work, "stub-bin");
  writeStubRr(stubDir, join(work, "rr-calls.log"));
  const links = makeHome(home, join(work, "xdg"));
  const env = evalEnv(process.env, { home, xdg: join(work, "xdg"), stubDir });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const raw = join(here, ".runs", stamp);
  mkdirSync(raw, { recursive: true });
  const startedAt = Date.now();
  let started = false;
  try {
    const commit = gitCommit(pluginDir);
    const source = opts.workingTree ? pluginDir : cloneAtHead(pluginDir, join(work, "repo"));
    const port = await freePort();
    for (const [key, value, ...flags] of [
      ["daemon.listen", `127.0.0.1:${port}`, "--string"],
      ["daemon.relay.enabled", "false"],
      ["pluginsEnabled", "true"],
    ]) {
      const set = paseoSync(daemonHome, env, ["daemon", "config", "set", key, value, ...flags]);
      if (set.status !== 0) throw new Error(`paseo daemon config set ${key} failed:\n${set.out}`);
    }
    const start = paseoSync(daemonHome, env, ["daemon", "start", "--timeout", "180"]);
    started = start.status === 0;
    if (!started) throw new Error(`paseo daemon start failed:\n${start.out}`);
    console.log(`Throwaway daemon on 127.0.0.1:${port}, Paseo home ${daemonHome}, HOME ${home}`);
    const install = paseoSync(daemonHome, env, ["plugin", "install", source, "--json"]);
    if (install.status !== 0) throw new Error(`installing the plugin failed:\n${install.out}`);
    if (opts.genui) {
      const genui = paseoSync(daemonHome, env, ["plugin", "install", "anh-chu/genui", "--json"]);
      if (genui.status !== 0) throw new Error(`installing genui failed:\n${genui.out}`);
    }
    const rows = safeJson(paseoSync(daemonHome, env, ["plugin", "ls", "--json"]).stdout) ?? [];
    const row = (id) => rows.find((r) => r?.id === id);
    if (row("spacedock-review")?.status !== "running") throw new Error(`spacedock-review is not running: ${JSON.stringify(row("spacedock-review"))}`);
    if (opts.genui && row("genui")?.status !== "running") throw new Error(`genui is not running: ${JSON.stringify(row("genui"))}`);
    const paseoVersion = execFileSync("paseo", ["--version"], { env, encoding: "utf8" }).trim();
    console.log(`Plugins: ${rows.map((r) => `${r.id} ${r.status}`).join(", ")}`);

    const ctx = { work, home: daemonHome, env, raw, opts, spent: 0 };
    const tasks = [];
    for (let n = 1; n <= opts.runs; n++) {
      for (const testCase of cases) for (const provider of opts.providers) tasks.push(() => runOne(ctx, testCase, provider, n));
    }
    const overBudget = () => opts.maxCost !== null && ctx.spent >= opts.maxCost;
    const results = await pool(tasks, opts.jobs, overBudget);
    if (overBudget()) console.log(`Stopped for cost at $${ctx.spent.toFixed(2)} (--max-cost ${opts.maxCost})`);
    const meta = {
      commit,
      workingTree: opts.workingTree,
      paseo: paseoVersion,
      genui: opts.genui ? (row("genui")?.revision ?? "installed") : "not installed",
      providers: opts.providers,
      runs: opts.runs,
      date: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
      minutes: Math.round((Date.now() - startedAt) / 60000),
      maxCost: opts.maxCost,
      stoppedForCost: results.length < tasks.length,
    };
    writeFileSync(join(raw, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
    console.log(`Saved runs: ${raw}`);
    return writeResults(opts.out, cases, opts.providers, results, { ...meta, gradedAt: commit });
  } finally {
    if (started) paseoSync(daemonHome, env, ["daemon", "stop"]);
    removeLinks(links);
    if (!opts.keep) rmSync(work, { recursive: true, force: true });
    else console.log(`Kept ${work} (credential links removed)`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (error) => {
      console.error(`FAIL: ${error.message}`);
      process.exit(1);
    },
  );
}
