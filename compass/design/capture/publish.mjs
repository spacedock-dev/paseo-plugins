import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

// Refuse an output folder or image that is a link, a file or a folder in the wrong place.
// Run before any capture, so a refused run writes nothing at all.
export function checkOutput(out, files) {
  const folder = lstatSync(out, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) throw new Error(`Unsafe output directory: ${out}`);
  for (const file of files) {
    const target = lstatSync(join(out, file), { throwIfNoEntry: false });
    if (target && !target.isFile()) throw new Error(`Unsafe output file: ${file}`);
  }
}

// Replace the images only once every one of them exists in the work folder.
export function publish(files, work, out) {
  checkOutput(out, files);
  mkdirSync(out, { recursive: true });
  checkOutput(out, files);
  // Stage on the destination filesystem. Rename never follows a file link.
  const stage = mkdtempSync(join(out, ".stage-"));
  try {
    for (const file of files) copyFileSync(join(work, file), join(stage, file));
    checkOutput(out, files);
    for (const file of files) renameSync(join(stage, file), join(out, file));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
