import { isBlankQuote, MAX_QUOTE_LENGTH } from "../shared/review";
import { HTML_ENTITIES } from "./html-entities";

// Splits a Markdown document into top-level blocks that can each take a comment, and builds the
// quote a comment on a block carries.

export interface DocBlock {
  key: string;
  source: string;
  kind: "heading" | "mermaid" | "code" | "table" | "text";
  /** The nearest heading above or at this block, as plain text. */
  heading: string | null;
  /** For a fence: whether a closing fence line ends it (false when it runs to the end). */
  closed?: boolean;
  /**
   * On the document's last block: the source ends in a line break, so Web's text keeps the one after
   * it, unless the block is a fence, which Web renders with no line break after it.
   */
  lastLineEnded?: boolean;
}

export function splitBlocks(markdown: string): DocBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  // A final newline ends the last line; it does not start another.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const blocks: DocBlock[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let heading: string | null = null;

  const flush = (closed?: boolean) => {
    // A fence keeps its body's whitespace to the end, as Review Web renders it.
    const joined = current.join("\n");
    const source = closed === undefined ? joined.trim() : joined.replace(/^\s+/, "");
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
    const block: DocBlock = { key: `b${blocks.length}`, source, kind, heading, ...(closed === undefined ? {} : { closed }) };
    // The source is trimmed, so whether its first line was indented as code is kept aside.
    const lead = /^[ \t]*/.exec(joined.replace(/^\s*\n/, ""))?.[0] ?? "";
    if (kind === "text" && columns(lead) >= 4) indentedStart.add(block);
    blocks.push(block);
  };

  for (const line of lines) {
    const marker = /^(\s*)(```+|~~~+)/.exec(line);
    if (fence) {
      current.push(line);
      // Only a line of the same fence character, at least as long and with nothing after it, closes.
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        fence = null;
        flush(true);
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
  flush(fence ? false : undefined);
  if (blocks.length > 0 && markdown.endsWith("\n")) blocks[blocks.length - 1].lastLineEnded = true;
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
// a diagram is its Mermaid source, and a run of spaces, tabs and line breaks equals any other such run
// (other whitespace, such as a no-break space, is an ordinary character). A comment is placed only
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
  if (block.closed) lines.pop();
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

const ESCAPABLE = /[!-/:-@[-`{-~]/;

/** A link's destination and title after its text, from the `]`: Web reads ticks there as no code. */
const LINK_TAIL =
  /^\]\([ \t]*\n?[ \t]*(?:<[^<>\n]*>|[^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)(?:[ \t]*\n?[ \t]*(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\n?[ \t]*\)/;

/**
 * Code spans as CommonMark finds them in one inline container (a paragraph, heading, list item or
 * table cell), which may hold line breaks: a run of backticks opens a span only when it is not
 * escaped, and the span is closed by the next run of exactly as many backticks; with none, the run is
 * literal text. Inside a span a backslash is literal. A link's destination and title, after a `]`
 * that closes an open `[`, are passed over, so a tick there opens no span. Each span's content goes to
 * `span`.
 */
function replaceCodeSpans(text: string, span: (content: string) => string): string {
  let out = "";
  let i = 0;
  let brackets = 0;
  while (i < text.length) {
    if (text[i] === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] === "[") brackets += 1;
    if (text[i] === "]" && brackets > 0) {
      brackets -= 1;
      const tail = LINK_TAIL.exec(text.slice(i));
      if (tail) {
        out += tail[0];
        i += tail[0].length;
        continue;
      }
    }
    if (text[i] !== "`") {
      out += text[i];
      i += 1;
      continue;
    }
    let open = i;
    while (text[open] === "`") open += 1;
    const ticks = open - i;
    let close = -1;
    for (let at = open; at < text.length; ) {
      if (text[at] !== "`") {
        at += 1;
        continue;
      }
      let end = at;
      while (text[end] === "`") end += 1;
      if (end - at === ticks) {
        close = at;
        break;
      }
      at = end;
    }
    if (close < 0) {
      out += text.slice(i, open);
      i = open;
      continue;
    }
    out += span(text.slice(open, close));
    i = close + ticks;
  }
  return out;
}

/**
 * A code span's text: each line ending is a space, and one space goes from each edge when both edges
 * have one and the content is not all spaces.
 */
function codeText(content: string): string {
  const text = content.replace(/\r\n?|\n/g, " ");
  return text.length >= 2 && text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text) ? text.slice(1, -1) : text;
}

const WEB_SPACE = /^[ \t\n\r\f]*$/;

/**
 * One inline container's text, line by line, as the reader sees it: emphasis, links and code marks
 * gone, escapes and character references resolved. Code spans are found over the whole container, so
 * a span can cross a line break; every other rule reads one line at a time. Text that later rules
 * must not touch (code spans, escaped characters, decoded references and any private-use placeholder
 * characters already in the source) is parked as a numbered placeholder and put back in one final
 * pass per line, which never rescans what it puts back. Escapes are parked before references are
 * decoded, so an escaped reference (`\&copy;`) is not decoded. A code span with only whitespace in it
 * is a text node of its own on Web, which drops it after whitespace or at a line's start; it is
 * dropped there here too.
 */
function inlineLines(source: string, trim = false): string[] {
  const parked: string[] = [];
  const blank = new Set<number>();
  const code = new Set<number>();
  const park = (text: string) => {
    parked.push(text);
    return `\ue000${parked.length - 1}\ue001`;
  };
  const afterSpace = (out: string) => out === "" || /[ \t\n\r\f]$/.test(out);
  const restore = (text: string) => {
    let out = "";
    let last = 0;
    let afterCode = false;
    for (const m of text.matchAll(/\ue000(\d+)\ue001/g)) {
      const i = Number(m[1]);
      const between = text.slice(last, m.index);
      // Whitespace alone between two code spans is a text node of its own, dropped after whitespace.
      if (!(afterCode && code.has(i) && WEB_SPACE.test(between) && afterSpace(out))) out += between;
      last = m.index + m[0].length;
      if (!(blank.has(i) && afterSpace(out))) out += parked[i];
      afterCode = code.has(i);
    }
    return out + text.slice(last);
  };
  const spanned = replaceCodeSpans(source.replace(/[\ue000\ue001]/g, park), (content) => {
    const text = codeText(restore(content));
    const placeholder = park(text);
    code.add(parked.length - 1);
    if (WEB_SPACE.test(text)) blank.add(parked.length - 1);
    return placeholder;
  });
  // With `trim`, a line loses the whitespace at its edges, except the spaces a code span keeps there.
  const trimmed = (line: string) => {
    if (!trim) return restore(line);
    const inner = line.replace(/^[ \t]+|[ \t]+$/g, "");
    const first = /^\ue000(\d+)\ue001/.exec(inner);
    const last = /\ue000(\d+)\ue001$/.exec(inner);
    let text = restore(inner);
    if (!(first && code.has(Number(first[1])))) text = text.trimStart();
    if (!(last && code.has(Number(last[1])))) text = text.trimEnd();
    return text;
  };
  return spanned.split("\n").map((line) =>
    trimmed(
      line
        // A backslash escape is the character itself, before any other rule can read it as a mark.
        .replace(/\\([!-/:-@[-`{-~])/g, (_m, c: string) => park(c))
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/<((?:https?|mailto|ftp):[^>\s]*|[^@>\s]+@[^>\s]+)>/g, "$1")
        .replace(/<\/?[A-Za-z][^>]*>/g, "")
        .replace(/\*\*(.+?)\*\*/g, "$1")
        .replace(/(^|[^\w])__(.+?)__(?!\w)/g, "$1$2")
        .replace(/~~(.+?)~~/g, "$1")
        .replace(/\*(.+?)\*/g, "$1")
        .replace(/(^|[^\w])_(.+?)_(?!\w)/g, "$1$2")
        // Character references as markdown-it reads them: every HTML named reference, and numeric ones.
        .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (m, name: string) => {
          if (name[0] === "#") {
            const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            return park(String.fromCodePoint(validCodePoint(code) ? code : 0xfffd));
          }
          return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, name) ? park(HTML_ENTITIES[name]) : m;
        }),
    ),
  );
}

/** Inline Markdown as the reader sees it, read as one inline container; see inlineLines. */
export function inlineText(source: string): string {
  return inlineLines(source).join("\n");
}

/**
 * One table row's cells, split on unescaped pipes, each as the reader sees it. A cell's padding in the
 * source is trimmed before its inline Markdown is read, as markdown-it does, so whitespace that comes
 * from a character reference (`&nbsp;`, `&#9;`) stays. A cell left with only spaces, tabs or line
 * breaks shows nothing in Web's text, which drops such a run after a separator. Web drops it per text
 * node, so a decoded tab or space that is a whole text node of its own (`&#9;**b**`) is gone on Web
 * but kept here. This text thus keeps some whitespace that Web drops between text nodes, and a quote
 * that starts or ends on that whitespace can be counted differently.
 */
function rowCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => {
    const text = inlineText(cell.trim().replace(/\\\|/g, "|"));
    return /^[ \t\n\r\f]*$/.test(text) ? "" : text;
  });
}

const rowsCache = new WeakMap<DocBlock, string[]>();

/**
 * A table's rows as Review Web's text has them, the header first: cells joined by one space. Every
 * row has the header's number of cells, as markdown-it renders it: extra cells are dropped and
 * missing ones are empty.
 */
export function tableRows(block: DocBlock): string[] {
  if (block.kind !== "table") return [];
  const cached = rowsCache.get(block);
  if (cached) return cached;
  const lines = block.source.split("\n").filter((line, i) => i !== 1 && line.trim() !== "");
  const width = rowCells(lines[0] ?? "").length;
  const rows = lines.map((line) => {
    const cells = rowCells(line).slice(0, width);
    while (cells.length < width) cells.push("");
    return cells.join(" ");
  });
  rowsCache.set(block, rows);
  return rows;
}

/**
 * A heading's or paragraph's text as Web shows it: block marks gone, inline Markdown read, each line
 * trimmed except for the padding a code span keeps at its edge. Its lines are grouped into the
 * containers this plugin finds (a paragraph, a heading, a list item; a table cell is read on its own
 * in rowCells), and a code span pairs only within one of them, so it can cross a soft line break but
 * not a container's edge. A thematic break (three or more `-`, `*` or `_`), which under a paragraph
 * may be a dash underline, ends a paragraph and adds no text; an `=` underline is not modelled. A
 * line indented as code where no paragraph is open is read on its own line (its inline marks are
 * still read, which Web's code block does not do), and is never a thematic break. Not modelled: the
 * block structure inside a blockquote (list items, headings and nested quotes there), an empty ATX
 * heading line (`#` alone), and the rule that of ordered list items only one numbered 1 (`1.` or
 * `1)`) can interrupt a paragraph: any list marker starts a new list item here.
 */
function proseText(source: string, indented = false): string {
  const containers: string[][] = [];
  let current: string[] | null = null;
  let quoted = false;
  // A list item's continuation lines lose the indentation up to its content, as Web renders them.
  let indent = 0;
  for (const [n, written] of source.split("\n").entries()) {
    let raw = written;
    // A line indented as code where no paragraph is open is read on its own, never joined to the next.
    const code = !current && (n === 0 ? indented : columns(/^[ \t]*/.exec(raw)?.[0] ?? "") >= 4);
    // Outside such code, a thematic break (or a dash underline under a paragraph) ends the paragraph
    // and adds no text.
    if (!code && /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(raw)) {
      current = null;
      continue;
    }
    const heading = /^#{1,6}\s+/.test(raw);
    const item = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(raw);
    const quote = /^\s*>/.test(raw);
    if (current && !heading && !item && !quote && indent > 0) raw = stripColumns(raw, indent);
    const line = raw
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
      .replace(/^\s*>\s?/, "");
    if (line.trim() === "") {
      current = null;
      continue;
    }
    // A quoted line after an unquoted one starts a quote; an unquoted one after a quote continues it.
    if (!current || heading || item || (quote && !quoted)) {
      current = [];
      containers.push(current);
      quoted = quote;
      indent = item ? columns(item[0]) : 0;
    }
    current.push(line);
    if (heading || code) current = null;
  }
  return containers
    .flatMap((lines) => inlineLines(lines.join("\n"), true))
    .filter((line) => line !== "")
    .join("\n");
}

/** Text blocks whose first line was indented four columns or more, as code. */
const indentedStart = new WeakSet<DocBlock>();

/** How many columns a run of spaces and tabs takes, a tab reaching the next multiple of 4. */
function columns(text: string): number {
  let col = 0;
  for (const c of text) col = c === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** `line` without up to `n` columns of leading spaces and tabs; a tab only partly used leaves spaces. */
function stripColumns(line: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n && (line[i] === " " || line[i] === "\t")) {
    const width = line[i] === "\t" ? 4 - (col % 4) : 1;
    if (col + width > n) return " ".repeat(col + width - n) + line.slice(i + 1);
    col += width;
    i += 1;
  }
  return line.slice(i);
}

const textCache = new WeakMap<DocBlock, string>();

/** A block's part of Review Web's text, computed once per block. */
export function blockText(block: DocBlock): string {
  const cached = textCache.get(block);
  if (cached !== undefined) return cached;
  const text =
    block.kind === "table"
      ? tableText(tableRows(block))
      : isFence(block)
        ? fenceBody(block)
        : proseText(block.source, indentedStart.has(block));
  textCache.set(block, text);
  return text;
}

const isFence = (block: DocBlock) => block.kind === "mermaid" || block.kind === "code";

/**
 * Rows as Web's text has them: a row with no text (an empty one-cell row) adds nothing, and a row
 * starts a new line only when the text before it does not already end in one (a decoded `&#10;`).
 */
function tableText(rows: string[]): string {
  let text = "";
  for (const row of rows) {
    if (row === "") continue;
    if (text !== "" && !text.endsWith("\n")) text += "\n";
    text += row;
  }
  return text;
}

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n";
const collapse = (text: string) => text.replace(/[ \t\n]+/g, " ");

/**
 * Whether a comment's quote is the whole visible text of the block it sits under, so the document
 * view need not print it again in the comment's card. A code or diagram block whose fence is certain
 * (a plain opener and a matching closing line) compares its body exactly, spaces and line breaks
 * included, with nothing trimmed; any other fence keeps its quote. A table always keeps its quote. A
 * text block, or a heading's text after its `#` mark, is compared only when it is plain: no Markdown
 * character that could change what is shown, and no line starting like a list item, quote or Setext
 * underline. Then the quote must equal it, a whitespace run counting as one space. Anything else
 * keeps the quote: a repeated quote is acceptable, a hidden partial one is not.
 */
export function quoteIsWholeBlock(block: DocBlock, quote: string | null): boolean {
  if (!quote) return false;
  if (isFence(block)) return isCertainFence(block.source) && quote === fenceBody(block);
  const exact = collapse(quote).trim();
  if (exact === "") return false;
  if (block.kind === "table") return false;
  const text = block.kind === "heading" ? block.source.replace(/^#{1,6}[ \t]+/, "") : block.source;
  return isPlainSource(text) && exact === collapse(text).trim();
}

/** A fence whose opener has no info string or one plain word, and whose last line closes it. */
function isCertainFence(source: string): boolean {
  const lines = source.split("\n");
  if (lines.length < 2) return false;
  const opener = /^ {0,3}(`{3,}|~{3,})[A-Za-z0-9_+.-]*[ \t]*$/.exec(lines[0])?.[1];
  if (!opener) return false;
  const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[lines.length - 1])?.[1];
  return closer !== undefined && closer[0] === opener[0] && closer.length >= opener.length;
}

/** Source whose text shows as written: no Markdown character and no line-start mark. */
function isPlainSource(source: string): boolean {
  if (/[`*_[\]()<>&\\#|!~]/.test(source)) return false;
  return !source
    .split("\n")
    .some((line) => /^\s*(?:(?:[-*+]|\d+[.)])\s|>|=+\s*$|-+\s*$)/.test(line));
}

/** Review Web's text for one document, built once per list of blocks. */
interface AnchorModel {
  text: string;
  /** `text` with each whitespace run made one space. */
  collapsed: string;
  /** Where each block's text starts and ends in `collapsed`. */
  spans: Map<DocBlock, { start: number; end: number }>;
  /** Where each block's text starts in `text`. */
  starts: Map<DocBlock, number>;
}
const models = new WeakMap<DocBlock[], AnchorModel>();

function anchorModel(blocks: DocBlock[]): AnchorModel {
  const cached = models.get(blocks);
  if (cached) return cached;
  let text = "";
  let collapsed = "";
  const spans = new Map<DocBlock, { start: number; end: number }>();
  const textStarts = new Map<DocBlock, number>();
  // Web ends each block with a line break, unless the text is empty or already ends in one.
  let breakAt = -1;
  let collapsedBreakAt = -1;
  const breakLine = () => {
    if (text !== "" && !text.endsWith("\n")) {
      text += "\n";
      breakAt = text.length;
      if (!collapsed.endsWith(" ")) {
        collapsed += " ";
        collapsedBreakAt = collapsed.length;
      }
    }
  };
  for (const block of blocks) {
    const part = blockText(block);
    textStarts.set(block, text.length);
    text += part;
    let piece = collapse(part);
    if (collapsed.endsWith(" ") && piece.startsWith(" ")) piece = piece.slice(1);
    spans.set(block, { start: collapsed.length, end: collapsed.length + piece.length });
    collapsed += piece;
    breakLine();
  }
  // When the text ends in a break Web added, Web takes it back unless the source ends in a line break
  // and the last block is not a fence, which Web renders with no line break after it. A block with no
  // text (an empty fence) adds none, so the break before it is the one taken back. A fence body's own
  // last line break is text, and stays.
  const last = blocks[blocks.length - 1];
  if (breakAt === text.length && !(last?.lastLineEnded && !isFence(last))) {
    text = text.slice(0, -1);
    if (collapsedBreakAt === collapsed.length) collapsed = collapsed.slice(0, -1);
  }
  const model = { text, collapsed, spans, starts: textStarts };
  models.set(blocks, model);
  return model;
}

/**
 * The whole document's text as Review Web anchors comments in it: each block starts a new line. The
 * text ends in a line break Web added only when the source ends in one and the last block is not a
 * fence; text that ends in a line break of its own (a fence body's last blank line) keeps it.
 */
export function anchorText(blocks: DocBlock[]): string {
  return anchorModel(blocks).text;
}

/**
 * Where `exact` occurs in `text`, a whitespace run equal to any other, counted the way Review Web's
 * quote matcher counts them (every start position, overlaps included).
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

/** Every start of `needle` in `hay`, overlaps included. */
function starts(hay: string, needle: string): number[] {
  const found: number[] = [];
  if (!needle) return found;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/**
 * Where a quote occurs in the document, as offsets in the collapsed text. For a quote that starts
 * with a non-space character this equals Review Web's count: whitespace runs match each other, and a
 * match can only start where the quote's first character is. A quote that starts with whitespace is
 * counted by the full matcher instead, since Web counts each position inside a whitespace run.
 */
function matchesIn(model: AnchorModel, exact: string): number[] | number {
  if (exact === "") return 0;
  if (!isSpace(exact[0])) return starts(model.collapsed, collapse(exact));
  const count = quoteMatchCount(model.text, exact);
  // One match: then the whitespace before it is a single character, and the collapsed text has it once.
  const at = count === 1 ? starts(model.collapsed, collapse(exact)) : [];
  return at.length === 1 ? at : count;
}

const countIn = (model: AnchorModel, exact: string) => {
  const found = matchesIn(model, exact);
  return typeof found === "number" ? found : found.length;
};

export interface Quote {
  exact: string;
  /** True when Review Web will place it: it occurs exactly once in the page's text. */
  placed: boolean;
}

/**
 * The quote for a comment on one table row (0 is the header). When the row's text is not unique,
 * the rows above are added one at a time, up to the header, until it is. If even that is not unique,
 * the row alone is quoted and the comment will not be placed. The document is scanned once, for the
 * row itself; each row added only checks the places still left.
 */
export function rowQuote(blocks: DocBlock[], block: DocBlock, row: number): Quote {
  // Only the separators at a row's edges go; a no-break space or other character there is text.
  const rows = tableRows(block).map(trimSeparators);
  const alone = rows[row] ?? "";
  if (!alone) return emptyRowQuote(blocks, block, rows, row);
  const { collapsed } = anchorModel(blocks);
  let exact = alone;
  let candidates = starts(collapsed, collapse(alone));
  for (let top = row; ; top -= 1) {
    if (candidates.length === 1) return { exact, placed: true };
    if (candidates.length === 0 || top === 0) break;
    const above = rows[top - 1];
    const next = above ? `${above}\n${exact}` : exact;
    if (next.length > MAX_QUOTE_LENGTH) break;
    if (above) {
      // The row above, then the whitespace run between them, must sit right before each place.
      const lead = `${collapse(above)} `;
      candidates = candidates
        .map((at) => at - lead.length)
        .filter((at) => at >= 0 && collapsed.startsWith(lead, at));
    }
    exact = next;
  }
  return { exact: alone, placed: false };
}

const trimSeparators = (text: string) => text.replace(/^[ \t\n]+|[ \t\n]+$/g, "");

/**
 * An empty row has no text of its own to quote. It is quoted as the rows above it followed by the
 * line break that ends them, widened upwards like any repeated row until that occurs once, and only
 * where that break really follows the row above it: Web drops the break after a document's last line
 * when the source does not end in one, so an empty row there has nothing to anchor to. Its quote then
 * is the first one Web does not find exactly once, so the panel warns that it will not be placed; a
 * single match somewhere else in the document is not this row. When no quote works the quote is
 * empty, and an empty quote cannot be sent.
 */
function emptyRowQuote(blocks: DocBlock[], block: DocBlock, rows: string[], row: number): Quote {
  const model = anchorModel(blocks);
  const raw = tableRows(block);
  let last = row - 1;
  while (last >= 0 && !rows[last]) last -= 1;
  if (last < 0) return { exact: "", placed: false };
  // Where the text of the row above ends in Web's text: a line break must follow it there.
  let end = model.starts.get(block) ?? 0;
  end += tableText(raw.slice(0, last + 1)).replace(/[ \t\n]+$/, "").length;
  const ended = isSpace(model.text[end]);
  let above = "";
  for (let top = last; top >= 0; top -= 1) {
    if (!rows[top]) continue;
    above = above ? `${rows[top]}\n${above}` : rows[top];
    const exact = `${above}\n`;
    if (exact.length > MAX_QUOTE_LENGTH) break;
    const once = countIn(model, exact) === 1;
    if (ended && once) return { exact, placed: true };
    if (!ended && !once) return { exact, placed: false };
  }
  return { exact: "", placed: false };
}

/** Whether Review Web will place a quote: it occurs exactly once in the document's text. */
export function isPlaced(blocks: DocBlock[], exact: string): boolean {
  return countIn(anchorModel(blocks), exact) === 1;
}

/**
 * The exact quote sent for a comment on `block`. A diagram, code or table quote goes as written, its
 * whitespace included (an empty row's quote, when it has one, ends in the line break after the row
 * above it); a heading's or paragraph's quote loses the whitespace around it.
 */
export function sentQuote(block: DocBlock, quote: string): string {
  return isFence(block) || block.kind === "table" ? quote : quote.trim();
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
  if (isBlankQuote(exact) || (block.kind !== "table" && !isFence(block))) return null;
  return isPlaced(blocks, exact) ? null : "not-placed";
}

/**
 * The comments listed under each block, by block key, worked out once for a document and its
 * comments. A quote that occurs once in the document is listed under a diagram or code block only
 * when it lies inside it; one that does not occur once is listed under a diagram or code block whose
 * whole body it quotes. A table takes those that quote its rows; other blocks take those whose quote
 * is in their text, unless Web places the comment inside a fence.
 */
export function commentsByBlock<C extends { quote: string | null }>(blocks: DocBlock[], comments: C[]): Map<string, C[]> {
  const model = anchorModel(blocks);
  const byKey = new Map<string, C[]>(blocks.map((block) => [block.key, []]));
  const plain = new Map(blocks.map((block) => [block, plainText(block.source)]));
  for (const comment of comments) {
    // The saved exact is matched as saved: its own whitespace can be what makes it unique.
    const exact = comment.quote ?? "";
    // Only spaces, tabs and line breaks are trimmed, as in isBlankQuote: a no-break space is text.
    const quote = trimSeparators(exact);
    if (!quote) continue;
    const found = matchesIn(model, exact);
    const only = Array.isArray(found) && found.length === 1 ? found[0] : null;
    // A trailing whitespace run may match the line break after the block; it does not count as outside.
    const reach = collapse(exact).replace(/ $/, "").length;
    const lead = collapse(exact).length - collapse(exact).replace(/^ /, "").length;
    const wanted = collapse(quote).trim();
    const inside = (block: DocBlock) => {
      const span = model.spans.get(block);
      return only !== null && span !== undefined && only + lead >= span.start && only + reach <= span.end;
    };
    // Web places a comment that matches once inside a fence there, and only there.
    const placedInFence = blocks.some((block) => isFence(block) && inside(block));
    for (const block of blocks) {
      let on: boolean;
      if (isFence(block)) {
        // A saved exact with one location is listed where that is. The whole body is matched only
        // when the saved exact alone has no match or several, so a whole-fence comment whose text
        // also appears elsewhere still shows under its fence.
        on = only !== null ? inside(block) : collapse(blockText(block)).trim() === wanted;
      } else {
        on =
          !placedInFence &&
          ((block.kind === "table" && collapse(blockText(block)).includes(collapse(quote))) ||
            (plain.get(block) ?? "").includes(quote) ||
            (block.kind === "heading" && quote === block.heading));
      }
      if (on) byKey.get(block.key)?.push(comment);
    }
  }
  return byKey;
}

/** The comments listed under one block; see commentsByBlock. */
export function commentsOn<C extends { quote: string | null }>(blocks: DocBlock[], block: DocBlock, comments: C[]): C[] {
  return commentsByBlock(blocks, comments).get(block.key) ?? [];
}
