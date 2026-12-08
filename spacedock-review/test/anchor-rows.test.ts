import { describe, expect, it, vi } from "vitest";
import {
  anchorText,
  commentsByBlock,
  fenceBody,
  quoteMatchCount,
  quoteProblem,
  rowQuote,
  sentQuote,
  splitBlocks,
} from "../client/blocks";
import { isBlankQuote } from "../shared/review";
import { enterAnswer, json, mockFetch, roomCookie, SHARE, tempState } from "./helpers";

// Each expected text below is Review Web's: its Markdown renderer's output read the way Web reads a
// page's text for anchoring, and each count is how many times Web's quote matcher finds the quote.

const NBSP = "\u00a0";

describe("a table cell's text is Web's", () => {
  // Each cell X sits in `|h|i|\n|-|-|\n|a|X|`; Web's text is "h i\na " and then the cell's text.
  const cells: [string, string, string][] = [
    ["a named no-break space at the start", "&nbsp;b", `${NBSP}b`],
    ["a decimal no-break space at the start", "&#160;b", `${NBSP}b`],
    ["a narrow no-break space at the start", "&#x202f;b", "\u202fb"],
    ["a no-break space at the end", "b&nbsp;", `b${NBSP}`],
    ["a no-break space inside", "b&nbsp;c", `b${NBSP}c`],
    ["a cell that is only a no-break space", "&nbsp;", NBSP],
    ["a literal no-break space as source padding", `${NBSP}b`, "b"],
    ["space and tab padding in the source", "  b\t", "b"],
    ["a literal tab inside", "b\tc", "b\tc"],
    ["a decoded tab at the start", "&#9;b", "\tb"],
    ["a named reference", "&copy;", "\u00a9"],
    ["an escaped named reference", "\\&copy;", "&copy;"],
    ["an escaped numeric reference", "\\&#169;", "&#169;"],
    ["two backslashes before a reference", "\\\\&copy;", "\\\u00a9"],
    ["three backslashes before a reference", "\\\\\\&copy;", "\\&copy;"],
    ["a reference decoded once", "&amp;copy;", "&copy;"],
    ["an unknown name", "&bogus;", "&bogus;"],
    ["an invalid numeric reference", "&#0;", "\ufffd"],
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

  it("a row of only a no-break space is quoted as that character, which Web finds once", () => {
    const blocks = splitBlocks("|h|\n|-|\n|a|\n|&nbsp;|");
    const web = `h\na\n${NBSP}`;
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: NBSP, placed: true });
    expect(quoteMatchCount(web, quote.exact)).toBe(1);
    expect(quoteProblem(blocks, blocks[0], quote.exact)).toBeNull();
  });

  it("a header of only a no-break space is placed and can be sent", () => {
    const blocks = splitBlocks("|&nbsp;|\n|-|\n|a|");
    const web = `${NBSP}\na`;
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 0);
    expect(quote).toEqual({ exact: NBSP, placed: true });
    expect(quoteMatchCount(web, quote.exact)).toBe(1);
    const exact = sentQuote(blocks[0], quote.exact);
    expect(quoteProblem(blocks, blocks[0], exact)).toBeNull();
    // The panel's Send and the server take a quote unless it is only spaces, tabs and line breaks.
    expect(isBlankQuote(exact)).toBe(false);
  });

  it("a saved quote of only a no-break space is listed under its table", () => {
    const blocks = splitBlocks("|&nbsp;|\n|-|\n|a|");
    expect(quoteMatchCount(anchorText(blocks), NBSP)).toBe(1);
    const saved = { quote: NBSP };
    expect(commentsByBlock(blocks, [saved]).get(blocks[0].key)).toEqual([saved]);
  });

  it("a decoded line break at the end of a row adds no second line break", () => {
    const blocks = splitBlocks("|h|\n|-|\n|a&#10;|\n|b|");
    const web = "h\na\nb";
    expect(anchorText(blocks)).toBe(web);
    expect(rowQuote(blocks, blocks[0], 1)).toEqual({ exact: "a", placed: true });
    expect(quoteMatchCount(web, "a")).toBe(1);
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

describe("the end of the document", () => {
  it("has no line break after a fence, even when the source ends in one", () => {
    for (const info of ["", "mermaid"]) {
      const blocks = splitBlocks(`~~~${info}\na\n\n~~~\n\n~~~\na\n~~~\n`);
      const web = "a\na";
      expect(anchorText(blocks)).toBe(web);
      // The first fence's whole body is "a\n": Web finds it once, so it is placed.
      const exact = fenceBody(blocks[0]);
      expect(exact).toBe("a\n");
      expect(quoteMatchCount(web, exact)).toBe(1);
      expect(quoteProblem(blocks, blocks[0], exact)).toBeNull();
    }
  });

  it("counts a paragraph's \"a\\n\" once before a final fence", () => {
    const blocks = splitBlocks("a\n\n~~~\na\n~~~\n");
    expect(anchorText(blocks)).toBe("a\na");
    expect(quoteMatchCount(anchorText(blocks), "a\n")).toBe(1);
  });

  it("keeps a fence body's own last line break with no final line break in the source", () => {
    expect(anchorText(splitBlocks("~~~\na\n\n~~~"))).toBe("a\n");
  });

  it("keeps the final line break after a paragraph, heading, list or table", () => {
    expect(anchorText(splitBlocks("p\n"))).toBe("p\n");
    expect(anchorText(splitBlocks("# h\n"))).toBe("h\n");
    expect(anchorText(splitBlocks("- x\n"))).toBe("x\n");
    expect(anchorText(splitBlocks("|h|\n|-|\n|a|\n"))).toBe("h\na\n");
    // So a fence body "a\n" before a final paragraph "a" occurs twice, as on Web.
    const blocks = splitBlocks("~~~\na\n\n~~~\n\na\n");
    expect(anchorText(blocks)).toBe("a\na\n");
    expect(quoteMatchCount(anchorText(blocks), "a\n")).toBe(2);
    expect(quoteProblem(blocks, blocks[0], "a\n")).toBe("not-placed");
  });
});

describe("a blank quote", () => {
  it("is only spaces, tabs and line breaks; a no-break space is text", () => {
    expect(isBlankQuote("")).toBe(true);
    expect(isBlankQuote(" \t\n")).toBe(true);
    expect(isBlankQuote(NBSP)).toBe(false);
  });

  it("the server sends a no-break-space quote and refuses a blank one", async () => {
    const state = await tempState();
    try {
      vi.resetModules();
      const { postComment } = await import("../server/relay");
      const calls = mockFetch((call) =>
        (call.body as { action?: string }).action === "enter"
          ? json(enterAnswer(), { cookies: [roomCookie("c")] })
          : json({ resultId: "result:1" }),
      );
      await expect(
        postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: " \n", body: "Hm.", name: "" }),
      ).rejects.toThrow("A comment needs a quote from the document.");
      await postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: NBSP, body: "Hm.", name: "" });
      const annotation = JSON.parse((calls[1].body as { review: string }).review);
      expect(annotation.selectors).toEqual([{ type: "TextQuoteSelector", exact: NBSP }]);
    } finally {
      await state.cleanup();
    }
  });
});

describe("an empty fence", () => {
  // A one-cell table with a no-break-space header and an empty last row, then an empty fence.
  const D = "|&nbsp;|\n|-|\n|a|\n||\n\n~~~\n~~~\n";

  it("at the end adds no text, so Web takes back the line break before it", () => {
    const blocks = splitBlocks(D);
    const web = `${NBSP}\na`;
    expect(anchorText(blocks)).toBe(web);
    // The empty row's quote "a\n" has no line break after "a" to match.
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: "a\n", placed: false });
    expect(quoteMatchCount(web, quote.exact)).toBe(0);
    expect(quoteProblem(blocks, blocks[0], quote.exact)).toBe("not-placed");
  });

  it("with text at the end keeps the line break before it", () => {
    const blocks = splitBlocks("|&nbsp;|\n|-|\n|a|\n||\n\n~~~\na\n~~~\n");
    const web = `${NBSP}\na\na`;
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: "a\n", placed: true });
    expect(quoteMatchCount(web, quote.exact)).toBe(1);
  });

  it("in the middle adds nothing between the blocks around it", () => {
    expect(anchorText(splitBlocks("p\n\n~~~\n~~~\n\nq"))).toBe("p\nq");
    const blocks = splitBlocks("|h|\n|-|\n|a|\n||\n\n~~~\n~~~\n\np");
    const web = "h\na\np";
    expect(anchorText(blocks)).toBe(web);
    expect(rowQuote(blocks, blocks[0], 2)).toEqual({ exact: "a\n", placed: true });
    expect(quoteMatchCount(web, "a\n")).toBe(1);
  });

  it("a saved no-break-space header comment is listed under its table, beside an unplaced empty row", () => {
    const blocks = splitBlocks(D);
    const web = `${NBSP}\na`;
    expect(anchorText(blocks)).toBe(web);
    const header = rowQuote(blocks, blocks[0], 0);
    expect(header).toEqual({ exact: NBSP, placed: true });
    expect(quoteMatchCount(web, NBSP)).toBe(1);
    const saved = { quote: NBSP };
    const listed = commentsByBlock(blocks, [saved]);
    expect(listed.get(blocks[0].key)).toEqual([saved]);
    expect(listed.get(blocks[1].key)).toEqual([]);
    expect(quoteProblem(blocks, blocks[0], rowQuote(blocks, blocks[0], 2).exact)).toBe("not-placed");
  });
});
