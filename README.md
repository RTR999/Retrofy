# Retrofy

**Pixel, ASCII & vector art engine — zero dependencies, runs entirely in your browser.**

Turn any image into retro pixel art, ASCII art or infinitely scalable SVG. No build step, no server, no uploads: every pixel is processed on your device.

[![tests](https://img.shields.io/badge/tests-26%20passing-34d399)](#tests)
[![license](https://img.shields.io/badge/license-MIT-6366f1)](LICENSE)

![Retrofy interface](docs/screenshot.png)

---

## ✨ What it does

![before / after](docs/before-after.png)

| Every palette and dither algorithm | ASCII output |
|---|---|
| ![styles](docs/styles.png) | ![ascii](docs/ascii-demo.png) |

**Before/after split** — hold the comparison to check a palette against the source while you tune it:

![compare](docs/screenshot-compare.png)

<p align="center"><img src="docs/screenshot-mobile.png" width="300" alt="Retrofy on mobile"></p>

---

## 🚀 Quick start

```bash
git clone https://github.com/shndnth/Retrofy.git
cd Retrofy
# open index.html directly, or serve it (needed for the Web Worker + PWA):
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

**Live demo:** enable GitHub Pages (Settings → Pages → GitHub Actions, the workflow is included) and drop the URL here.

---

## 🎨 Features

**Color engine**
- Hardware palettes: **Game Boy**, **Macintosh 1984 (1-bit)**, **PICO-8**, **Commodore 64**, **DOS CGA**, **ZX Spectrum**, **Amber CRT**.
- **True color** (no palette), **RGB posterize** and **grayscale** with adjustable band count.
- **Custom HEX palettes** — 3/6/8-digit codes, comma/space separated, validated with inline feedback instead of silently falling back to black & white.
- Nearest-color search in **OKLab** (perceptually uniform), not weighted RGB.

**Dithering**
- **Floyd–Steinberg** (serpentine scan), **Atkinson**, **Bayer 8×8**.
- Float error buffer — the error is never clipped by an 8-bit channel, which is what usually makes browser dithering look muddy.
- **Dither strength** slider (0–200%).

**Image controls** — brightness, contrast, gamma, saturation, applied before quantization. This is the single biggest quality lever on low-contrast photos.

**Render styles** — squares, LED circles, diamonds, ASCII density, block shades `░▒▓█`, binary `0/1`, and custom characters (space separated, emoji-safe).

**Export**
- **PNG** (raster, includes the CRT filter).
- **SVG** with run-length–merged `<rect>`s and colors grouped per `<g fill>` — small files that Illustrator, Inkscape, laser cutters and pen plotters actually parse (no `rgba()` in paint attributes).
- **Plain text / TXT** and **Copy text** for ASCII output.

**Workflow**
- Drag & drop, **Ctrl/⌘+V** paste, file picker, webcam with a live preview and a capture button.
- **Before/after split** comparison, scroll-zoom, drag-pan, pinch-zoom.
- **Presets** (Game Boy, Mac 1984, PICO-8, C64, CGA arcade, LED matrix, ASCII, Blueprint) + settings remembered in `localStorage`.
- **Recent looks** strip that restores a *setting*, not a re-compressed bitmap.
- **PWA**: installable, works fully offline via a service worker.

---

## 🧠 How it works

```
index.html ──── script.js ──┐
                            ├─ postMessage ─► worker.js ─► retrofy-core.js
retrofy-core.js (browser) ◄─┘                                (pure math)
```

| File | Role |
|---|---|
| `retrofy-core.js` | The entire render kernel — **no DOM, no canvas**. Palettes, OKLab math, tone LUT, dithering, glyph ramps, SVG/TXT builders. Runs in the page, in the worker, and in Node. |
| `worker.js` | Receives RGBA pixels (transferable `ArrayBuffer`), returns quantized colors + SVG + text. Keeps the UI at 60 fps even at 250 columns with Atkinson. |
| `script.js` | UI controller: settings, debounced render queue, painting (`Path2D` batched per color), viewport, exports, PWA registration. Falls back to main-thread rendering when workers are blocked (e.g. `file://`). |
| `tests/core.test.js` | 26 zero-dependency assertions on the kernel. |

**Render pipeline**

1. Source is downscaled to max 2048 px, then resampled to the grid (`cols × rows`) with high-quality smoothing.
2. Per pixel: alpha matte over the background color → brightness/contrast/gamma LUT → saturation.
3. Quantize: `original`, `posterize`, `grayscale`, or nearest palette color in OKLab.
4. Dither: error diffusion on a float buffer (serpentine), or an ordered Bayer threshold.
5. Output: color grid + glyph indices → canvas paint, SVG, and plain text.

---

## ⌨️ Keyboard & accessibility

- Native `<select>`, real `<label for>`, visible `:focus-visible` rings, `aria-live` status, `aria-pressed` toggle.
- `C` toggles the before/after comparison, `Esc` closes it or the webcam.
- `Ctrl/⌘+V` pastes an image from the clipboard.
- Every control is reachable and operable with the keyboard alone; the toggles are real checkboxes.

---

## 🧪 Tests

```bash
node tests/core.test.js      # or: npm test
```

Covers HEX parsing, OKLab reference values, perceptual nearest color, tone curves, palette snapping, dither behavior (error diffusion must actually differ from no dithering), determinism, alpha matting, emoji-safe glyph ramps, SVG escaping, run-length merging and gap geometry, and preset sanity.

---

## 📁 Project layout

```
index.html              UI shell
style.css               dark theme, responsive, mobile-first touch targets
script.js               UI controller + painter + exports
retrofy-core.js         pure render kernel (shared: page / worker / Node)
worker.js               Web Worker wrapper
manifest.webmanifest    PWA manifest
sw.js                   service worker (offline app shell)
icons/                  PWA icons
tests/core.test.js      test suite
docs/                   screenshots and demo images
.github/workflows/      GitHub Pages deployment
```

---

## 🗺️ Roadmap

- [ ] Render directly into an `OffscreenCanvas` inside the worker (zero main-thread painting).
- [ ] GIF / short-video export (needs an encoder — will stay opt-in).
- [ ] Batch processing of multiple images.
- [ ] Live webcam filter (continuous render instead of snapshot).
- [ ] Saved palettes / shareable permalinks (settings in the URL hash).

---

## 🔍 What changed in v2

A full line-by-line review of the original single-file version (clipped 8-bit error diffusion, `rgba()` in SVG paints, emoji-unsafe glyph indexing, dropped slider updates, per-pixel SVG nodes, keyboard-inaccessible dropdown) is documented in **[REVIEW.md](REVIEW.md)** — in Arabic, with file/line references for every issue and the fix that landed.

---

## 📜 License

MIT — see [LICENSE](LICENSE).
