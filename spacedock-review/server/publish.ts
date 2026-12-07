// Publishes a Markdown file with rr (subspace-relay-client). rr owns the device credential; this
// module only reads the share link from rr's output.
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { ReviewError } from "./relay";

const run = promisify(execFile);

/** The rr binary: PASEO_REVIEW_RR when set and present, else the usual install paths, else `rr` on PATH. */
export async function findRr(): Promise<string> {
  for (const candidate of [
    process.env.PASEO_REVIEW_RR,
    join(homedir(), ".local", "bin", "rr"),
    join(homedir(), ".local", "bin", "subspace-relay-client"),
  ]) {
    if (!candidate) continue;
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  return "rr";
}

export async function publishMarkdown(
  path: string,
  question?: string,
): Promise<{ shareUrl: string; briefingId: string | null }> {
  if (!isAbsolute(path)) throw new ReviewError("Give the file as an absolute path.");
  if (!/\.(md|markdown)$/i.test(path)) throw new ReviewError("Only Markdown files can be published.");
  await access(path).catch(() => {
    throw new ReviewError(`No such file: ${path}`);
  });
  const args = ["publish", path];
  if (question?.trim()) args.push("--question", question.trim());
  let stdout: string;
  try {
    ({ stdout } = await run(await findRr(), args, { timeout: 120_000 }));
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    // rr prints no secrets, but keep only the first lines of a failure.
    throw new ReviewError(`rr publish failed: ${stderr.split("\n").slice(0, 3).join(" ").trim()}`);
  }
  const shareUrl = /^share-url:\s*(\S+)/m.exec(stdout)?.[1];
  if (!shareUrl) throw new ReviewError("rr publish printed no share link.");
  const briefingId = /^briefing:\s*(\S+)/m.exec(stdout)?.[1] ?? null;
  return { shareUrl, briefingId };
}
