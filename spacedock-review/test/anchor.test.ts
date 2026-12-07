import { describe, expect, it, vi } from "vitest";
import {
  anchorText,
  commentsOn,
  defaultQuote,
  fenceBody,
  inlineText,
  quoteMatchCount,
  quoteProblem,
  rowQuote,
  sentQuote,
  splitBlocks,
  tableRows,
} from "../client/blocks";
import { MAX_QUOTE_LENGTH, QUOTE_TOO_LONG } from "../shared/review";
import { mockFetch, SHARE, tempState } from "./helpers";

// Review Web places a comment where its quote occurs exactly once in the page's text: block
// elements start new lines, a table row is its cells joined by one space, a diagram is its source,
// and whitespace runs are equal. Each test below writes out that text for its document by hand
// (`web`), checks the plugin's model gives the same text, and finds the quote in it with a matcher
// written independently of the plugin's.

/** Where `exact` occurs in `text`, whitespace runs equal: start offsets in the collapsed text. */
function webMatches(text: string, exact: string): number[] {
  const collapse = (s: string) => s.replace(/[ \t\n]+/g, " ");
  const hay = collapse(text);
  const needle = collapse(exact.trim());
  const found: number[] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/** The line of `text` (0-based) a collapsed offset falls on. */
function lineAt(text: string, offset: number): number {
  let seen = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    seen += lines[i].replace(/[ \t]+/g, " ").length + 1;
    if (offset < seen) return i;
  }
  return -1;
}

describe("comment on a table row", () => {
  it("case 1: quotes row 2 as its cells joined by a space, and Web places it on that row", () => {
    const md = "| a | b |\n|---|---|\n| c | d |";
    const web = "a b\nc d";
    const blocks = splitBlocks(md);
    expect(blocks[0].kind).toBe("table");
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 1);
    expect(quote).toEqual({ exact: "c d", placed: true });
    const hits = webMatches(web, quote.exact);
    expect(hits).toHaveLength(1);
    expect(lineAt(web, hits[0])).toBe(1);
  });

  it("case 2: a unique row is not widened", () => {
    const md = "# Answers\n\n| Q | A |\n|---|---|\n| x | Yes |\n| y | Yes |\n| z | Yes |";
    const web = "Answers\nQ A\nx Yes\ny Yes\nz Yes";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    expect(tableRows(blocks[1])).toEqual(["Q A", "x Yes", "y Yes", "z Yes"]);
    // "Yes" alone occurs three times, but no row is just "Yes": each row is unique as it is.
    expect(webMatches(web, "Yes")).toHaveLength(3);
    for (const [row, text] of [[1, "x Yes"], [2, "y Yes"], [3, "z Yes"]] as const) {
      const quote = rowQuote(blocks, blocks[1], row);
      expect(quote).toEqual({ exact: text, placed: true });
      expect(webMatches(web, quote.exact)).toHaveLength(1);
    }
  });

  it("case 2: a duplicate row takes the row above until it is unique", () => {
    const md = "| Q | A |\n|---|---|\n| Yes | No |\n| y | Yes |\n| Yes | No |";
    const web = "Q A\nYes No\ny Yes\nYes No";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    expect(webMatches(web, "Yes No")).toHaveLength(2);
    const third = rowQuote(blocks, blocks[0], 3);
    expect(third).toEqual({ exact: "y Yes\nYes No", placed: true });
    expect(webMatches(web, third.exact)).toHaveLength(1);
    // Row 1's only row above is the header.
    const first = rowQuote(blocks, blocks[0], 1);
    expect(first).toEqual({ exact: "Q A\nYes No", placed: true });
    expect(webMatches(web, first.exact)).toHaveLength(1);
  });

  it("case 3: in two identical tables a row is not placed; it warns and still sends the row", () => {
    const table = "| a | b |\n|---|---|\n| c | d |";
    const md = `${table}\n\nBetween.\n\n${table}`;
    const web = "a b\nc d\nBetween.\na b\nc d";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 1);
    expect(quote).toEqual({ exact: "c d", placed: false });
    expect(webMatches(web, "a b\nc d")).toHaveLength(2);
    // A warning, not a refusal: the panel keeps Send enabled for "not-placed".
    expect(quoteProblem(blocks, blocks[0], quote.exact)).toBe("not-placed");
  });

  it("case 4: an escaped pipe, inline code and a link read as Web's text for that row", () => {
    const md = "| Name | Note |\n|---|---|\n| a \\| b | `x \\| y` and [the docs](https://example.com) **now** |";
    const web = "Name Note\na | b x | y and the docs now";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 1);
    expect(quote).toEqual({ exact: "a | b x | y and the docs now", placed: true });
    expect(webMatches(web, quote.exact)).toHaveLength(1);
  });

  it("case 4: named and numeric character references read as Web decodes them", () => {
    const md = "| Field | Value |\n|---|---|\n| `lime` and **pear** | [map](https://example.org) \\| &copy; &amp; |";
    const web = "Field Value\nlime and pear map | \u00a9 &";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe(web);
    const quote = rowQuote(blocks, blocks[0], 1);
    expect(quote).toEqual({ exact: "lime and pear map | \u00a9 &", placed: true });
    expect(webMatches(web, quote.exact)).toHaveLength(1);
    expect(inlineText("&hellip; &NotNestedLessLess; &rarr; &#x1F600; &#0; &nosuch; `&copy;`")).toBe(
      "\u2026 \u2aa1\u0338 \u2192 \u{1F600} \ufffd &nosuch; &copy;",
    );
  });

  it("reads inline Markdown as Web shows it", () => {
    expect(inlineText("*em* __strong__ ~~gone~~ snake_case_name \\* &amp; &#65; ![img](p.png)<b>x</b>")).toBe(
      "em strong gone snake_case_name * & A x",
    );
    expect(inlineText("`` a `b` c `` and <https://example.com>")).toBe("a `b` c and https://example.com");
  });

  it("does not widen past the quote limit", () => {
    const md = `| H |\n|---|\n| x |\n| ${"w".repeat(MAX_QUOTE_LENGTH)} |\n| same |\n\n| same |\n|---|`;
    const blocks = splitBlocks(md);
    // "same" repeats; adding the row above would pass 4000 characters, so it is not widened.
    expect(rowQuote(blocks, blocks[0], 3)).toEqual({ exact: "same", placed: false });
  });

  it("lists a row comment, widened or not, under its table", () => {
    const blocks = splitBlocks("| Q | A |\n|---|---|\n| Yes | No |\n| y | Yes |\n| Yes | No |\n\nAfter.");
    const comments = [{ quote: "y Yes\nYes No" }, { quote: "Yes No" }, { quote: "After." }];
    expect(commentsOn(blocks[0], comments)).toEqual(comments.slice(0, 2));
  });
});

describe("comment on a whole diagram or code block", () => {
  const mermaid = [
    "graph TD",
    "  A[Start] --> B{Ready?}",
    "  B -->|yes| C[Ship]",
    "  B -->|no| D[Wait]",
    "  D --> B",
    "  C --> E[Done]",
    "  E --> F[Tell]",
    "  F --> G[Rest]",
    "  G --> H[Again]",
    "  H --> A",
  ].join("\n");

  it("case 5: a 10-line Mermaid block quotes its body, shows under the diagram, and Web places it", () => {
    const md = `## Flow\n\nIntro.\n\n\`\`\`mermaid\n${mermaid}\n\`\`\`\n\nAfter.`;
    const web = `Flow\nIntro.\n${mermaid}\nAfter.`;
    const blocks = splitBlocks(md);
    const diagram = blocks[2];
    expect(diagram.kind).toBe("mermaid");
    expect(anchorText(blocks)).toBe(web);
    const exact = defaultQuote(diagram);
    expect(exact).toBe(mermaid);
    expect(exact.split("\n")).toHaveLength(10);
    expect(quoteProblem(blocks, diagram, exact)).toBeNull();
    const hits = webMatches(web, exact);
    expect(hits).toHaveLength(1);
    expect(lineAt(web, hits[0])).toBe(2);
    // The panel lists it under the diagram, and only there. A comment made on Web carries the same
    // source as its quote, with any label in the body, so it lists there too.
    const mine = { quote: exact, body: "Too many steps." };
    const fromWeb = { quote: `${mermaid}\n`, body: 'Diagram label "Ship": why here?' };
    expect(commentsOn(diagram, [mine, fromWeb])).toEqual([mine, fromWeb]);
    expect(blocks.filter((b) => b !== diagram && commentsOn(b, [mine]).length > 0)).toEqual([]);
    expect(commentsOn(diagram, [{ quote: "graph TD" }])).toEqual([]);
  });

  it("case 6: a ts code block does the same", () => {
    const code = "const a = 1;\n\nexport function f(x: number) {\n  return x * 2;\n}";
    const md = `## Setup\n\n\`\`\`ts\n${code}\n\`\`\`\n\nDone.`;
    const web = `Setup\n${code}\nDone.`;
    const blocks = splitBlocks(md);
    const block = blocks[1];
    expect(block.kind).toBe("code");
    expect(anchorText(blocks)).toBe(web);
    expect(defaultQuote(block)).toBe(code);
    expect(quoteProblem(blocks, block, code)).toBeNull();
    expect(webMatches(web, code)).toHaveLength(1);
    expect(commentsOn(block, [{ quote: code }])).toHaveLength(1);
  });

  it("case 6: a body of 4001 characters is refused, not cut", () => {
    const blocks = splitBlocks(`\`\`\`ts\n${"x".repeat(4001)}\n\`\`\``);
    const exact = defaultQuote(blocks[0]);
    expect(exact).toHaveLength(4001);
    expect(quoteProblem(blocks, blocks[0], exact)).toBe("too-long");
    const atLimit = splitBlocks(`\`\`\`ts\n${"x".repeat(MAX_QUOTE_LENGTH)}\n\`\`\``);
    expect(defaultQuote(atLimit[0])).toHaveLength(MAX_QUOTE_LENGTH);
    expect(quoteProblem(atLimit, atLimit[0], defaultQuote(atLimit[0]))).toBeNull();
  });

  it("case 6: trailing whitespace counts toward the limit; nothing is trimmed to fit", () => {
    const blocks = splitBlocks(`\`\`\`ts\n${"z".repeat(4000)} \n\`\`\``);
    const exact = defaultQuote(blocks[0]);
    expect(exact).toHaveLength(4001);
    expect(sentQuote(blocks[0], exact)).toBe(exact);
    expect(quoteProblem(blocks, blocks[0], exact)).toBe("too-long");
  });

  it("cases 5 and 6: a body's trailing whitespace is sent as written and Web still places it", () => {
    // Web renders a fence's content without its last newline; everything else in it is kept.
    const code = splitBlocks("Intro.\n\n```ts\nlet pear = 3;  \n\n```\n\nAfter.");
    const codeExact = sentQuote(code[1], defaultQuote(code[1]));
    expect(codeExact).toBe("let pear = 3;  \n");
    expect(anchorText(code)).toBe("Intro.\nlet pear = 3;  \nAfter.");
    expect(quoteProblem(code, code[1], codeExact)).toBeNull();
    const diagram = splitBlocks("```mermaid\ngraph TD\n  A --> B  \n\n```");
    const diagramExact = sentQuote(diagram[0], defaultQuote(diagram[0]));
    expect(diagramExact).toBe("graph TD\n  A --> B  \n");
    expect(anchorText(diagram)).toBe("graph TD\n  A --> B  \n");
    expect(quoteProblem(diagram, diagram[0], diagramExact)).toBeNull();
    // Other quotes still lose surrounding whitespace before they are sent.
    expect(sentQuote(splitBlocks("Do it.")[0], "  Do it. ")).toBe("Do it.");
  });

  it("case 6: the server sends a body untrimmed, and refuses one over 4000 characters before any request", async () => {
    const state = await tempState();
    try {
      vi.resetModules();
      const { postComment } = await import("../server/relay");
      const calls = mockFetch(() => {
        throw new Error("no request expected");
      });
      const send = (quote: string) =>
        postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote, body: "Hi", name: "" });
      await expect(send("x".repeat(4001))).rejects.toThrow(QUOTE_TOO_LONG);
      // Trailing whitespace is part of the quote sent, so it counts: 4000 + 1 is refused, not cut.
      await expect(send(`${"z".repeat(4000)} `)).rejects.toThrow(QUOTE_TOO_LONG);
      expect(calls).toHaveLength(0);
    } finally {
      await state.cleanup();
    }
  });

  it("keeps the fence lines out of the body, and an unclosed fence's last line in", () => {
    expect(fenceBody(splitBlocks("~~~ Mermaid\nx  \n~~~")[0])).toBe("x  ");
    expect(fenceBody(splitBlocks("```\ncode\n\nmore")[0])).toBe("code\n\nmore");
    expect(fenceBody(splitBlocks("```\n```")[0])).toBe("");
  });
});

describe("case 7: paragraph and heading comments are unchanged", () => {
  const blocks = splitBlocks("# Title\n\nDo it. Then **stop** here.\n\n- one\n- two");

  it("lists them as before and never warns about them", () => {
    expect(commentsOn(blocks[1], [{ quote: "Then stop here." }, { quote: "nope" }])).toEqual([
      { quote: "Then stop here." },
    ]);
    expect(commentsOn(blocks[0], [{ quote: "Title" }])).toHaveLength(1);
    // A paragraph quote that repeats is left as it always was: no warning.
    expect(quoteProblem(blocks, blocks[2], "o")).toBeNull();
  });
});

describe("quoteMatchCount", () => {
  it("counts like Review Web: whitespace runs equal, every start, overlaps included", () => {
    expect(quoteMatchCount("a  b\nc", "a b c")).toBe(1);
    expect(quoteMatchCount("aaa", "aa")).toBe(2);
    expect(quoteMatchCount("ab", "a b")).toBe(0);
    expect(quoteMatchCount("x", "")).toBe(0);
    expect(quoteMatchCount("😀 a 😀 a", "😀 a")).toBe(2);
  });
});
