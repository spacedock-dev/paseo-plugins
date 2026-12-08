import { describe, expect, it } from "vitest";
import { anchorText, quoteMatchCount, quoteProblem, rowQuote, sentQuote, splitBlocks } from "../client/blocks";

// Each expected text below is Review Web's: its Markdown renderer's output read the way Web reads a
// page's text for anchoring, and each count is how many times Web's quote matcher finds the quote.

const NBSP = " ";

describe("a table cell's text is Web's", () => {
  // Each cell X sits in `|h|i|\n|-|-|\n|a|X|`; Web's text is "h i\na " and then the cell's text.
  const cells: [string, string, string][] = [
    ["a named no-break space at the start", "&nbsp;b", `${NBSP}b`],
    ["a decimal no-break space at the start", "&#160;b", `${NBSP}b`],
    ["a narrow no-break space at the start", "&#x202f;b", " b"],
    ["a no-break space at the end", "b&nbsp;", `b${NBSP}`],
    ["a no-break space inside", "b&nbsp;c", `b${NBSP}c`],
    ["a cell that is only a no-break space", "&nbsp;", NBSP],
    ["a literal no-break space as source padding", `${NBSP}b`, "b"],
    ["space and tab padding in the source", "  b\t", "b"],
    ["a literal tab inside", "b\tc", "b\tc"],
    ["a decoded tab at the start", "&#9;b", "\tb"],
    ["a named reference", "&copy;", "©"],
    ["an escaped named reference", "\\&copy;", "&copy;"],
    ["an escaped numeric reference", "\\&#169;", "&#169;"],
    ["two backslashes before a reference", "\\\\&copy;", "\\©"],
    ["three backslashes before a reference", "\\\\\\&copy;", "\\&copy;"],
    ["a reference decoded once", "&amp;copy;", "&copy;"],
    ["an unknown name", "&bogus;", "&bogus;"],
    ["an invalid numeric reference", "&#0;", "�"],
    ["escaped emphasis", "\\*x\\*", "*x*"],
    ["an escaped pipe", "x\\|y", "x|y"],
    ["an escape and a reference inside code", "`\\&copy;`", "\\&copy;"],
  ];

  for (const [name, cell, shown] of cells) {
    it(`${name}: ${JSON.stringify(cell)} reads as ${JSON.stringify(shown)}, and its row is placed`, () => {
      const blocks = splitBlocks(`|h|i|\n|-|-|\n|a|${cell}|`);
      const web = `h i\na ${shown}`;
      expect(anchorText(blocks)).toBe(web);
      const quote = rowQuote(blocks, blocks[0], 1);
      expect(quote).toEqual({ exact: `a ${shown}`.replace(/[ \t\n]+$/, ""), placed: true });
      expect(quoteMatchCount(web, quote.exact)).toBe(1);
      expect(quoteProblem(blocks, blocks[0], sentQuote(blocks[0], quote.exact))).toBeNull();
    });
  }

  it("a row of only a no-break space takes the row above, so its quote is not blank", () => {
    const blocks = splitBlocks("|h|\n|-|\n|a|\n|&nbsp;|");
    const web = `h\na\n${NBSP}`;
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: `a\n${NBSP}`, placed: true });
    expect(quote.exact.trim()).not.toBe("");
    expect(quoteMatchCount(web, quote.exact)).toBe(1);
    expect(quoteProblem(blocks, blocks[0], quote.exact)).toBeNull();
  });
});

describe("an empty row's quote ends at that row", () => {
  // R is a one-cell table whose last row (row 2) is empty, with nothing after its last pipe.
  const R = "|h|\n|-|\n|a|\n||";
  const docs: [string, string, string, number][] = [
    ["at the end of the document", R, "h\na", 0],
    ["followed by a line break", `${R}\n`, "h\na\n", 1],
    ["followed by a blank line", `${R}\n\n`, "h\na\n", 1],
    ["followed by a row", `${R}\n|b|`, "h\na\nb", 1],
    ["followed by another empty row at the end", `${R}\n||`, "h\na", 0],
    ["followed by another empty row and a row", `${R}\n||\n|b|`, "h\na\nb", 1],
    ["followed by a paragraph", `${R}\n\np`, "h\na\np", 1],
  ];

  for (const [name, md, web, count] of docs) {
    it(`${name}: Web's text is ${JSON.stringify(web)} and finds "a\\n" ${count} time(s)`, () => {
      const blocks = splitBlocks(md);
      expect(anchorText(blocks)).toBe(web);
      const quote = rowQuote(blocks, blocks[0], 2);
      expect(quote).toEqual({ exact: "a\n", placed: count === 1 });
      expect(quoteMatchCount(web, quote.exact)).toBe(count);
      expect(quoteProblem(blocks, blocks[0], sentQuote(blocks[0], quote.exact))).toBe(count === 1 ? null : "not-placed");
    });
  }

  it("a two-cell empty row adds its separator space", () => {
    const blocks = splitBlocks("|h|i|\n|-|-|\n|a|z|\n|||");
    const web = "h i\na z\n ";
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: "a z\n", placed: true });
    expect(quoteMatchCount(web, quote.exact)).toBe(1);
  });

  it("a fence whose last body line is blank keeps that line break, closed or not", () => {
    expect(anchorText(splitBlocks("```\na\n\n```"))).toBe("a\n");
    expect(anchorText(splitBlocks("```\na\n\n"))).toBe("a\n");
  });

  it("a single match before the table is not the empty row at the document's end", () => {
    const blocks = splitBlocks(`a\n\n${R}`);
    const web = "a\nh\na";
    expect(anchorText(blocks)).toBe(web);
    // "a\n" occurs once, at the paragraph; the row's own break is gone, so the row is not placed.
    expect(quoteMatchCount(web, "a\n")).toBe(1);
    const quote = rowQuote(blocks, blocks[1], 2);
    expect(quote).toEqual({ exact: "h\na\n", placed: false });
    expect(quoteMatchCount(web, quote.exact)).toBe(0);
    expect(quoteProblem(blocks, blocks[1], quote.exact)).toBe("not-placed");
  });
});
