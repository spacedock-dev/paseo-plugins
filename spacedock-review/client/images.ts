import type { ReviewImage } from "../shared/review";
import { plainText } from "./blocks";

// Finds the images written in one text block and says how each is shown, as Review Web's format list
// has it (rows `image` and `image-align`). Paseo's Markdown takes only a string and cannot hold an
// image, so a block with images is drawn as its text runs and its images, in the order written.

export type ImageAlign = "left" | "center" | "right";

export type DocPart =
  | { kind: "text"; source: string }
  | {
      kind: "image";
      /** The alt text as the reader sees it, Markdown marks gone. */
      alt: string;
      /** The destination as written, angle brackets and backslash escapes resolved. */
      src: string;
      /** Set by a title of "center", "right" or "left": the image sits on its own line, so aligned. */
      align: ImageAlign | null;
    };

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/**
 * Where the brackets, parentheses and backtick runs of one block close, found in one pass, so finding an
 * image never scans the rest of the block again: a block of many unclosed `![` or `](` splits in time
 * that grows with its length, not its square.
 */
interface Scan {
  text: string;
  /** For a `[` or `(`, where its matching `]` or `)` is; -1 when it has none. Escaped ones are left out. */
  close: Int32Array;
  /** How many `(` are open just before each position. */
  depth: Int32Array;
  /** The first whitespace at or after each position; the length when there is none. */
  space: Int32Array;
  /** For each length, the starts of the backtick runs that long, in order. */
  ticks: Map<number, number[]>;
}

function scan(text: string): Scan {
  const n = text.length;
  const close = new Int32Array(n).fill(-1);
  const depth = new Int32Array(n + 1);
  const space = new Int32Array(n + 1);
  const ticks = new Map<number, number[]>();
  const brackets: number[] = [];
  const parens: number[] = [];
  for (let i = 0; i < n; i += 1) {
    depth[i] = parens.length;
    const ch = text[i];
    if (ch === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      i += 1;
      depth[i] = parens.length;
    } else if (ch === "[") brackets.push(i);
    else if (ch === "(") parens.push(i);
    else if (ch === "]" || ch === ")") {
      const open = (ch === "]" ? brackets : parens).pop();
      if (open !== undefined) close[open] = i;
    }
  }
  depth[n] = parens.length;
  space[n] = n;
  for (let i = n - 1; i >= 0; i -= 1) space[i] = /\s/.test(text[i]) ? i : space[i + 1];
  // Backtick runs close a code span whatever backslashes stand before them.
  for (let i = 0; i < n; ) {
    if (text[i] !== "`") {
      i += 1;
      continue;
    }
    let end = i;
    while (text[end] === "`") end += 1;
    const starts = ticks.get(end - i) ?? [];
    starts.push(i);
    ticks.set(end - i, starts);
    i = end;
  }
  return { text, close, depth, space, ticks };
}

const gap = (text: string, at: number) => {
  let i = at;
  while (text[i] === " " || text[i] === "\t") i += 1;
  if (text[i] === "\n") i += 1;
  while (text[i] === " " || text[i] === "\t") i += 1;
  return i;
};

/** An inline link's `(destination "title")` that opens at `open`, or null. */
function linkTail({ text, close, depth, space }: Scan, open: number): { src: string; title: string | null; end: number } | null {
  if (text[open] !== "(") return null;
  let i = gap(text, open + 1);
  let src: string;
  if (text[i] === "<") {
    // Closed by the first `>`, with no line break or `<` before it.
    let end = i + 1;
    while (end < text.length && !"<>\n".includes(text[end])) end += 1;
    if (text[end] !== ">") return null;
    src = text.slice(i + 1, end);
    i = end + 1;
  } else {
    // Ends at the first whitespace, or at the `)` that closes the link if that comes first; the
    // parentheses inside it must balance.
    const start = i;
    const shut = close[open];
    i = shut >= 0 && shut < space[start] ? shut : space[start];
    if (i !== shut && depth[i] !== depth[start]) return null;
    src = text.slice(start, i);
  }
  let title: string | null = null;
  const afterSrc = gap(text, i);
  const quote = text[afterSrc];
  if (afterSrc > i && (quote === '"' || quote === "'" || quote === "(")) {
    const closer = quote === "(" ? ")" : quote;
    let j = afterSrc + 1;
    for (; j < text.length && text[j] !== closer; j += 1) {
      if (text[j] === "\\" && ESCAPABLE.test(text[j + 1] ?? "")) j += 1;
      // A title in parentheses holds no unescaped `(`.
      else if (quote === "(" && text[j] === "(") return null;
    }
    if (j >= text.length) return null;
    title = unescape(text.slice(afterSrc + 1, j));
    i = gap(text, j + 1);
  } else i = afterSrc;
  if (text[i] !== ")") return null;
  return { src: unescape(src), title, end: i + 1 };
}

/** The alignment a title names: "center", "right" or "left", letter case and spaces around it ignored. */
export function alignOf(title: string | null): ImageAlign | null {
  const word = (title ?? "").trim().toLowerCase();
  return word === "center" || word === "right" || word === "left" ? word : null;
}

/** A text run as it is handed to Markdown: trimmed, without a last line left holding only a list or quote mark. */
function textRun(source: string): string {
  return source.replace(/\n[ \t]*(?:[-*+]|\d+[.)]|>)[ \t]*$/, "").trim();
}

/**
 * A text run that goes on along an image's line, with a block mark at its start escaped. Drawn as a
 * Markdown block of its own, "- growth" would read as a list, "# of users" as a heading, "2. then" as
 * a list from 2 and "> than" as a quote; in the line they are only text.
 */
function lineText(run: string): string {
  if (/^(?:>|(?:[-+*]|#{1,6})(?=[ \t\n]|$))/.test(run)) return `\\${run}`;
  return run.replace(/^(\d{1,9})([.)])(?=[ \t\n]|$)/, "$1\\$2");
}

/** The parts of the blocks split lately, by source: a panel renders again on every keystroke. */
const SPLIT = new Map<string, readonly DocPart[]>();
const SPLIT_KEPT = 200;

/**
 * One text block as its text runs and images, in the order written. An image is `![alt](path)` or
 * `![alt](path "title")`; one inside a code span is text. An image that is the whole text of a link
 * (`[![alt](path)](address)`) is the image alone. A run of only whitespace is left out, so a paragraph
 * of only images has no text part. A block with no image is one text part, its source untouched.
 * The parts are shared between calls with the same source: read them, never change them.
 */
export function splitImages(source: string): readonly DocPart[] {
  const kept = SPLIT.get(source);
  if (kept) return kept;
  const parts = split(source);
  if (SPLIT.size >= SPLIT_KEPT) SPLIT.delete(SPLIT.keys().next().value!);
  SPLIT.set(source, parts);
  return parts;
}

function split(source: string): DocPart[] {
  const scanned = scan(source);
  const parts: DocPart[] = [];
  let from = 0;
  const text = (to: number) => {
    const raw = source.slice(from, to);
    const run = textRun(raw);
    if (!run) return;
    // After an image, a run that starts on the image's own line goes on along that line.
    parts.push({ kind: "text", source: parts.length > 0 && !/^[ \t]*\n/.test(raw) ? lineText(run) : run });
  };
  /** For each backtick run length, the first of its runs not yet passed. */
  const passed = new Map<number, number>();
  for (let i = 0; i < source.length; ) {
    const ch = source[i];
    if (ch === "\\" && ESCAPABLE.test(source[i + 1] ?? "")) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      // A code span: closed by the next run of as many backticks; with none, the ticks are text.
      let open = i;
      while (source[open] === "`") open += 1;
      const length = open - i;
      const starts = scanned.ticks.get(length) ?? [];
      let next = passed.get(length) ?? 0;
      while (next < starts.length && starts[next] < open) next += 1;
      passed.set(length, next);
      i = next < starts.length ? starts[next] + length : open;
      continue;
    }
    if (ch !== "!" || source[i + 1] !== "[") {
      i += 1;
      continue;
    }
    const altEnd = scanned.close[i + 1];
    const tail = altEnd < 0 ? null : linkTail(scanned, altEnd + 1);
    if (!tail) {
      i += 2;
      continue;
    }
    let start = i;
    let end = tail.end;
    // The whole text of a link: the link's own brackets and address go with the image.
    if (source[i - 1] === "[" && source[i - 2] !== "\\" && source[end] === "]") {
      const wrapper = linkTail(scanned, end + 1);
      if (wrapper) {
        start = i - 1;
        end = wrapper.end;
      }
    }
    text(start);
    parts.push({ kind: "image", alt: plainText(source.slice(i + 2, altEnd)), src: tail.src, align: alignOf(tail.title) });
    from = end;
    i = end;
  }
  if (parts.length === 0) return [{ kind: "text", source }];
  text(source.length);
  return parts;
}

/** Whether a block's source holds an image `splitImages` would draw apart from its text. */
export function hasImage(source: string): boolean {
  return source.includes("![") && splitImages(source).some((part) => part.kind === "image");
}

export type ImageSource =
  /** Uploaded with the review at the written path: drawn from its bytes. */
  | { kind: "uploaded"; image: ReviewImage }
  /** An https image on another site: a box with its host, loaded only when pressed. */
  | { kind: "external"; url: string; host: string }
  /** Anything else: a box reading "image · alt". */
  | { kind: "other" };

/** How an image written as `src` is shown, given the images uploaded with the review. */
export function resolveImage(src: string, images: readonly ReviewImage[]): ImageSource {
  const image = images.find((candidate) => candidate.uri === src);
  if (image) return { kind: "uploaded", image };
  if (/^https:\/\//i.test(src)) {
    try {
      const url = new URL(src);
      if (url.protocol === "https:" && url.host) return { kind: "external", url: url.href, host: url.host };
    } catch {
      // Not an address after all.
    }
  }
  return { kind: "other" };
}

/** The label of the box that stands for an image that is not drawn. */
export function imageLabel(alt: string): string {
  return alt ? `image · ${alt}` : "image";
}

/** An uploaded image's bytes as an address React Native's Image takes. */
export function dataUri(image: ReviewImage): string {
  return `data:${image.mediaType};base64,${image.bytes}`;
}

export type ImageRow =
  | { kind: "text"; source: string }
  /** Images in the line of text, side by side while they fit. */
  | { kind: "inline"; images: Extract<DocPart, { kind: "image" }>[] }
  /** One image on its own line. */
  | { kind: "aligned"; image: Extract<DocPart, { kind: "image" }>; align: ImageAlign };

/** The parts as the rows drawn one under the other: neighbouring images in the line of text share a row. */
export function imageRows(parts: readonly DocPart[]): ImageRow[] {
  const rows: ImageRow[] = [];
  for (const part of parts) {
    if (part.kind === "text") rows.push(part);
    else if (part.align) rows.push({ kind: "aligned", image: part, align: part.align });
    else {
      const last = rows[rows.length - 1];
      if (last?.kind === "inline") last.images.push(part);
      else rows.push({ kind: "inline", images: [part] });
    }
  }
  return rows;
}
