import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { COPY_FAILED, copyShareLink, LINK_COPIED } from "../client/copy-link";
import { SHARE } from "./helpers";

// The toolbar is drawn from plain elements; nothing here needs a native renderer.
vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon" }));

const { Toolbar, ToolButton } = await import("../client/ui");
type Look = Parameters<typeof Toolbar>[0]["look"];
const look = {
  theme: { colors: new Proxy({}, { get: () => "#000000" }) },
  brand: { mono: "monospace", dark: false },
} as unknown as Look;

/** Every ToolButton the toolbar draws, by label. */
function toolButtons(node: ReactNode): Map<string, { onPress?(): void }> {
  const found = new Map<string, { onPress?(): void }>();
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<{ label?: string; onPress?(): void; children?: ReactNode }>;
    if (el.type === ToolButton && el.props.label) found.set(el.props.label, el.props);
    walk(el.props.children);
  };
  walk(node);
  return found;
}

const toast = () => ({ show: vi.fn(), error: vi.fn() });

describe("Copy link in the panel toolbar", () => {
  it("is drawn when the panel gives it a handler, which the button calls", () => {
    const onCopyLink = vi.fn();
    const buttons = toolButtons(Toolbar({ look, crumb: "Reviews", title: "plan.md", onCopyLink }));
    expect([...buttons.keys()]).toContain("Copy link");
    buttons.get("Copy link")?.onPress?.();
    expect(onCopyLink).toHaveBeenCalledTimes(1);
  });

  it("is not drawn without a handler (Home, opening, could not open)", () => {
    const buttons = toolButtons(Toolbar({ look, title: "Spacedock Review", onRefresh: vi.fn() }));
    expect(buttons.has("Refresh")).toBe(true);
    expect(buttons.has("Copy link")).toBe(false);
  });
});

describe("copyShareLink", () => {
  it("copies exactly the share link it is given, once", async () => {
    const copyText = vi.fn(async () => {});
    await copyShareLink(SHARE, copyText, toast());
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledWith("https://review.spacedock.md/r/share_ONE");
  });

  it("says Link copied, and nothing else, when the copy went through", async () => {
    const t = toast();
    await expect(copyShareLink(SHARE, async () => {}, t)).resolves.toBe(true);
    expect(t.show).toHaveBeenCalledWith(LINK_COPIED, { variant: "success" });
    expect(LINK_COPIED).toBe("Link copied");
    expect(t.error).not.toHaveBeenCalled();
  });

  it("shows an error and does not throw when copyText rejects", async () => {
    const t = toast();
    const copyText = vi.fn(() => Promise.reject(new Error("Clipboard denied")));
    await expect(copyShareLink(SHARE, copyText, t)).resolves.toBe(false);
    expect(t.error).toHaveBeenCalledWith(COPY_FAILED);
    expect(t.show).not.toHaveBeenCalled();
  });

  it("does not throw when copyText throws before returning a promise", async () => {
    const t = toast();
    const copyText = vi.fn(() => {
      throw new Error("No clipboard");
    });
    await expect(copyShareLink(SHARE, copyText, t)).resolves.toBe(false);
    expect(t.error).toHaveBeenCalledWith(COPY_FAILED);
  });
});
