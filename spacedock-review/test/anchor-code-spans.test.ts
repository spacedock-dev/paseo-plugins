import { describe, expect, it } from "vitest";
import { anchorText, defaultQuote, isPlaced, rowQuote, splitBlocks } from "../client/blocks";

// Each expected text below is Review Web's: its Markdown renderer's output read the way Web reads a
// page's text for anchoring. A code span is read over its whole paragraph, so it can cross a soft line
// break, while headings, list items, table cells and paragraphs stay apart.

const SP = " ";

describe("a code span in prose reads as Web reads it", () => {
  const cases: [string, string, string][] = [
    ["a span over a soft line break", "x `a\nb` y", "x a b y"],
    ["a span over a CRLF line break", "x `a\r\nb` y", "x a b y"],
    ["one padding space at each edge, over a line break", "x ` a\nb ` y", "x a b y"],
    ["indentation inside a span", `x \`a\n${SP}${SP}b\` y`, `x a${SP}${SP}${SP}b y`],
    ["shorter literal ticks inside a longer span", "x ``a `b`\nc`` y", "x a `b` c y"],
    ["two spans, the second over a line break", "x `a` and `b\nc`", "x a and b c"],
    ["an unmatched two-tick opener", "x ``a` y", "x ``a` y"],
    ["an escaped opener", "x \\`a` y", "x `a` y"],
    ["an all-space span next to whitespace", `x \`${SP}${SP}\` y`, `x${SP}${SP}y`],
    ["a blank line ends the paragraph before a closer", "x `a\n\nb` y", "x `a\nb` y"],
    ["an ordinary soft line break", "x\nz", "x\nz"],
    ["different tick runs in a heading", "# x ``a`b``", "x a`b"],
    ["a heading ends before a potential closer", "# x `a\nb`", "x `a\nb`"],
    ["a padded span in a table cell", "|h|i|\n|-|-|\n|a|` x `|", "h i\na x"],
    ["an unescaped pipe divides cells even between ticks", "|h|i|\n|-|-|\n|`a|b`|", "h i\n`a b`"],
    ["an escaped pipe inside cell code", "|h|i|\n|-|-|\n|`a\\|b`|z|", "h i\na|b z"],
  ];

  for (const [name, md, web] of cases) {
    it(`${name}: ${JSON.stringify(md)} reads as ${JSON.stringify(web)}`, () => {
      expect(anchorText(splitBlocks(md))).toBe(web);
    });
  }

  it("two things at once: two spans in one paragraph, then a table cell with a padded span", () => {
    const md = "Use ``a `b` c`` then `d\ne` now.\n\n| h | i |\n|---|---|\n| ` p ` | q |";
    const web = "Use a `b` c then d e now.\nh i\np q";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    expect(isPlaced(blocks, "then d e now.")).toBe(true);
    expect(rowQuote(blocks, blocks[1], 1)).toEqual({ exact: "p q", placed: true });
  });

  it("a span never pairs across list items", () => {
    expect(anchorText(splitBlocks("- x `a\n- b` y"))).toBe("x `a\nb` y");
  });

  it("a span crosses a list item's continuation line, without the item's indentation", () => {
    expect(anchorText(splitBlocks("- x `a\n  b` y"))).toBe("x a b y");
  });

  it("a span at a paragraph's edges keeps the spaces left after its padding, over a line break", () => {
    expect(anchorText(splitBlocks(`\`${SP}${SP}a\nb${SP}${SP}\``))).toBe(`${SP}a b${SP}`);
  });

  it("a span at a paragraph's edges keeps the spaces left after its padding, on one line", () => {
    expect(anchorText(splitBlocks(`\`${SP}${SP}a${SP}${SP}\``))).toBe(`${SP}a${SP}`);
  });

  it("a paragraph with no span still loses the spaces at its edges", () => {
    const blocks = splitBlocks(`${SP}${SP}x\n${SP}y${SP}${SP}\n`);
    expect(anchorText(blocks)).toBe("x\ny\n");
  });

  const blockEdges: [string, string, string][] = [
    ["a tick in a link destination opens no span", "[x](foo`)\n`bar`", "x\nbar"],
    ["a tick in a link destination does not close a span on the next line", "[x](foo`)\nbar`", "x\nbar`"],
    ["a thematic break ends the paragraph and adds no text", "a `x\n***\ny` b", "a `x\ny` b"],
    ["a line of dashes under a paragraph ends it and adds no text", "x\n---\ny", "x\ny"],
    ["a line of dashes indented as code is text, not a break", "\t---\n", "---\n"],
    ["a list item's indentation is taken in columns, a partly used tab leaving spaces", "- `a\n\tb`", `a${SP}${SP}${SP}b`],
    ["whitespace alone between two spans is dropped after whitespace", "` a  ` `b`", "a b"],
    ["whitespace alone between two spans is kept after text", "x`   ` `b`", `x${SP}${SP}${SP}b`],
    ["a first line indented as code is not joined to the next", "\t`*\n[\n`>", "`*\n[\n`>"],
    ["an indented first line after a blank line is not joined to the next", "a\n\n\t`b\nc` d", "a\n`b\nc` d"],
    ["an indented line after an empty quote line is not joined to the next", "x\n>\n\t`a\nb` c", "x\n`a\nb` c"],
  ];

  for (const [name, md, web] of blockEdges) {
    it(`${name}: ${JSON.stringify(md)} reads as ${JSON.stringify(web)}`, () => {
      expect(anchorText(splitBlocks(md))).toBe(web);
    });
  }

  it("the default quote for a paragraph keeps its first-sentence reading", () => {
    const [block] = splitBlocks("x `a\nb` y");
    expect(defaultQuote(block)).toBe("x a");
  });
});
