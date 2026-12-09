import { describe, expect, it } from "vitest";
import { defaultQuote, type DocBlock, fenceBody, plainText, quoteIsWholeBlock, splitBlocks } from "../client/blocks";

describe("splitBlocks", () => {
  it("splits headings, paragraphs and lists and tracks the heading above", () => {
    const blocks = splitBlocks(
      "# Title\nIntro line one\nline two\n\n## Steps\n- one\n- two\n\n\n\nAfter the list.",
    );
    expect(blocks.map((b) => [b.key, b.kind, b.heading, b.source])).toEqual([
      ["b0", "heading", "Title", "# Title"],
      ["b1", "text", "Title", "Intro line one\nline two"],
      ["b2", "heading", "Steps", "## Steps"],
      ["b3", "text", "Steps", "- one\n- two"],
      ["b4", "text", "Steps", "After the list."],
    ]);
  });

  it("keeps a fence whole, blank lines and headings inside it included", () => {
    const md = "Before\n```ts\nconst a = 1;\n\n# not a heading\n```\nAfter";
    const blocks = splitBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(["text", "code", "text"]);
    expect(blocks[1].source).toBe("```ts\nconst a = 1;\n\n# not a heading\n```");
    expect(blocks[1].heading).toBeNull();
  });

  it("recognises mermaid fences with ``` and ~~~, case-insensitively", () => {
    const blocks = splitBlocks("## Flow\n```mermaid\ngraph TD\nA-->B\n```\n~~~ Mermaid\nx\n~~~");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "mermaid", "mermaid"]);
    expect(blocks[1].heading).toBe("Flow");
  });

  it("closes a fence only with a matching marker", () => {
    const blocks = splitBlocks("````\n```\ninner\n```\n````\ntail");
    expect(blocks.map((b) => b.kind)).toEqual(["code", "text"]);
    expect(blocks[0].source.split("\n")).toHaveLength(5);
  });

  it("keeps an unclosed fence to the end", () => {
    const blocks = splitBlocks("```\ncode\n\nmore");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("code");
  });

  it("normalises CRLF and ignores empty input", () => {
    expect(splitBlocks("a\r\nb\r\n\r\nc").map((b) => b.source)).toEqual(["a\nb", "c"]);
    expect(splitBlocks("")).toEqual([]);
    expect(splitBlocks("\n\n  \n")).toEqual([]);
  });

  it("needs a space after # for a heading", () => {
    expect(splitBlocks("#hashtag")[0].kind).toBe("text");
  });
});

describe("plainText", () => {
  it("strips inline markdown", () => {
    expect(plainText("## A **bold** _move_ with `code` and [a link](http://x) ![pic](p.png)")).toBe(
      "A bold move with code and a link pic",
    );
  });

  it("strips list markers, task boxes and quotes", () => {
    expect(plainText("- [x] done\n2. second\n> quoted")).toBe("done\nsecond\nquoted");
  });

  it("flattens tables", () => {
    // Cells become words; the separator row goes. Lines keep the space a removed edge pipe leaves.
    expect(plainText("| a | b |\n|---|---|\n| 1 | 2 |").split("\n").map((l) => l.trim())).toEqual(["a b", "1 2"]);
  });
});

describe("defaultQuote", () => {
  const block = (source: string, kind: DocBlock["kind"] = "text", heading: string | null = "Head"): DocBlock => ({
    key: "b0",
    source,
    kind,
    heading,
  });

  it("cuts at the first sentence of at least 20 characters", () => {
    expect(defaultQuote(block("Short. This is the rest of a longer sentence. And more."))).toBe(
      "Short. This is the rest of a longer sentence.",
    );
    expect(defaultQuote(block("A first sentence long enough! Second."))).toBe("A first sentence long enough!");
  });

  it("uses only the first line and caps at 160 characters", () => {
    expect(defaultQuote(block("first line without end\nsecond line."))).toBe("first line without end");
    expect(defaultQuote(block("x".repeat(300)))).toHaveLength(160);
  });

  it("quotes visible text, not markdown", () => {
    expect(defaultQuote(block("**Bold** words in a sentence here."))).toBe("Bold words in a sentence here.");
  });

  it("quotes the whole body of mermaid and code blocks, as Review Web does", () => {
    expect(defaultQuote(splitBlocks("## Flow\n```mermaid\ngraph TD\nA-->B\n```")[1])).toBe("graph TD\nA-->B");
    expect(defaultQuote(splitBlocks("```\ncode\n```")[0])).toBe("code");
    expect(defaultQuote({ ...block("```\ncode\n```", "code", null), closed: true })).toBe("code");
  });

  it("quotes a heading block's own text", () => {
    expect(defaultQuote(block("## Steps", "heading", "Steps"))).toBe("Steps");
  });
});

describe("quoteIsWholeBlock", () => {
  it("is true for a one-sentence paragraph whose comment quotes all of it", () => {
    const [block] = splitBlocks("The whole sentence is   the passage.");
    expect(quoteIsWholeBlock(block, defaultQuote(block))).toBe(true);
    expect(quoteIsWholeBlock(block, "The whole sentence is\nthe passage.")).toBe(true);
  });

  it("is false when the quote is one sentence of a longer paragraph", () => {
    const [block] = splitBlocks("The first sentence is here. The second one follows it.");
    expect(quoteIsWholeBlock(block, defaultQuote(block))).toBe(false);
    expect(quoteIsWholeBlock(block, "The second one follows it.")).toBe(false);
  });

  it("always keeps a table's quote", () => {
    const [block] = splitBlocks("| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |");
    expect(block.kind).toBe("table");
    expect(quoteIsWholeBlock(block, "alpha 1")).toBe(false);
    expect(quoteIsWholeBlock(block, "Name Value")).toBe(false);
    const [linked] = splitBlocks("| [Overview](two words) |\n| --- |");
    expect(linked.kind).toBe("table");
    expect(quoteIsWholeBlock(linked, "Overview")).toBe(false);
  });

  it("compares a code or diagram body exactly, keeping its spaces and line breaks", () => {
    const [code] = splitBlocks('```py\nprint("a b")\n```');
    expect(quoteIsWholeBlock(code, 'print("a b")')).toBe(true);
    expect(quoteIsWholeBlock(code, 'print("a  b")')).toBe(false);
    const [diagram] = splitBlocks("```mermaid\ngraph TD\n  A-->B\n```");
    expect(quoteIsWholeBlock(diagram, "graph TD\n  A-->B")).toBe(true);
    expect(quoteIsWholeBlock(diagram, "graph TD\n A-->B")).toBe(false);
    expect(quoteIsWholeBlock(diagram, "graph TD A-->B")).toBe(false);
  });

  it("hides a fence's quote only when the fence is certain", () => {
    const [valid] = splitBlocks("```sh\nnpm test\n```");
    expect(quoteIsWholeBlock(valid, fenceBody(valid))).toBe(true);
    const [odd] = splitBlocks("```lang`x\nOverview");
    expect(quoteIsWholeBlock(odd, "Overview")).toBe(false);
    const [unclosed] = splitBlocks("```sh\nnpm test");
    expect(unclosed.kind).toBe("code");
    expect(quoteIsWholeBlock(unclosed, fenceBody(unclosed))).toBe(false);
  });

  it("does not trim a code body's blank lines before comparing", () => {
    const [code] = splitBlocks("```sh\n\nrun()\n\n```");
    expect(code.kind).toBe("code");
    expect(fenceBody(code)).toBe("\nrun()\n");
    expect(quoteIsWholeBlock(code, fenceBody(code))).toBe(true);
    expect(quoteIsWholeBlock(code, "run()")).toBe(false);
    expect(quoteIsWholeBlock(code, "run()\n")).toBe(false);
  });

  it("hides a plain heading's quote only", () => {
    const [plain] = splitBlocks("# Plain heading");
    expect(plain.kind).toBe("heading");
    expect(quoteIsWholeBlock(plain, "Plain heading")).toBe(true);
    const [link] = splitBlocks("# [Overview](two words)");
    expect(quoteIsWholeBlock(link, "Overview")).toBe(false);
    const [entities] = splitBlocks("# R&D &amp; QA");
    expect(quoteIsWholeBlock(entities, defaultQuote(entities))).toBe(false);
  });

  it("keeps the quote on a Setext heading", () => {
    for (const md of ["Overview\n========", "Overview\n--------", "First line\nSecond line\n===", "First line\nSecond line\n---"]) {
      const [block] = splitBlocks(md);
      expect(quoteIsWholeBlock(block, defaultQuote(block)), md).toBe(false);
    }
    const [twoLines] = splitBlocks("First line\nSecond line\n---");
    expect(quoteIsWholeBlock(twoLines, "First line")).toBe(false);
  });

  it("keeps a quote when the last line is a code span of = signs", () => {
    const [block] = splitBlocks("Overview\n`===`");
    expect(quoteIsWholeBlock(block, "Overview")).toBe(false);
  });

  it("keeps the quote when a line-start mark may be visible text", () => {
    const [digits] = splitBlocks("1234567890. Overview");
    expect(quoteIsWholeBlock(digits, "Overview")).toBe(false);
    const [later] = splitBlocks("Overview\n2. 2.");
    expect(quoteIsWholeBlock(later, "Overview 2.")).toBe(false);
  });

  it("keeps the quote on a list item quoted whole", () => {
    const [item] = splitBlocks("- one sentence.");
    expect(quoteIsWholeBlock(item, "one sentence.")).toBe(false);
  });

  it("hides a plain soft-wrapped paragraph quoted whole", () => {
    const [wrapped] = splitBlocks("A paragraph that wraps\nonto a second line.");
    expect(quoteIsWholeBlock(wrapped, "A paragraph that wraps onto a second line.")).toBe(true);
  });

  it("keeps the quote on a paragraph with any Markdown character", () => {
    const [bold] = splitBlocks("**Bold** words.");
    expect(quoteIsWholeBlock(bold, "Bold words.")).toBe(false);
    const [codeSpan] = splitBlocks("`*Overview*`");
    expect(quoteIsWholeBlock(codeSpan, "Overview")).toBe(false);
    const [link] = splitBlocks("[Overview](two words)");
    expect(quoteIsWholeBlock(link, "Overview")).toBe(false);
  });

  it("is false with no quote", () => {
    const [block] = splitBlocks("Some text.");
    expect(quoteIsWholeBlock(block, null)).toBe(false);
    expect(quoteIsWholeBlock(block, "")).toBe(false);
  });
});
