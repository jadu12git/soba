# SOBA brand: app icon

A bold **SOBA** wordmark on a solid rounded-square tile.

| Part | Value | Where it comes from |
|---|---|---|
| Tile | `#0f1115` (dark blue-black) | `--bg` in `backend/src/soba/static/demo.html` |
| Letters | `#ff7a1a` (Soba orange) | the app's main accent across `static/` |
| Letter outline | `#ffffff`, thin (8 px at 1024 px, half of it shows outside the letter) | brand white |
| Typeface | Inter Display ExtraBold, outlined to paths, +70 units tracking | SIL Open Font License |
| Corner radius | 230 / 1024 (about 22.5 %) | close to the iOS/Android app-icon rounding |

The letters are real vector paths, so the SVG looks the same everywhere and needs no font installed.

## Files

| File | Use it for |
|---|---|
| `soba-icon.svg` | The master icon. Scale it to any size. |
| `png/soba-icon-{16…1024}.png` | Ready-made sizes: 16/32/48 favicons, 180 Apple touch icon, 192/512 Android & PWA, 1024 app stores. |
| `favicon.ico` | Classic multi-size favicon (16, 32, 48). |
| `soba-icon-animated.svg` | Self-contained animated icon (CSS inside the SVG). Open it in a browser. |
| `soba-icon-animation.html` | The animation on a white stage, with a Replay button. |
| `soba-icon-animation.mp4` | 1080×1080, 30 fps, 4.2 s video of the animation. |
| `soba-icon-animation.gif` | 480×480 looping GIF of the same. |

The web app uses the copies in `backend/src/soba/static/brand/` (SVG favicon, 32 px PNG fallback, 180 px Apple touch icon), linked from `demo.html`.

## The motion

1. **0.0–0.6 s** the tile scales up from 55 % and fades in.
2. **0.4–1.3 s** S, O, B, A rise into place one after another with a small bounce.
3. **1.05–2.1 s** the white outline draws itself around each letter.
4. **1.95–2.85 s** a soft light sweeps across the word.
5. The icon holds still to the end.

All timings live in the `<style>` block in `source/gen.py`.

## Rebuilding

```bash
pip install fonttools
cd docs/brand/source
python3 glyphs.py /path/to/InterDisplay-ExtraBold.otf 70 > g.json   # letter outlines
python3 gen.py 8          # 8 = outline width at 1024 px (0 = no outline)
```

`shot.js` (static PNGs) and `rec.js` (animation frames) use Playwright. Turn frames into video with ffmpeg:

```bash
ffmpeg -framerate 30 -i frames/f%04d.png -c:v libx264 -pix_fmt yuv420p -crf 18 soba-icon-animation.mp4
```

The idea (a simple wordmark on a solid tile) is a common app-icon style. The lettering, colors and proportions here are SOBA's own.
