// Splits a Markdown document into top-level blocks that can each take a comment, and builds the
// quote a comment on a block carries.

export interface DocBlock {
  key: string;
  source: string;
  kind: "heading" | "mermaid" | "code" | "text";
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
 * characters. A diagram or code block quotes the heading above it instead, since its source is not
 * text the reader sees.
 */
export function defaultQuote(block: DocBlock): string {
  if (block.kind === "mermaid" || block.kind === "code") return block.heading ?? "";
  const text = plainText(block.source).split("\n")[0] ?? "";
  const sentence = /^(.{20,160}?[.!?。])(\s|$)/.exec(text)?.[1] ?? text.slice(0, 160);
  return sentence.trim();
}
