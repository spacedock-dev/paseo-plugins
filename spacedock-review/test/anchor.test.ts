import { describe, expect, it, vi } from "vitest";
import {
  anchorText,
  commentsByBlock,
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
import { enterAnswer, json, mockFetch, roomCookie, SHARE, tempState } from "./helpers";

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
    expect(commentsOn(blocks, blocks[0], comments)).toEqual(comments.slice(0, 2));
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
    expect(commentsOn(blocks, diagram, [mine, fromWeb])).toEqual([mine, fromWeb]);
    expect(blocks.filter((b) => b !== diagram && commentsOn(blocks, b, [mine]).length > 0)).toEqual([]);
    // A part of the source that occurs once in the document lists under the diagram too (review F5);
    // "B" alone occurs many times, so it lists nowhere as a diagram comment.
    expect(commentsOn(blocks, diagram, [{ quote: "graph TD" }])).toHaveLength(1);
    expect(commentsOn(blocks, diagram, [{ quote: "B" }])).toEqual([]);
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
    expect(commentsOn(blocks, block, [{ quote: code }])).toHaveLength(1);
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
    expect(commentsOn(blocks, blocks[1], [{ quote: "Then stop here." }, { quote: "nope" }])).toEqual([
      { quote: "Then stop here." },
    ]);
    expect(commentsOn(blocks, blocks[0], [{ quote: "Title" }])).toHaveLength(1);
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

describe("review round 1", () => {
  it("F1: a row has the header's number of cells, extra ones dropped and missing ones empty", () => {
    const md = "| H1 | H2 |\n|---|---|\n| A | B | C |\n| D |";
    const blocks = splitBlocks(md);
    expect(tableRows(blocks[0])).toEqual(["H1 H2", "A B", "D "]);
    expect(anchorText(blocks)).toBe("H1 H2\nA B\nD ");
    expect(rowQuote(blocks, blocks[0], 1)).toEqual({ exact: "A B", placed: true });
    expect(rowQuote(blocks, blocks[0], 2)).toEqual({ exact: "D", placed: true });
  });

  it("F2: widening the last of 500 identical rows scans the document once", () => {
    const md = `| Q | A |\n|---|---|\n${"| x | y |\n".repeat(500)}`;
    // Warm up on a copy first, so the timing below measures the work and not the first compile.
    const warm = splitBlocks(md);
    rowQuote(warm, warm[0], 500);
    const blocks = splitBlocks(md);
    const started = performance.now();
    const quote = rowQuote(blocks, blocks[0], 500);
    const took = performance.now() - started;
    expect(quote.placed).toBe(true);
    // All 500 rows together occur once, so the header is not needed.
    expect(quote.exact).toBe(Array(500).fill("x y").join("\n"));
    expect(quoteMatchCount(anchorText(blocks), quote.exact)).toBe(1);
    // It took about 310 ms before; scanning once it takes a few (about 5 ms here, parsing included).
    expect(took).toBeLessThan(100);
  });

  it("F3: entities in headings and paragraphs count as Web shows them; their quotes stay as before", () => {
    const md = "# &copy;\n\n| A |\n|---|\n| © |";
    const blocks = splitBlocks(md);
    expect(anchorText(blocks)).toBe("©\nA\n©");
    expect(rowQuote(blocks, blocks[1], 1)).toEqual({ exact: "A\n©", placed: true });
    expect(defaultQuote(blocks[0])).toBe("&copy;");
    expect(anchorText(splitBlocks("Fish &amp; chips, \\*not\\* `&amp;`."))).toBe("Fish & chips, *not* &amp;.");
  });

  it("F4: an unclosed fence keeps its last line and its trailing spaces", () => {
    expect(fenceBody(splitBlocks("```\ncode\n~~~")[0])).toBe("code\n~~~");
    expect(fenceBody(splitBlocks("```\ncode  ")[0])).toBe("code  ");
    expect(fenceBody(splitBlocks("```\ncode  \n")[0])).toBe("code  ");
    // A fence line with an info string, or a shorter one, does not close it.
    expect(fenceBody(splitBlocks("````\n```ts\n```\nx")[0])).toBe("```ts\n```\nx");
    expect(splitBlocks("```\na\n```  \nafter").map((b) => b.kind)).toEqual(["code", "text"]);
  });

  it("F5: a part of a code block that occurs once is listed under that block", () => {
    const blocks = splitBlocks("Intro.\n\n```ts\nlet pear = 3;\nlet fig = 4;\n```\n\nlet pear = 3; again");
    const part = { quote: " let fig = 4; " };
    const twice = { quote: "let pear = 3;" };
    const listed = commentsByBlock(blocks, [part, twice]);
    expect(listed.get(blocks[1].key)).toEqual([part]);
    expect(listed.get(blocks[2].key)).toEqual([twice]);
  });

  it("F6: block text is worked out once per block, and comments once per list", () => {
    const blocks = splitBlocks("| a | b |\n|---|---|\n| c | d |");
    expect(tableRows(blocks[0])).toBe(tableRows(blocks[0]));
    const comments = Array.from({ length: 200 }, (_, i) => ({ quote: i % 2 ? "c d" : "zzz" }));
    const listed = commentsByBlock(blocks, comments);
    expect(listed.get(blocks[0].key)).toHaveLength(100);
  });

  it("F7: decoded text and private-use characters never read as a code-span placeholder", () => {
    expect(inlineText("&#xE000;0&#xE001; and `c`")).toBe("\ue0000\ue001 and c");
    expect(inlineText("\ue0000\ue001 `c`")).toBe("\ue0000\ue001 c");
    expect(inlineText("`\ue0000\ue001` \\&copy;")).toBe("\ue0000\ue001 &copy;");
  });
});

describe("review round 2", () => {
  it("F5: a saved exact is matched as saved, so its trailing space can place it inside a fence", () => {
    const blocks = splitBlocks("A reddish sky.\n\n```\nfig red blue\n```");
    const comment = { quote: "red " };
    // "red" alone is also in "reddish"; "red " occurs once, inside the fence.
    expect(quoteMatchCount(anchorText(blocks), "red")).toBe(2);
    expect(quoteMatchCount(anchorText(blocks), "red ")).toBe(1);
    const listed = commentsByBlock(blocks, [comment]);
    expect(listed.get(blocks[1].key)).toEqual([comment]);
    // Web places it in the fence only, so the paragraph with "reddish" does not list it.
    expect(listed.get(blocks[0].key)).toEqual([]);
    // A trailing space at the very end of the fence matches the line break after it, still inside.
    const end = { quote: "blue " };
    const after = splitBlocks("```\nfig red blue\n```\n\nNext.");
    expect(commentsByBlock(after, [end]).get(after[0].key)).toEqual([end]);
  });

  it("N1: an empty row is quoted as the rows above and the line break that ends them, and sent so", async () => {
    const md = "| H |\n|---|\n| a |\n|  |\n| b |";
    const blocks = splitBlocks(md);
    expect(tableRows(blocks[0])).toEqual(["H", "a", "", "b"]);
    // Web's text has no line for the empty row.
    expect(anchorText(blocks)).toBe("H\na\n\nb");
    const quote = rowQuote(blocks, blocks[0], 2);
    expect(quote).toEqual({ exact: "a\n", placed: true });
    expect(webMatches("H\na\nb", quote.exact)).toHaveLength(1);
    // The panel sends a table quote as it is, so the boundary survives.
    const exact = sentQuote(blocks[0], quote.exact);
    expect(exact).toBe("a\n");
    expect(quoteProblem(blocks, blocks[0], exact)).toBeNull();
    const state = await tempState();
    try {
      vi.resetModules();
      const { postComment } = await import("../server/relay");
      const calls = mockFetch((call) =>
        (call.body as { action?: string }).action === "enter"
          ? json(enterAnswer(), { cookies: [roomCookie("c")] })
          : json({ resultId: "result:1" }),
      );
      await postComment({ shareUrl: SHARE, briefingId: "briefing:abc123", quote: exact, body: "Why empty?", name: "" });
      const annotation = JSON.parse((calls[1].body as { review: string }).review);
      expect(annotation.selectors).toEqual([{ type: "TextQuoteSelector", exact: "a\n" }]);
    } finally {
      await state.cleanup();
    }
  });

  it("N1: an empty row with nothing unique above it is not placed", () => {
    const blocks = splitBlocks("| H |\n|---|\n| a |\n|  |\n\n| H |\n|---|\n| a |\n|  |");
    expect(rowQuote(blocks, blocks[0], 2)).toEqual({ exact: "", placed: false });
  });
});

describe("a comment placed in a table is not also listed under a fence", () => {
  // The table's empty row is quoted as the row above and its line break, "a\n". Web finds that once,
  // in the table; a fence whose whole body is "a" does not hold it.
  const table = "|h|\n|-|\n|a|\n||";
  const listing = (md: string) => {
    const blocks = splitBlocks(md);
    const quote = rowQuote(blocks, blocks[0], 2);
    const comment = { quote: quote.exact };
    const listed = commentsByBlock(blocks, [comment]);
    return { blocks, quote, comment, listed };
  };

  it.each([
    ["a closed code fence", "\n\n```\na\n```"],
    ["an unclosed code fence", "\n\n```\na"],
    ["a diagram", "\n\n```mermaid\na\n```"],
  ])("a table quote equal to the body of %s is listed under the table only", (_, rest) => {
    const { blocks, quote, comment, listed } = listing(table + rest);
    expect(quote).toEqual({ exact: "a\n", placed: true });
    // Web's text: "a" and a line break occur once, in the table, before the fence's "a".
    expect(anchorText(blocks)).toBe("h\na\na");
    expect(listed.get(blocks[0].key)).toEqual([comment]);
    expect(listed.get(blocks[1].key)).toEqual([]);
  });

  it("a fence that holds the row's text widens the quote, still listed under the table only", () => {
    const { blocks, quote, comment, listed } = listing(table + "\n\n```\na\n\n```");
    expect(quote).toEqual({ exact: "h\na\n", placed: true });
    expect(listed.get(blocks[0].key)).toEqual([comment]);
    expect(listed.get(blocks[1].key)).toEqual([]);
  });

  it("a paragraph after the table changes nothing", () => {
    const { blocks, quote, comment, listed } = listing(table + "\n\np");
    expect(quote).toEqual({ exact: "a\n", placed: true });
    expect(listed.get(blocks[0].key)).toEqual([comment]);
    expect(listed.get(blocks[1].key)).toEqual([]);
  });

  it.each([
    ["a closed code fence", "```\na\n```", "a\nb"],
    ["an unclosed code fence", "```\na", "a\n\nb"],
    ["a diagram", "```mermaid\na\n```", "a\nb"],
  ])("a quote of %s that ends in the line break after it is listed under it", (_, fence, web) => {
    const blocks = splitBlocks(fence + "\n\nb");
    const comment = { quote: "a\n" };
    // In a closed fence, the quote's line break is the one between the blocks.
    expect(anchorText(blocks)).toBe(web);
    expect(quoteMatchCount(anchorText(blocks), comment.quote)).toBe(1);
    const listed = commentsByBlock(blocks, [comment]);
    expect(listed.get(blocks[0].key)).toEqual([comment]);
    expect(blocks.slice(1).every((block) => listed.get(block.key)?.length === 0)).toBe(true);
  });

  it("a whole fence body that occurs twice is still listed under the fence", () => {
    const blocks = splitBlocks("x = 1\n\n```\nx = 1\n```");
    const comment = { quote: "x = 1" };
    expect(quoteMatchCount(anchorText(blocks), comment.quote)).toBe(2);
    expect(commentsByBlock(blocks, [comment]).get(blocks[1].key)).toEqual([comment]);
  });
});
