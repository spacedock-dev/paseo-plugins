import type { PluginClientContext } from "@getpaseo/plugin/client";
import { expect, it, vi } from "vitest";
import contribute from "../index.client";

vi.mock("react-native", () => ({ View: "View", Text: "Text" }));

it("shows the disconnected message in Explorer using Paseo's theme and removes the panel on cleanup", () => {
  const remove = vi.fn();
  const addWorkspacePanel = vi.fn().mockReturnValue(remove);
  const cleanup = contribute({ addWorkspacePanel } as unknown as PluginClientContext);

  expect(addWorkspacePanel).toHaveBeenCalledOnce();
  const [panel] = addWorkspacePanel.mock.calls[0];
  expect(panel).toMatchObject({ title: "Compass", locations: ["explorer"] });

  const colors = { surface0: "#123456", foreground: "#fedcba" };
  expect(panel.Component({ theme: { colors } })).toMatchObject({
    type: "View",
    props: {
      style: { backgroundColor: colors.surface0 },
      children: {
        type: "Text",
        props: { style: { color: colors.foreground }, children: "Compass is not connected yet." },
      },
    },
  });

  expect(cleanup).toBe(remove);
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
});
