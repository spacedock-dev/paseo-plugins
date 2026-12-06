import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempState } from "./helpers";

type Callback = (error: Error | null, result?: { stdout: string; stderr: string }) => void;
const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));

const { publishMarkdown } = await import("../server/publish");
const { ReviewError } = await import("../server/relay");

let state: Awaited<ReturnType<typeof tempState>>;
let doc: string;
let rr: string;

beforeEach(async () => {
  state = await tempState();
  doc = join(state.dir, "plan.md");
  rr = join(state.dir, "rr");
  await writeFile(doc, "# Plan");
  await writeFile(rr, "");
  vi.stubEnv("PASEO_REVIEW_RR", rr);
  execFile.mockReset();
});
afterEach(async () => {
  await state.cleanup();
});

const prints = (stdout: string) =>
  execFile.mockImplementation((_file: string, _args: string[], _opts: unknown, cb: Callback) =>
    cb(null, { stdout, stderr: "" }),
  );

describe("publishMarkdown", () => {
  it("runs rr publish and reads the share link and Briefing id", async () => {
    prints("publishing…\nshare-url: https://review.example/r/abc\nbriefing: briefing:xyz\n");
    expect(await publishMarkdown(doc, "  Ship it?  ")).toEqual({
      shareUrl: "https://review.example/r/abc",
      briefingId: "briefing:xyz",
    });
    const [file, args, opts] = execFile.mock.calls[0];
    expect(file).toBe(rr);
    expect(args).toEqual(["publish", doc, "--question", "Ship it?"]);
    expect(opts).toMatchObject({ timeout: 120_000 });
  });

  it("omits a blank question and tolerates a missing Briefing line", async () => {
    prints("share-url:   https://review.example/r/abc\n");
    expect(await publishMarkdown(doc, "   ")).toEqual({ shareUrl: "https://review.example/r/abc", briefingId: null });
    expect(execFile.mock.calls[0][1]).toEqual(["publish", doc]);
  });

  it("reads the lines only at the start of a line", async () => {
    prints("note: share-url: https://wrong.example/r/x\n");
    await expect(publishMarkdown(doc)).rejects.toThrow("rr publish printed no share link.");
  });

  it.each([
    ["plan.md", "Give the file as an absolute path."],
    ["./plan.md", "Give the file as an absolute path."],
    ["/tmp/plan.txt", "Only Markdown files can be published."],
    ["/tmp/plan.md.bak", "Only Markdown files can be published."],
  ])("refuses %j before running rr", async (path, message) => {
    prints("share-url: https://review.example/r/abc\n");
    await expect(publishMarkdown(path)).rejects.toThrow(message);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("accepts .markdown in any case", async () => {
    const other = join(state.dir, "Notes.MARKDOWN");
    await writeFile(other, "x");
    prints("share-url: https://review.example/r/abc\n");
    await expect(publishMarkdown(other)).resolves.toMatchObject({ shareUrl: "https://review.example/r/abc" });
  });

  it("refuses a file that does not exist", async () => {
    await expect(publishMarkdown(join(state.dir, "missing.md"))).rejects.toThrow(/^No such file: /);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("reports the first lines of rr's stderr on failure", async () => {
    execFile.mockImplementation((_f: string, _a: string[], _o: unknown, cb: Callback) =>
      cb(Object.assign(new Error("exit 1"), { stderr: "error: not paired\nrun rr pair\nline3\nline4" })),
    );
    const error = await publishMarkdown(doc).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewError);
    expect((error as Error).message).toBe("rr publish failed: error: not paired run rr pair line3");
  });
});
