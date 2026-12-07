import { MAX_QUOTE_LENGTH } from "../shared/review";
import { HTML_ENTITIES } from "./html-entities";

// Splits a Markdown document into top-level blocks that can each take a comment, and builds the
// quote a comment on a block carries.

export interface DocBlock {
  key: string;
  source: string;
  kind: "heading" | "mermaid" | "code" | "table" | "text";
  /** The nearest heading above or at this block, as plain text. */
  heading: string | null;
}

export function splitBlocks(markdown: string): DocBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocBlock[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let heading: string | null = null;

  const flush = () => {
    const source = current.join("\n").trim();
    current = [];
    if (!source) return;
    const first = source.split("\n", 1)[0];
    let kind: DocBlock["kind"] = "text";
    if (/^#{1,6}\s/.test(first)) {
      kind = "heading";
      heading = plainText(first);
    } else if (/^(```|~~~)\s*mermaid\b/i.test(first)) kind = "mermaid";
    else if (/^(```|~~~)/.test(first)) kind = "code";
    else if (isTable(source)) kind = "table";
    blocks.push({ key: `b${blocks.length}`, source, kind, heading });
  };

  for (const line of lines) {
    const marker = /^(\s*)(```+|~~~+)/.exec(line);
    if (fence) {
      current.push(line);
      if (marker && marker[2].startsWith(fence)) {
        fence = null;
        flush();
      }
      continue;
    }
    if (marker) {
      flush();
      fence = marker[2];
      current.push(line);
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      flush();
      current.push(line);
      flush();
      continue;
    }
    if (line.trim() === "") {
      // Keep list items and tables together across a single blank line only when the next line
      // continues them; a plain blank line ends the block.
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

/** Markdown inline syntax removed, so the text matches what a reader sees. */
export function plainText(source: string): string {
  return source
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/gm, "")
    .replace(/\|/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * The default quote for a comment on a block: its first sentence of visible text, at most 160
 * characters. A diagram or code block quotes its whole body, as Review Web does.
 */
export function defaultQuote(block: DocBlock): string {
  if (block.kind === "mermaid" || block.kind === "code") return fenceBody(block);
  const text = plainText(block.source).split("\n")[0] ?? "";
  const sentence = /^(.{20,160}?[.!?。])(\s|$)/.exec(text)?.[1] ?? text.slice(0, 160);
  return sentence.trim();
}

// --- Review Web's anchoring text -----------------------------------------------------------------
//
// Review Web places a comment by finding its quote (a TextQuoteSelector's `exact`) in the text of the
// rendered page: every block element starts a new line, a table row is its cells joined by one space,
// a diagram is its Mermaid source, and any whitespace run equals any other. A comment is placed only
// when its quote occurs exactly once. The functions below model that text from the Markdown so the
// panel can pick a quote Web will place, and warn when it will not.

const SEPARATOR_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

function isTable(source: string): boolean {
  const [head, separator] = source.split("\n");
  return separator !== undefined && head.includes("|") && separator.includes("-") && SEPARATOR_ROW.test(separator);
}

/**
 * A fence's body: its lines between the opening and closing fence lines, as written, whitespace
 * included. Review Web renders a fence's content without its last newline, so this is the text a
 * code block shows on Web and the Mermaid source Web quotes for a diagram.
 */
export function fenceBody(block: DocBlock): string {
  const lines = block.source.split("\n").slice(1);
  if (lines.length > 0 && /^\s*(```+|~~~+)\s*$/.test(lines[lines.length - 1])) lines.pop();
  return lines.join("\n");
}

/** Whether a numeric character reference stands for itself; markdown-it puts U+FFFD for the rest. */
function validCodePoint(c: number): boolean {
  if (c >= 0xd800 && c <= 0xdfff) return false;
  if (c >= 0xfdd0 && c <= 0xfdef) return false;
  if ((c & 0xffff) === 0xffff || (c & 0xffff) === 0xfffe) return false;
  if (c <= 0x08 || c === 0x0b || (c >= 0x0e && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) return false;
  return c <= 0x10ffff;
}

/** Inline Markdown as the reader sees it: emphasis, links and code marks gone, escapes resolved. */
export function inlineText(source: string): string {
  const spans: string[] = [];
  return (
    source
      // Code spans keep their content as written; park them so later rules leave them alone.
      .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _ticks: string, body: string) => {
        const text = /^ [\s\S]* $/.test(body) && body.trim() ? body.slice(1, -1) : body;
        spans.push(text);
        return `\ue000${spans.length - 1}\ue001`;
      })
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<((?:https?|mailto|ftp):[^>\s]*|[^@>\s]+@[^>\s]+)>/g, "$1")
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/(^|[^\w])__(.+?)__(?!\w)/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/\*(.+?)\*/g, "$1")
      .replace(/(^|[^\w])_(.+?)_(?!\w)/g, "$1$2")
      .replace(/\\([!-/:-@[-`{-~])/g, "$1")
      // Character references as markdown-it reads them: every HTML named reference, and numeric ones.
      .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (m, name: string) => {
        if (name[0] === "#") {
          const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
          return String.fromCodePoint(validCodePoint(code) ? code : 0xfffd);
        }
        return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : m;
      })
      .replace(/\ue000(\d+)\ue001/g, (_m, i: string) => spans[Number(i)])
  );
}

/** One table row's cells, split on unescaped pipes, each as the reader sees it. */
function rowCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => inlineText(cell.trim().replace(/\\\|/g, "|")).trim());
}

/** A table's rows as Review Web's text has them, the header first: cells joined by one space. */
export function tableRows(block: DocBlock): string[] {
  if (block.kind !== "table") return [];
  return block.source
    .split("\n")
    .filter((line, i) => i !== 1 && line.trim() !== "")
    .map((line) => rowCells(line).join(" "));
}

/** A block's part of Review Web's text. */
export function blockText(block: DocBlock): string {
  if (block.kind === "table") return tableRows(block).join("\n");
  if (block.kind === "mermaid" || block.kind === "code") return fenceBody(block);
  return plainText(block.source);
}

const isFence = (block: DocBlock) => block.kind === "mermaid" || block.kind === "code";

/**
 * The whole document's text as Review Web anchors comments in it: each block starts a new line, and
 * a block that already ends in a newline (a fence body's blank last line) gets no second one.
 */
export function anchorText(blocks: DocBlock[]): string {
  let text = "";
  for (const block of blocks) {
    if (text !== "" && !text.endsWith("\n")) text += "\n";
    text += blockText(block);
  }
  return text;
}

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n";

/**
 * How many places `exact` occurs in `text`, a whitespace run equal to any other, counted the way
 * Review Web's quote matcher counts them (every start position, overlaps included).
 */
export function quoteMatchCount(text: string, exact: string): number {
  const t = Array.from(text);
  const p = Array.from(exact);
  if (p.length === 0) return 0;
  let count = 0;
  for (let at = 0; at < t.length; at += 1) {
    if (!isSpace(p[0]) && t[at] !== p[0]) continue;
    let i = 0;
    let j = at;
    let ok = true;
    while (i < p.length) {
      if (j >= t.length) {
        ok = false;
        break;
      }
      if (isSpace(p[i])) {
        if (!isSpace(t[j])) {
          ok = false;
          break;
        }
        while (i < p.length && isSpace(p[i])) i += 1;
        while (j < t.length && isSpace(t[j])) j += 1;
      } else {
        if (p[i] !== t[j]) {
          ok = false;
          break;
        }
        i += 1;
        j += 1;
      }
    }
    if (ok) count += 1;
  }
  return count;
}

export interface Quote {
  exact: string;
  /** True when Review Web will place it: it occurs exactly once in the page's text. */
  placed: boolean;
}

/**
 * The quote for a comment on one table row (0 is the header). When the row's text is not unique,
 * the rows above are added one at a time, up to the header, until it is. If even that is not unique,
 * the row alone is quoted and the comment will not be placed.
 */
export function rowQuote(blocks: DocBlock[], block: DocBlock, row: number): Quote {
  const rows = tableRows(block);
  const text = anchorText(blocks);
  for (let top = row; top >= 0; top -= 1) {
    const exact = rows.slice(top, row + 1).join("\n");
    if (exact.length > MAX_QUOTE_LENGTH) break;
    if (quoteMatchCount(text, exact) === 1) return { exact, placed: true };
  }
  return { exact: rows[row] ?? "", placed: false };
}

/** Whether Review Web will place a quote: it occurs exactly once in the document's text. */
export function isPlaced(blocks: DocBlock[], exact: string): boolean {
  return quoteMatchCount(anchorText(blocks), exact) === 1;
}

/**
 * The exact quote sent for a comment on `block`. A diagram or code quote goes as written, its
 * whitespace included; any other quote loses the whitespace around it.
 */
export function sentQuote(block: DocBlock, quote: string): string {
  return isFence(block) ? quote : quote.trim();
}

/**
 * What stands between a quote on `block` and a placed comment. "too-long" refuses the send;
 * "not-placed" warns and still lets it go. Only rows, diagrams and code are checked, where a quote
 * is likely to repeat; a paragraph's quote is left as it always was.
 */
export function quoteProblem(blocks: DocBlock[], block: DocBlock, quote: string): "too-long" | "not-placed" | null {
  // Measured on exactly what is sent.
  const exact = sentQuote(block, quote);
  if (exact.length > MAX_QUOTE_LENGTH) return "too-long";
  if (!exact.trim() || (block.kind !== "table" && !isFence(block))) return null;
  return isPlaced(blocks, exact) ? null : "not-placed";
}

const sameText = (a: string, b: string) => a.replace(/[ \t\n]+/g, " ").trim() === b.replace(/[ \t\n]+/g, " ").trim();

/**
 * The comments listed under a block. A diagram or code block takes the comments that quote its whole
 * body; a table takes those that quote its rows; other blocks take those whose quote is in their text.
 */
export function commentsOn<C extends { quote: string | null }>(block: DocBlock, comments: C[]): C[] {
  const text = plainText(block.source);
  return comments.filter((c) => {
    const quote = c.quote?.trim();
    if (!quote) return false;
    if (isFence(block)) return sameText(quote, fenceBody(block));
    if (block.kind === "table" && quoteMatchCount(blockText(block), quote) > 0) return true;
    return text.includes(quote) || (block.kind === "heading" && quote === block.heading);
  });
}
