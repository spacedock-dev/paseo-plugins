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

/** The end of the bracketed text that opens at `open` (a `[`), or -1. Brackets inside must balance. */
function closeBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) i += 1;
    else if (text[i] === "[") depth += 1;
    else if (text[i] === "]" && --depth === 0) return i;
  }
  return -1;
}

const gap = (text: string, at: number) => {
  let i = at;
  while (text[i] === " " || text[i] === "\t") i += 1;
  if (text[i] === "\n") i += 1;
  while (text[i] === " " || text[i] === "\t") i += 1;
  return i;
};

/** An inline link's `(destination "title")` that opens at `open`, or null. */
function linkTail(text: string, open: number): { src: string; title: string | null; end: number } | null {
  if (text[open] !== "(") return null;
  let i = gap(text, open + 1);
  let src = "";
  if (text[i] === "<") {
    const close = text.indexOf(">", i);
    if (close < 0 || /[\n<]/.test(text.slice(i + 1, close))) return null;
    src = text.slice(i + 1, close);
    i = close + 1;
  } else {
    const start = i;
    let depth = 0;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) i += 1;
      else if (ch === "(") depth += 1;
      else if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
      } else if (/\s/.test(ch)) break;
    }
    if (depth !== 0) return null;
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
 * One text block as its text runs and images, in the order written. An image is `![alt](path)` or
 * `![alt](path "title")`; one inside a code span is text. An image that is the whole text of a link
 * (`[![alt](path)](address)`) is the image alone. A run of only whitespace is left out, so a paragraph
 * of only images has no text part. A block with no image is one text part, its source untouched.
 */
export function splitImages(source: string): DocPart[] {
  const parts: DocPart[] = [];
  let from = 0;
  const text = (to: number) => {
    const run = textRun(source.slice(from, to));
    if (run) parts.push({ kind: "text", source: run });
  };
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
      const ticks = source.slice(i, open);
      let close = -1;
      for (let at = open; at < source.length; ) {
        if (source[at] !== "`") {
          at += 1;
          continue;
        }
        let end = at;
        while (source[end] === "`") end += 1;
        if (end - at === ticks.length) {
          close = end;
          break;
        }
        at = end;
      }
      i = close < 0 ? open : close;
      continue;
    }
    if (ch !== "!" || source[i + 1] !== "[") {
      i += 1;
      continue;
    }
    const altEnd = closeBracket(source, i + 1);
    const tail = altEnd < 0 ? null : linkTail(source, altEnd + 1);
    if (!tail) {
      i += 2;
      continue;
    }
    let start = i;
    let end = tail.end;
    // The whole text of a link: the link's own brackets and address go with the image.
    if (source[i - 1] === "[" && source[i - 2] !== "\\" && source[end] === "]") {
      const wrapper = linkTail(source, end + 1);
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
export function imageRows(parts: DocPart[]): ImageRow[] {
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
