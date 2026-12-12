import { createElement } from "react";
import { act, create, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { CompassPanel as Demo } from "../design/data";
import type { PanelData } from "../client/types";
import { Panel } from "../client/Panel";
import { states } from "../design/states";
import { words } from "./words";

vi.mock("react-native", () => ({
  View: "View", Text: "Text", ScrollView: "ScrollView", Pressable: "Pressable", TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ProviderIcon: "ProviderIcon" }));

const colors = {
  surface0: "background", surface1: "card", surface2: "empty", border: "border",
  foreground: "ink", foregroundMuted: "muted", accent: "accent", accentForeground: "contrast",
  statusSuccess: "success", statusWarning: "warning", statusDanger: "danger",
};
let view: ReactTestRenderer;
afterEach(() => {
  if (view) act(() => view.unmount());
});

function render(data: PanelData) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  act(() => { view = create(createElement(Panel, { data, theme: { colors }, compact: false })); });
  return view.root;
}

function visible(node: ReactTestRendererJSON | string): string {
  if (typeof node === "string") return node;
  return (node.children ?? []).map(visible).join(node.type === "Text" ? "" : " ");
}
function text() {
  return visible(view.toJSON() as ReactTestRendererJSON).replace(/\s+/g, " ").trim();
}
function press(accessibilityLabel: string) {
  act(() => view.root.findByProps({ accessibilityLabel, accessibilityRole: "button" }).props.onPress());
}

for (const state of Object.keys(words) as (keyof typeof words)[]) {
  it(`The reader sees the approved words in order for ${state} with labelled controls`, () => {
    const root = render(states[state]);
    expect(text()).toBe(words[state].join(" "));
    for (const control of root.findAll(n => ["Pressable", "TextInput"].includes(String(n.type)))) {
      expect(control.props.accessibilityLabel).toBeTruthy();
      if (!control.props.onPress && String(control.type) === "Pressable") expect(control.props.disabled).toBe(true);
    }
    const meter = root.findAllByProps({ testID: "meter" });
    const level = ["On track", "Slightly off course", "Off course", "Way off course"]
      .findIndex(word => words[state].some(section => section.includes(word)));
    if (level >= 0) {
      expect(meter[0].props.accessibilityElementsHidden).toBe(true);
      expect(meter[0].props.importantForAccessibility).toBe("no-hide-descendants");
      expect(meter[0].children).toHaveLength(4);
      expect(meter[0].findAll(n => n.props.style?.backgroundColor === "empty")).toHaveLength(3 - level);
    } else expect(meter).toHaveLength(0);
  });
}

it("The reader can open history, edit locally and cancel without changing the saved goal", () => {
  render(states.off);
  press("Goal history · 2");
  expect(text()).toBe(words.history.join(" "));
  press("Edit goal");
  expect(text()).toBe(words.edit.join(" "));
  const input = view.root.findByProps({ accessibilityLabel: "Goal" });
  expect(input.props.value).toContain("Rebuild the checkout");
  act(() => input.props.onChangeText("another goal"));
  expect(input.props.value).toBe("another goal");
  press("Cancel");
  expect(text()).toContain("Rebuild the checkout");
  expect(text()).not.toContain("another goal");
});

it("The reader can compare their retained edit with the newer saved goal", () => {
  render(states.conflict);
  expect(view.root.findByProps({ accessibilityLabel: "Your edit" }).props.value)
    .toBe("Add postcode validation for Canada. Keep the payment API unchanged.");
});

it("The reader can reveal and hide Codex details and the selected route's disclosure", () => {
  render(states.codex);
  press("Show technical details");
  expect(text()).toContain("Compass gives no level for Codex sessions.");
  expect(text()).toContain("gpt-5.6-luna");
  press("Show technical details");
  press("What is sent");
  expect(text()).toContain("through your Codex CLI");
  press("What is sent");
  expect(text()).toBe(words.codex.join(" "));
});

it.each(["unknown", "store-unavailable", "run-disabled", "daily-cap", "binding"] as const)(
  "The reader sees only known technical facts for %s", state => {
    render(states[state]);
    press("Show technical details");
    expect(text().includes("Daily checks")).toBe(["daily-cap", "binding"].includes(state));
    if (state === "daily-cap") expect(text()).toContain("0 of 100 left");
    if (state === "binding") expect(text()).toContain("eight-character identity prefix");
    if (state === "unknown") expect(text()).not.toMatch(/Entries read|Prompt size/);
  },
);

it("The reader gets a readable provider icon and scaled headings on a compact host", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const theme = { colors, fontSize: { sm: 14, base: 16, "2xl": 24 } };
  act(() => { view = create(createElement(Panel, { data: states.off, theme, compact: true })); });
  expect(view.root.findByProps({ provider: "claude" }).props.color).toBe(colors.surface0);
  expect(view.root.findByProps({ children: "Off course" }).props.style[0].fontSize).toBe(24);
});

it("The reader can see a check when Compass has no activity list", () => {
  render({ ...states.off, session: { ...states.off.session, activity: undefined } });
  expect(text()).toContain("Off course");
  expect(text()).not.toContain("What happened");
});

it.each([[0, 0], [-1, 0], [2.5, 1], [2, -1], [2, 0.5], [2, Number.MAX_SAFE_INTEGER + 1]])(
  "The reader sees no invented daily balance for limit %s and use %s", (limit, used) => {
    render({ ...states.off, session: { ...states.off.session, reading: { limit, used } } });
    press("Show technical details");
    expect(text()).not.toContain("Daily checks");
  },
);

it("The reader never sees a negative number of checks left", () => {
  render({ ...states.off, session: { ...states.off.session, reading: { limit: 1, used: 2 } } });
  press("Show technical details");
  expect(text()).toContain("0 of 1 left");
});

it("The reader sees no level for Codex even if the response includes one", () => {
  render({ ...states.codex, session: { ...states.codex.session, check: states.off.session.check } });
  expect(text()).toBe(words.codex.join(" "));
  expect(view.root.findAllByProps({ testID: "meter" })).toHaveLength(0);
});

it("The reader sees only named examples and a fresh panel on each selection", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const props = { theme: { colors }, layout: { compact: true, platform: "web" } } as PluginWorkspacePanelProps;
  act(() => { view = create(createElement(Demo, props)); });
  const choose = (id: string) => act(() => view.root.findByProps({ testID: "example-picker" }).props.onChangeText(id));
  press("Edit goal");
  choose("constructor");
  expect(text()).toBe(words.edit.join(" "));
  choose("unchecked");
  expect(text()).toBe(words.unchecked.join(" "));
});
