#!/usr/bin/env python3
"""Convert a Wedding Card Studio web bundle into WebP layers for the thank-you page.

    python3 _tools/thanks/make-layers.py <web-bundle-folder> <source-folder>

Reads <web-bundle>/manifest.json, background.png and groups/*.png, and writes
<source-folder>/layers/ with background.webp, groups/*.webp (alpha kept) and a
trimmed manifest.json. Needs Pillow (pip install pillow). Never put the output
inside the repo except under the gitignored _private/ folder.
"""
import json
import os
import sys

from PIL import Image

BG_QUALITY = 78
GROUP_QUALITY = 80
GROUP_ALPHA_QUALITY = 80


def main(bundle, src):
    with open(os.path.join(bundle, "manifest.json")) as f:
        m = json.load(f)
    out = os.path.join(src, "layers")
    os.makedirs(os.path.join(out, "groups"), exist_ok=True)

    bg = Image.open(os.path.join(bundle, m["background"])).convert("RGB")
    assert bg.size == (m["width"], m["height"]), "background size does not match manifest"
    bg.save(os.path.join(out, "background.webp"), "WEBP", quality=BG_QUALITY, method=6)

    groups = []
    for g in sorted(m["groups"], key=lambda g: g["order"]):
        im = Image.open(os.path.join(bundle, g["file"])).convert("RGBA")
        assert im.size == (g["w"], g["h"]), f"{g['file']} size does not match manifest"
        name = os.path.splitext(os.path.basename(g["file"]))[0] + ".webp"
        im.save(os.path.join(out, "groups", name), "WEBP",
                quality=GROUP_QUALITY, alpha_quality=GROUP_ALPHA_QUALITY, method=6)
        groups.append({k: g[k] for k in ("names", "x", "y", "w", "h", "feetY")} | {"file": "groups/" + name})

    manifest = {"width": m["width"], "height": m["height"], "background": "background.webp", "groups": groups}
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)

    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(out) for fn in fns)
    print(f"Wrote {len(groups)} groups + background to {out} ({total / 1e6:.2f} MB)")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
