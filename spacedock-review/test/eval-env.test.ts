// The scenario eval's environment: an allowlist with a temporary HOME and XDG state, never a copy.
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evalEnv } from "../eval/run.mjs";

describe("evalEnv", () => {
  const paths = { home: "/tmp/e/home", xdg: "/tmp/e/xdg", stubDir: "/tmp/e/stub" };
  const source = {
    PATH: `${join(homedir(), ".paseo", "bin")}:/usr/local/bin:/usr/bin`,
    HOME: homedir(),
    XDG_STATE_HOME: join(homedir(), ".local", "state"),
    PASEO_HOME: join(homedir(), ".paseo"),
    FOLLOW_UP_CLI: "/somewhere/cli.js",
    SOME_TOKEN: "fake-token-value",
    LANG: "C.UTF-8",
    ANTHROPIC_API_KEY: "fake-key",
  };

  it("passes only allowlisted variables", () => {
    const env = evalEnv(source, paths);
    expect(Object.keys(env).sort()).toEqual(
      ["ANTHROPIC_API_KEY", "CODEX_HOME", "ENABLE_CLAUDEAI_MCP_SERVERS", "HOME", "LANG", "PASEO_REVIEW_RR", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"].sort(),
    );
    expect(env.SOME_TOKEN).toBeUndefined();
    expect(env.PASEO_HOME).toBeUndefined();
    expect(env.FOLLOW_UP_CLI).toBeUndefined();
  });

  it("points HOME and every state folder into the temporary folder", () => {
    const env = evalEnv(source, paths);
    expect(env.HOME).toBe("/tmp/e/home");
    expect(env.CODEX_HOME).toBe("/tmp/e/home/.codex");
    for (const key of ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) expect(env[key]).toMatch(/^\/tmp\/e\/xdg\//);
    expect(Object.values(env).join("\n")).not.toContain(join(homedir(), ".paseo"));
    expect(Object.values(env).join("\n")).not.toContain(join(homedir(), ".local", "state"));
  });

  it("keeps the account's claude.ai connectors out of Claude Code agents", () => {
    expect(evalEnv(source, paths).ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
  });

  it("puts the stub rr first on PATH", () => {
    const env = evalEnv(source, paths);
    expect(env.PATH).toBe("/tmp/e/stub:/usr/local/bin:/usr/bin");
    expect(env.PASEO_REVIEW_RR).toBe("/tmp/e/stub/rr");
  });
});
