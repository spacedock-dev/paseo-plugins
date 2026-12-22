import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { ActivityIndicator } from "react-native";
import { act, create, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { CompassPanel as Demo } from "../design/data";
import type { PanelData } from "../client/types";
import { Panel } from "../client/Panel";
import { states } from "../design/states";
import { words } from "./words";

vi.mock("react-native", () => ({
  ActivityIndicator: () => null, View: "View", Text: "Text", ScrollView: "ScrollView", Pressable: "Pressable", TextInput: "TextInput",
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
function button(accessibilityLabel: string) {
  return view.root.findByProps({ accessibilityLabel, accessibilityRole: "button" }).props;
}
function press(label: string) {
  const control = button(label);
  if (control.disabled || control.accessibilityState.disabled) throw new Error(label + " is disabled");
  act(() => control.onPress());
}
function textStyle(children: string) {
  const style = view.root.findByProps({ children }).props.style;
  return Object.assign({}, ...[style].flat());
}

const disclosures = ["Goal history · 2", "Show technical details", "What is sent"];
// Lucide names available to this panel on the minimum host.
const icons = ["ArrowDown", "Check", "ChevronDown", "ChevronRight", "Copy", "RotateCw", "Sun"];
const levels = [
  ["On track", colors.statusSuccess],
  ["Slightly off course", colors.statusWarning],
  ["Off course", colors.statusDanger],
  ["Way off course", colors.statusDanger],
] as const;

for (const state of Object.keys(words) as (keyof typeof words)[]) {
  it(`The reader sees the approved words in order for ${state} with labelled controls`, () => {
    const root = render(states[state]);
    expect(text()).toBe(words[state].join(" "));
    for (const control of root.findAll(n => ["Pressable", "TextInput"].includes(String(n.type)))) {
      const { accessibilityLabel: label, accessibilityRole, accessibilityState, disabled, onPress } = control.props;
      expect(label.trim()).toBeTruthy();
      if (String(control.type) === "TextInput") continue;
      const enabled = ["Compass isn't installed", "Paseo runs in Docker", "Compass runs elsewhere"].includes(label) ||
        label === "Edit goal" || /^Goal history · \d+$/.test(label) ||
        label === "Show technical details" || label === "What is sent" || (state === "edit" && label === "Cancel");
      expect(accessibilityRole).toBe("button");
      expect(disabled).toBe(!enabled);
      expect(accessibilityState.disabled).toBe(!enabled);
      if (enabled) expect(onPress).toBeTypeOf("function");
      else expect(onPress).toBeUndefined();
    }
    for (const icon of root.findAll(n => String(n.type) === "Icon")) {
      expect(icons).toContain(icon.props.name);
    }
    const meter = root.findAllByProps({ testID: "meter" });
    const level = levels.findIndex(([word]) => words[state].some(section => section.includes(word) && !section.includes("Earlier level:")));
    if (level >= 0) {
      expect(meter[0].props.accessibilityElementsHidden).toBe(true);
      expect(meter[0].props.importantForAccessibility).toBe("no-hide-descendants");
      const [title, color] = levels[level];
      expect(textStyle(state === "ontrack" ? "So far: " + title : title).color).toBe(color);
      const bars = meter[0].findAll(n => n.props.style?.backgroundColor);
      expect(bars.map(bar => bar.props.style.backgroundColor))
        .toEqual([0, 1, 2, 3].map(i => i <= level ? color : colors.surface2));
    } else expect(meter).toHaveLength(0);
  });
}

it("The reader cannot press an inert correction action", () => {
  render(states.off);
  expect(() => press("Copy")).toThrow("Copy is disabled");
});

it.each(disclosures)("The reader hears the expanded state change on opening and closing %s", label => {
  render(states.off);
  expect(button(label).accessibilityState.expanded).toBe(false);
  press(label);
  expect(button(label).accessibilityState.expanded).toBe(true);
  press(label);
  expect(button(label).accessibilityState.expanded).toBe(false);
});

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

it.each([
  { compact: true, fontSize: { sm: 14, base: 16, "2xl": 24 }, expected: [14, 16, 24], top: 14, left: 16 },
  { compact: false, fontSize: undefined, expected: [12, 14, 20], top: 22, left: 17 },
])("The reader sees themed text and panel padding with compact set to $compact", ({ compact, fontSize, expected, top, left }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  act(() => { view = create(createElement(Panel, { data: states.off, theme: { colors, fontSize }, compact })); });
  expect(view.root.findByProps({ provider: "claude" }).props.color).toBe(colors.surface0);
  const check = states.off.session.check;
  if (check.kind !== "result") throw new Error("Expected a check result");
  expect(["Goal", check.why, "Off course"].map(label => textStyle(label).fontSize)).toEqual(expected);
  expect(view.root.findByProps({ testID: "compass-panel" }).props.contentContainerStyle)
    .toMatchObject({ paddingTop: top, paddingLeft: left, paddingRight: 16, paddingBottom: 28 });
});

it.each([
  ["stale", "Out of date", colors.statusWarning],
  ["canttell", "Can't tell", colors.foregroundMuted],
  ["vague", "Goal too vague to check", colors.foregroundMuted],
  ["codex", "Departs from your goal · 1", colors.foreground],
  ["codex-clear", "No departure found in what Compass read", colors.foreground],
] as const)("The reader sees the theme color for the %s headline", (state, title, color) => {
  render(states[state]);
  expect(textStyle(title).color).toBe(color);
});

it.each(["checking", "running", "first-press"] as const)("The reader sees an animated check indicator for %s", state => {
  const root = render(states[state]);
  const indicator = root.findByType(ActivityIndicator);
  expect(indicator.props).toMatchObject({ size: "small", color: colors.foreground });
  expect(indicator.props.animating).not.toBe(false);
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

function switchSession(provider: string, sid: string) {
  const data = { ...states.off, provider, session: { ...states.off.session, sid } };
  act(() => view.update(createElement(Panel, { data, theme: { colors }, compact: false })));
}

it("The reader leaves an unsaved draft behind even when two session keys would run together", () => {
  render({ ...states.off, provider: "abc", session: { ...states.off.session, sid: "123" } });
  press("Edit goal");
  act(() => view.root.findByProps({ accessibilityLabel: "Goal" }).props.onChangeText("private draft"));
  switchSession("abc1", "23");
  expect(view.root.findAllByProps({ accessibilityLabel: "Goal" })).toHaveLength(0);
  expect(text()).toBe(words.off.join(" "));
});

it("The reader starts another session with the previous disclosures closed", () => {
  render(states.off);
  for (const label of disclosures) press(label);
  switchSession(states.off.provider, "another-session");
  for (const label of disclosures) expect(button(label).accessibilityState.expanded).toBe(false);
  expect(text()).toBe(words.off.join(" "));
});

it("The reader sees the departure without correction controls when there is no suggestion", () => {
  const { session } = states.off;
  const check = session.check;
  if (check.kind !== "result" || check.answer !== "stored") throw new Error("Expected a stored departure");
  render({ ...states.off, session: { ...session, check: { ...check, steer: undefined } } });
  expect(text()).toContain("Departs from your goal · 1");
  expect(text()).not.toMatch(/Steer back|Put in composer|Copy/);
  for (const accessibilityLabel of ["Put in composer", "Copy"]) {
    expect(view.root.findAllByProps({ accessibilityLabel })).toHaveLength(0);
  }
});

it("The reader sees Live monitor inside the mockup check card before the level", () => {
  const html = readFileSync(new URL("../design/mockup.html", import.meta.url), "utf8");
  const script = html.split("<script>")[1].split("function goalCard")[0];
  const card = runInNewContext(script + "setScene(); checkCard(SESSIONS[active]);", {
    URLSearchParams, location: { search: "?state=live" }, document: { documentElement: { dataset: {} } },
  });
  expect(card).toMatch(/Is it on track\?[\s\S]*Live monitor[\s\S]*On track/);
});
