# Compass panel design

This folder holds the panel's approved design and the tools that capture the real panel.

| Path | What it is |
| --- | --- |
| [`mockup.html`](mockup.html) | The approved mockup, with synthetic data. Open it in a browser. |
| [`images/`](images/) | Screenshots of the first draft, from before the owner's rulings. |
| [`states/`](states/) | Captures of the real panel in each example state. |
| [`states.ts`](states.ts), [`data.tsx`](data.tsx) | The synthetic sessions and example selector the captures use. |
| [`capture/`](capture/) | The capture harness. Its [README](capture/README.md) says how to run it. |

## Opening a state in the mockup

The mockup shows one state at a time, chosen in the URL:

```text
mockup.html?state=off&theme=dark&layout=desktop
```

- `state` is one of the 49 states listed at the top of `mockup.html`, such as `off`, `canttell`, `codex` or `no-board`.
- `theme` is `dark` or `light`.
- `layout` is `desktop`, `narrow` (the Explorer at its 320 px minimum) or `phone` (the Explorer as a full-screen overlay).

Where the mockup and the first-draft images differ, the mockup wins. The owner's rulings removed Show in conversation and the composer tint, among other changes.

## Where the decisions live

The contract with the Compass board and the owner's rulings are in the [Compass design record](https://github.com/spacedock-dev/compass/blob/main/docs/design-paseo-plugin.md).

The planning folder this design came from is kept at the last commit that held it: [docs/plans/paseo-plugin](https://github.com/spacedock-dev/compass/tree/a8b14679dde0cb0e08357a0d035437ccd6cd199c/docs/plans/paseo-plugin). It has a PNG of every mockup state and the light, narrow and phone samples.
