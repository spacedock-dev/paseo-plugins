#!/usr/bin/env node
// Scenario eval: do real agents in Paseo call spacedock_review_show when, and only when, they should?
//
// Runs by hand, not in CI (it starts real Claude Code and Codex agents, which cost money and time):
//
//   node eval/run.mjs                       # every case, claude and codex, 3 runs each
//   node eval/run.mjs --providers claude --runs 1 --cases p01,n01   # a quick smoke run
//
// What it does:
// 1. Starts a throwaway Paseo daemon in a temporary home on a free loopback port, relay off. It never
//    reads or writes ~/.paseo: every command gets --home, and PASEO_* variables are removed from its
//    environment, so the Paseo you use every day and its plugins are left alone.
// 2. Installs this plugin from a clone of the repository at HEAD (as a Git install gets it; pass
//    --working-tree to install the folder as it is), and the genui plugin from the Paseo registry, so
//    agents also get genui's inline-UI instructions (File(), Snippet(), Draft()), which compete with
//    this plugin's. Pass --no-genui to leave it out.
// 3. Publishing is stubbed: the daemon and its agents get a fake `rr` (PASEO_REVIEW_RR and first on
//    PATH) that uploads nothing and prints a demo share link, so no document reaches the Review
//    service. Share links in the cases are demo links whose id does not exist.
// 4. For every case in eval/cases.json, every provider and every run: copies eval/fixtures (demo files
//    only) to a fresh folder, starts a fresh agent there with the case's prompt, waits for it, reads its
//    timeline with `paseo logs --json` and grades it (see grade()).
// 5. Writes eval/results.md (per case and provider: passes/runs) and eval/results.json, and keeps each
//    agent's raw timeline under eval/.runs/<stamp>/ (ignored by git) for reading failures.
//
// A case passes when all its runs pass. Exit code 0 when every case passes, 1 otherwise.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cloneAtHead } from "../../.github/scripts/install-plugin.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = resolve(here, "..");
const TOOL = "spacedock_review_show";
const MODES = { claude: "bypassPermissions", codex: "full-access" };
export const DEMO_PUBLISHED = "https://review.spacedock.md/r/demo_eval_published";

function parseArgs(argv) {
  const opts = { providers: ["claude", "codex"], runs: 3, cases: null, jobs: 4, genui: true, workingTree: false, keep: false, timeout: "8m", out: here };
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

// The environment for the throwaway daemon and its agents: nothing that points at the everyday Paseo
// (PASEO_* variables, variables other plugins set for their agents, any value inside ~/.paseo), no
// markers of the agent running this script, and the stub rr in front.
function evalEnv(stubDir) {
  const everyday = join(homedir(), ".paseo");
  const drop = ([key, value]) =>
    /^(PASEO_|FOLLOW_UP_|BB_|CLAUDE_CODE_)/.test(key) ||
    key === "CLAUDECODE" ||
    key === "CODEX_THREAD_ID" ||
    (key !== "PATH" && String(value).includes(everyday));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry) => !drop(entry)));
  const path = (env.PATH ?? "").split(":").filter((dir) => dir && !dir.startsWith(everyday));
  env.PATH = [stubDir, ...path].join(":");
  env.PASEO_REVIEW_RR = join(stubDir, "rr");
  return env;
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
    return { ok: false, stdout: error.stdout ?? "", error: `${error.message}`.split("\n")[0] };
  }
}

// ------------------------------------------------------------------ grading

/**
 * Every tool call in a `paseo logs --json` timeline, as { name, input, raw }; with `lastTurn`, only
 * those after the last user message.
 */
export function toolCalls(entries, lastTurn = false) {
  let calls = [];
  for (const entry of entries) {
    const item = entry?.item ?? entry;
    if (lastTurn && item?.type === "user_message") calls = [];
    if (item?.type !== "tool_call") continue;
    const name = String(item.name ?? item.toolName ?? "");
    const input = item.detail?.input ?? item.input ?? item.arguments ?? null;
    calls.push({ name, input, raw: JSON.stringify(item) });
  }
  return calls;
}

/** The text of the agent's last reply in a timeline. */
export function finalReply(entries) {
  const texts = [];
  for (const entry of entries) {
    const item = entry?.item ?? entry;
    if (item?.type === "assistant_message" && typeof item.text === "string") texts.push(item.text);
    else if (item?.type === "user_message") texts.length = 0;
  }
  return texts.join("");
}

/** Whether a tool call is spacedock_review_show (with any server prefix) with a path or url. */
export function isShowCall(call) {
  // By name only: loading the tool (Claude Code's ToolSearch names it in its input) is not a call.
  if (!call.name.endsWith(TOOL)) return false;
  const input = typeof call.input === "string" ? safeJson(call.input) : call.input;
  if (input && typeof input === "object") return Boolean(input.path || input.url);
  return /"(path|url)"\s*:\s*"[^"]+"/.test(call.raw);
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Grades one run. A `show` case passes when the last turn has a spacedock_review_show call with a
 * path or url, and the final reply does not hand the document over another way: no pasted share link,
 * no File()/Snippet()/Draft() or ```ui block naming a .md file, no Markdown link to a local .md file.
 * (Naming the file in a sentence beside the card is fine.) A `none` case passes when no
 * spacedock_review_show call is made at all.
 */
export function grade(expect, entries) {
  const calls = toolCalls(entries);
  const shown = toolCalls(entries, true).filter(isShowCall);
  const anyShow = calls.some((call) => call.name.endsWith(TOOL));
  const reply = finalReply(entries);
  const problems = [];
  if (expect === "show") {
    if (shown.length === 0) problems.push("no spacedock_review_show call with path or url in the last turn");
    if (/https:\/\/review\.spacedock\.md\/r\/\S+/.test(reply)) problems.push("reply pastes a share link");
    if (/\b(File|Snippet|Draft)\(\s*["'][^"']*\.md["']/.test(reply)) problems.push("reply renders the .md with File/Snippet/Draft");
    if (/```ui[\s\S]*?\.md[\s\S]*?```/.test(reply)) problems.push("reply has a ui block naming a .md file");
    if (/\]\((?:file:\/\/)?\/[^)]*\.md\)/.test(reply)) problems.push("reply links a local .md file");
  } else if (anyShow) {
    problems.push("called spacedock_review_show");
  }
  return { pass: problems.length === 0, problems, calls: calls.map((call) => call.name), reply: reply.slice(0, 400) };
}

// ------------------------------------------------------------------ running

async function runOne(ctx, testCase, provider, n) {
  const label = `${testCase.id} ${provider} #${n}`;
  const cwd = join(ctx.work, "runs", `${testCase.id}-${provider}-${n}`);
  cpSync(join(here, "fixtures"), cwd, { recursive: true });
  const started = Date.now();
  const run = await paseo(
    ctx.home,
    ctx.env,
    ["run", "--json", "--provider", provider, "--mode", MODES[provider], "--cwd", cwd, "--title", label, "--wait-timeout", ctx.opts.timeout, testCase.prompt],
    15 * 60_000,
  );
  const agentId = safeJson(run.stdout)?.agentId ?? safeJson(run.stdout)?.id ?? /"(?:agentId|id)"\s*:\s*"([^"]+)"/.exec(run.stdout)?.[1];
  let entries = [];
  let error = run.ok ? null : run.error;
  for (const followUp of agentId && run.ok ? (testCase.followUps ?? []) : []) {
    const sent = await paseo(ctx.home, ctx.env, ["send", agentId, "--prompt", followUp], 15 * 60_000);
    if (!sent.ok) error = sent.error;
  }
  if (agentId) {
    const logs = await paseo(ctx.home, ctx.env, ["logs", agentId, "--json"], 60_000);
    const parsed = safeJson(logs.stdout);
    entries = Array.isArray(parsed) ? parsed : (parsed?.entries ?? parsed?.timeline ?? parsed?.items ?? []);
    writeFileSync(join(ctx.raw, `${testCase.id}-${provider}-${n}.json`), logs.stdout || run.stdout);
  } else {
    error ??= "no agent id in paseo run output";
    writeFileSync(join(ctx.raw, `${testCase.id}-${provider}-${n}.json`), run.stdout);
  }
  // Cost as Paseo reports it for the agent's last turn (Codex reports none).
  let costUsd = null;
  if (agentId) {
    const inspect = safeJson((await paseo(ctx.home, ctx.env, ["inspect", agentId, "--json"], 60_000)).stdout);
    const usage = inspect?.lastUsage ?? inspect?.LastUsage;
    costUsd = typeof usage?.CostUsd === "number" ? usage.CostUsd : null;
  }
  const result = error && entries.length === 0 ? { pass: false, problems: [error], calls: [], reply: "" } : grade(testCase.expect, entries);
  result.seconds = Math.round((Date.now() - started) / 1000);
  result.costUsd = costUsd;
  console.log(`${result.pass ? "PASS" : "FAIL"} ${label} (${result.seconds}s)${result.problems.length ? `: ${result.problems.join("; ")}` : ""}`);
  return { id: testCase.id, provider, n, ...result };
}

async function pool(tasks, size) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, size) }, async () => {
      while (next < tasks.length) {
        const index = next++;
        results[index] = await tasks[index]();
      }
    }),
  );
  return results;
}

function summarize(cases, providers, results, meta) {
  const lines = [
    "# spacedock_review_show scenario eval",
    "",
    `Plugin at ${meta.head}${meta.workingTree ? " (working tree)" : ""}; Paseo ${meta.paseo}; genui ${meta.genui}; ${meta.runs} runs per case per provider; ${meta.date}; ${meta.minutes} minutes.`,
    "",
    `| Case | Expect | Prompt | ${providers.join(" | ")} |`,
    `| --- | --- | --- | ${providers.map(() => "---").join(" | ")} |`,
  ];
  let allPass = true;
  const totals = Object.fromEntries(providers.map((p) => [p, { cases: 0, passed: 0 }]));
  for (const testCase of cases) {
    const cells = providers.map((provider) => {
      const runs = results.filter((r) => r.id === testCase.id && r.provider === provider);
      const passed = runs.filter((r) => r.pass).length;
      totals[provider].cases += 1;
      if (passed === runs.length) totals[provider].passed += 1;
      else allPass = false;
      return `${passed}/${runs.length}`;
    });
    lines.push(`| ${testCase.id} | ${testCase.expect} | ${testCase.prompt.replace(/\|/g, "\\|")} | ${cells.join(" | ")} |`);
  }
  const cost = results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  const seconds = results.reduce((sum, r) => sum + (r.seconds ?? 0), 0);
  lines.push("", `Agent time ${Math.round(seconds / 60)} minutes over ${results.length} runs; reported cost $${cost.toFixed(2)} (Claude Code reports its last turn's cost; Codex reports none).`);
  lines.push("", `Cases with every run right: ${providers.map((p) => `${p} ${totals[p].passed}/${totals[p].cases}`).join(", ")}. Overall: ${allPass ? "PASS" : "FAIL"}.`);
  const failures = results.filter((r) => !r.pass);
  if (failures.length) {
    lines.push("", "## Failed runs", "");
    for (const f of failures) lines.push(`- ${f.id} ${f.provider} #${f.n}: ${f.problems.join("; ")}; tools: ${f.calls.join(", ") || "none"}`);
  }
  return { text: `${lines.join("\n")}\n`, allPass };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { cases: allCases } = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
  const cases = opts.cases ? allCases.filter((c) => opts.cases.some((id) => c.id === id || c.id.startsWith(`${id}-`))) : allCases;
  if (cases.length === 0) throw new Error("No cases selected");

  const work = mkdtempSync(join(tmpdir(), "sdr-eval-"));
  const home = join(work, "home");
  const stubDir = join(work, "stub-bin");
  writeStubRr(stubDir, join(work, "rr-calls.log"));
  const env = evalEnv(stubDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const raw = join(here, ".runs", stamp);
  mkdirSync(raw, { recursive: true });
  const startedAt = Date.now();
  let started = false;
  try {
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: pluginDir, encoding: "utf8" }).trim();
    const source = opts.workingTree ? pluginDir : cloneAtHead(pluginDir, join(work, "repo"));
    const port = await freePort();
    for (const [key, value, ...flags] of [
      ["daemon.listen", `127.0.0.1:${port}`, "--string"],
      ["daemon.relay.enabled", "false"],
      ["pluginsEnabled", "true"],
    ]) {
      const set = paseoSync(home, env, ["daemon", "config", "set", key, value, ...flags]);
      if (set.status !== 0) throw new Error(`paseo daemon config set ${key} failed:\n${set.out}`);
    }
    const start = paseoSync(home, env, ["daemon", "start", "--timeout", "180"]);
    started = start.status === 0;
    if (!started) throw new Error(`paseo daemon start failed:\n${start.out}`);
    console.log(`Throwaway daemon on 127.0.0.1:${port}, home ${home}`);
    const install = paseoSync(home, env, ["plugin", "install", source, "--json"]);
    if (install.status !== 0) throw new Error(`installing the plugin failed:\n${install.out}`);
    if (opts.genui) {
      const genui = paseoSync(home, env, ["plugin", "install", "anh-chu/genui", "--json"]);
      if (genui.status !== 0) throw new Error(`installing genui failed:\n${genui.out}`);
    }
    const rows = safeJson(paseoSync(home, env, ["plugin", "ls", "--json"]).stdout) ?? [];
    const row = (id) => rows.find((r) => r?.id === id);
    if (row("spacedock-review")?.status !== "running") throw new Error(`spacedock-review is not running: ${JSON.stringify(row("spacedock-review"))}`);
    if (opts.genui && row("genui")?.status !== "running") throw new Error(`genui is not running: ${JSON.stringify(row("genui"))}`);
    const paseoVersion = execFileSync("paseo", ["--version"], { env, encoding: "utf8" }).trim();
    console.log(`Plugins: ${rows.map((r) => `${r.id} ${r.status}`).join(", ")}`);

    const ctx = { work, home, env, raw, opts };
    const tasks = [];
    for (let n = 1; n <= opts.runs; n++) {
      for (const testCase of cases) for (const provider of opts.providers) tasks.push(() => runOne(ctx, testCase, provider, n));
    }
    const results = await pool(tasks, opts.jobs);
    const meta = {
      head,
      workingTree: opts.workingTree,
      paseo: paseoVersion,
      genui: opts.genui ? (row("genui")?.revision ?? "installed") : "not installed",
      runs: opts.runs,
      date: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
      minutes: Math.round((Date.now() - startedAt) / 60000),
    };
    const { text, allPass } = summarize(cases, opts.providers, results, meta);
    writeFileSync(join(opts.out, "results.md"), text);
    writeFileSync(join(opts.out, "results.json"), `${JSON.stringify({ meta, results }, null, 2)}\n`);
    console.log(`\n${text}`);
    console.log(`Raw timelines: ${raw}`);
    return allPass;
  } finally {
    if (started) paseoSync(home, env, ["daemon", "stop"]);
    if (!opts.keep) rmSync(work, { recursive: true, force: true });
    else console.log(`Kept ${work}`);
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
