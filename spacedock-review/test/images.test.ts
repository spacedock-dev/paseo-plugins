// How the images written in a text block are found and what each one shows, as Review Web's format list
// has it (rows `image` and `image-align`). The fixtures are in fixtures/panel-images.ts.
import { describe, expect, it } from "vitest";
import { alignOf, dataUri, hasImage, imageLabel, imageRows, resolveImage, splitImages } from "../client/images";
import { CHART, EXTERNAL_HOST, EXTERNAL_URL, FIXTURES, PHOTO, UPLOADED } from "./fixtures/panel-images";

const firstBlock = (document: string) => document.trim().split("\n\n")[0];
const shape = (source: string) =>
  splitImages(source).map((part) => (part.kind === "text" ? part.source : { alt: part.alt, src: part.src, align: part.align }));

describe("C1: an uploaded image is found by its written path", () => {
  it("matches a PNG and a JPEG whose uri equals the path, and gives their bytes as a data address", () => {
    expect(resolveImage("images/chart.png", UPLOADED)).toEqual({ kind: "uploaded", image: CHART });
    expect(resolveImage("images/photo.jpg", UPLOADED)).toEqual({ kind: "uploaded", image: PHOTO });
    expect(dataUri(CHART)).toBe(`data:image/png;base64,${CHART.bytes}`);
    expect(dataUri(PHOTO)).toBe(`data:image/jpeg;base64,${PHOTO.bytes}`);
  });

  it("only an equal path matches", () => {
    for (const src of ["./images/chart.png", "images/Chart.png", "chart.png", "/images/chart.png"]) {
      expect(resolveImage(src, UPLOADED)).toEqual({ kind: "other" });
    }
  });

  it("reads a path in angle brackets, and one with escaped characters", () => {
    expect(shape("![a](<images/my chart.png>)")).toEqual([{ alt: "a", src: "images/my chart.png", align: null }]);
    expect(shape("![a](images/chart\\_1.png)")).toEqual([{ alt: "a", src: "images/chart_1.png", align: null }]);
    expect(shape("![a](images/chart(1).png)")).toEqual([{ alt: "a", src: "images/chart(1).png", align: null }]);
  });
});

describe("C2: an image in the line of text keeps its place", () => {
  it("splits the paragraph into the text before, the image and the text after, Markdown left as written", () => {
    expect(shape(firstBlock(FIXTURES.c2))).toEqual([
      "Sales rose in **March**",
      { alt: "Weekly chart", src: "images/chart.png", align: null },
      "and then held, see the [notes](https://notes.example.test).",
    ]);
  });

  it("leaves a block with no image as one text part, untouched", () => {
    const source = "A [link](https://notes.example.test) and an exclamation!\n[not an image](x.png)";
    expect(splitImages(source)).toEqual([{ kind: "text", source }]);
    expect(hasImage(source)).toBe(false);
  });

  it("an image inside a code span, or with its mark escaped, is text", () => {
    for (const source of ["Write `![alt](p.png)` for an image.", "Write ``![alt](p.png) ` `` so.", "Not \\![alt](p.png) one."]) {
      expect(hasImage(source)).toBe(false);
    }
    expect(shape("`code` ![a](p.png)")).toEqual(["`code`", { alt: "a", src: "p.png", align: null }]);
  });

  it("an image that is a link's whole text is the image alone", () => {
    expect(shape("See [![Weekly chart](images/chart.png)](https://notes.example.test) here.")).toEqual([
      "See",
      { alt: "Weekly chart", src: "images/chart.png", align: null },
      "here.",
    ]);
  });

  it("shows the alt text without its Markdown marks", () => {
    expect(shape("![The **weekly** `chart`](images/chart.png)")).toEqual([
      { alt: "The weekly chart", src: "images/chart.png", align: null },
    ]);
  });

  it("an image in a list item leaves no line holding only the list mark", () => {
    expect(shape("- one\n- ![a](p.png)\n- three")).toEqual(["- one", { alt: "a", src: "p.png", align: null }, "- three"]);
  });
});

describe("C3: a title of center, right or left aligns the image on its own line", () => {
  it("reads the word in any letter case, with spaces around it", () => {
    for (const [title, align] of [
      ["center", "center"],
      [" Center ", "center"],
      ["RIGHT", "right"],
      ["\tleft  ", "left"],
    ] as const) {
      expect(alignOf(title)).toBe(align);
    }
  });

  it("any other title, or none, aligns nothing", () => {
    for (const title of ["Figure 1", "centre", "center right", "middle", "", null]) expect(alignOf(title)).toBeNull();
  });

  it("gives each aligned image a row of its own and keeps the others in the line of text", () => {
    const rows = imageRows(splitImages(firstBlock(FIXTURES.c3)));
    expect(rows.map((row) => (row.kind === "text" ? row.source : row.kind === "aligned" ? [row.align, row.image.src] : row.images.map((i) => i.src)))).toEqual([
      "Intro",
      ["center", "images/chart.png"],
      "middle",
      ["right", "images/photo.jpg"],
      "more",
      ["left", "images/tall.png"],
      "then",
      ["images/chart.png"],
      "and",
      ["images/photo.jpg"],
      "end.",
    ]);
  });

  it("images next to each other in the line of text share a row; an aligned one between them does not", () => {
    const rows = imageRows(splitImages('![a](a.png) ![b](b.png) ![c](c.png "center") ![d](d.png)'));
    expect(rows.map((row) => row.kind)).toEqual(["inline", "aligned", "inline"]);
    expect(rows[0]).toMatchObject({ images: [{ src: "a.png" }, { src: "b.png" }] });
  });
});

describe("C5: an https image on another site", () => {
  it("is named by its host", () => {
    expect(resolveImage(EXTERNAL_URL, UPLOADED)).toEqual({ kind: "external", url: EXTERNAL_URL, host: EXTERNAL_HOST });
    expect(resolveImage("HTTPS://Pictures.Example.test:8443/a.png", [])).toMatchObject({ kind: "external", host: "pictures.example.test:8443" });
  });

  it("an uploaded image written at an https path is still the uploaded one", () => {
    const image = { ...CHART, uri: EXTERNAL_URL };
    expect(resolveImage(EXTERNAL_URL, [image])).toEqual({ kind: "uploaded", image });
  });
});

describe("C6: any other image is a labelled box", () => {
  it("a path that was not uploaded, http:, data: and other schemes are not drawn", () => {
    for (const part of splitImages(firstBlock(FIXTURES.c6))) {
      expect(part.kind).toBe("image");
      if (part.kind === "image") expect(resolveImage(part.src, UPLOADED)).toEqual({ kind: "other" });
    }
    for (const src of ["https://", "//pictures.example.test/a.png", "javascript:alert(1)", "file:///a.png", ""]) {
      expect(resolveImage(src, UPLOADED)).toEqual({ kind: "other" });
    }
  });

  it('reads "image · alt", and "image" with no alt', () => {
    expect(imageLabel("Missing")).toBe("image · Missing");
    expect(imageLabel("")).toBe("image");
  });
});

describe("C7: a paragraph of only images has no text part", () => {
  it("drops the spaces and line breaks between the images", () => {
    const parts = splitImages(firstBlock(FIXTURES.c7));
    expect(parts.map((part) => part.kind)).toEqual(["image", "image", "image"]);
    expect(imageRows(parts).map((row) => row.kind)).toEqual(["inline"]);
  });
});

describe("text after an image on its line stays text", () => {
  it("escapes a leading list, heading, numbered or quote mark, so it is not a block of its own", () => {
    expect(shape("Figure ![chart](c.png) - growth by month")).toEqual([
      "Figure",
      { alt: "chart", src: "c.png", align: null },
      "\\- growth by month",
    ]);
    expect(shape("![icon](i.png) # of users: 40")).toEqual([{ alt: "icon", src: "i.png", align: null }, "\\# of users: 40"]);
    expect(shape("Step ![i](i.png) 2. then save")).toEqual(["Step", { alt: "i", src: "i.png", align: null }, "2\\. then save"]);
    expect(shape("Was ![a](a.png) > than before")).toEqual(["Was", { alt: "a", src: "a.png", align: null }, "\\> than before"]);
  });

  it("leaves emphasis, and a run on a line of its own, as written", () => {
    expect(shape("![a](a.png) *growth* by 2.5")).toEqual([{ alt: "a", src: "a.png", align: null }, "*growth* by 2.5"]);
    expect(shape("- one\n- ![a](p.png)\n- three")).toEqual(["- one", { alt: "a", src: "p.png", align: null }, "- three"]);
  });
});

describe("a long hostile paragraph splits quickly", () => {
  const hostile = (unit: string) => unit.repeat(Math.ceil(100_000 / unit.length));

  it.each(["![", "![a](x", "![a](b (", "![a](<x", "[![a](b)](c("])("100 KB of %j splits in well under 200 ms", (unit) => {
    const source = hostile(unit);
    const started = performance.now();
    const parts = splitImages(source);
    expect(performance.now() - started).toBeLessThan(200);
    expect(parts.length).toBeGreaterThan(0);
  });

  it("splits a block once and gives the same parts on every render after", () => {
    const source = "Cached ![a](a.png) block";
    expect(splitImages(source)).toBe(splitImages(source));
  });
});
