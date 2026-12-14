# Listing slides

The source for the five images on Spacedock Review's plugin registry listing. `slides.html` is one self-contained page (no network, no web fonts) that shows one 2000 × 1250 slide at a time, chosen by the URL hash:

| Hash | Slide | Shot files |
|---|---|---|
| `#1` | Cover: "Read the plan, beside the chat." | `shots/cover.png` |
| `#2` | "Open it from the chat." | `shots/card.png`, `shots/panel.png` |
| `#3` | "Comment on the exact words." | `shots/comment.png` |
| `#4` | "Every review, one Home." | `shots/home.png` |
| `#5` | "Fits your phone." | `shots/phone.png` |

Headlines and subtitles are in the `SLIDES` object at the top of `slides.html`. Each headline has a white part and an accent part.

## Rendering a slide

1. Serve or open the `spacedock-review/` folder so that both `design/listing/` and `assets/icon.png` can be reached (the icon is loaded from `../../assets/icon.png`).
2. Open `design/listing/slides.html#N` in a browser with a **2000 × 1250 viewport at device scale 1**.
3. Screenshot the page (the viewport, not a full-page capture). The result is a 2000 × 1250 PNG.

Change the hash and capture again for the next slide; the page re-renders on `hashchange`.

The rendered slides are kept in `assets/media/` (`1-cover.png` to `5-phone.png`, 2000 × 1250). The images ship in the package, and the manifest's `media` lists them as package-relative paths, so a changed image reaches the listing with a release. A capture at a higher device scale can be resized to 2000 × 1250.

If a shot file is missing, its place shows a striped box labelled with the expected file name, so the layout can be checked before the screenshots exist.

## Shot files

Put them in `design/listing/shots/`. Capture at device scale 2 so they stay sharp when scaled into the frame. The bottom of each shot is cropped by the slide edge, so the important part belongs at the top.

| File | What | Recommended capture |
|---|---|---|
| `cover.png` | A review open in the panel | Wide panel (1040 CSS px), scale 2: about 2080 × 1200 px or taller |
| `panel.png` | The panel opened from the card | Wide panel (1040 CSS px), scale 2: about 2080 × 1200 px or taller |
| `comment.png` | A passage selected with a comment under it | Wide panel (1040 CSS px), scale 2: about 2080 × 1200 px or taller |
| `home.png` | Home, the list of reviews | Wide panel (1040 CSS px), scale 2: about 2080 × 1200 px or taller |
| `card.png` | The chat card alone | The card's own size at scale 2 (shown 780 px wide) |
| `phone.png` | Panel or Home on a narrow screen | 390 × 844 CSS px viewport, scale 2: 780 × 1688 px. Crop off the app's own top bar; the frame leaves room for the notch above it |

`design/capture/` can produce the panel and card shots with the demo review.

## Demo data only

Every shot must show the made-up demo review and demo titles, never a real review, real names, real share links or anything from a real session.
