#!/usr/bin/env python3
"""Convert the thank-you page source images into small web copies.

    python3 _tools/thanks/prepare-assets.py [SOURCE_DIR]

SOURCE_DIR defaults to _private/thank-you (gitignored). Reads
  assets/card-layers/manifest.json, background.png, groups/*.png
  assets/virginia-v-photo-web-2400px.jpg
  assets/photo-backdrop-sunset-lawn-v2.png
  assets/boat/boat.png, rail-upper.png, rail-bow.png (the painted Virginia V cut out of the
    background, and the railings people stand behind; made once by assets/boat/gc.py + post.py)
and writes SOURCE_DIR/web/ (WebP copies + manifest.json) that build.sh inlines into
the encrypted page. Needs Pillow (pip3 install pillow). Skips work when web/ is newer
than its sources, so it is cheap to run on every build.
"""
import json
import os
import sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BG_WIDTH = 2400          # story background (card is 3600 wide; shown at most ~2x on phones)
BG_QUALITY = 80
GROUP_QUALITY = 78       # groups stay at full card resolution: the photo feature enlarges them
GROUP_ALPHA_QUALITY = 85
PHOTO_QUALITY = 78
BACKDROP_QUALITY = 84
PHOTO_CROP = (1050, 380, 2100)   # x, y, width on the card (height follows the deckled edge's shape)


def newer(out, srcs):
    if not os.path.exists(out):
        return False
    t = os.path.getmtime(out)
    return all(os.path.getmtime(s) <= t for s in srcs)


def main(src):
    try:
        from PIL import Image
    except ImportError:
        if os.path.exists(os.path.join(src, "web", "manifest.json")):
            print("Pillow not installed; using the existing web/ copies.")
            return
        sys.exit("Pillow is needed once to make web/ (pip3 install pillow).")

    a = os.path.join(src, "assets")
    layers = os.path.join(a, "card-layers")
    out = os.path.join(src, "web")
    os.makedirs(os.path.join(out, "groups"), exist_ok=True)
    with open(os.path.join(layers, "manifest.json")) as f:
        m = json.load(f)

    srcs = [os.path.join(layers, "manifest.json"), os.path.join(layers, m["background"])]
    srcs += [os.path.join(layers, g["file"]) for g in m["groups"]]
    srcs += [os.path.join(a, "virginia-v-photo-web-2400px.jpg"), os.path.join(a, "photo-backdrop-sunset-lawn-v2.png")]
    boat_parts = ("boat", "rail-upper", "rail-bow")
    srcs += [os.path.join(a, "boat", n + ".png") for n in boat_parts]
    srcs += [os.path.join(layers, "background-empty-berth.png")]
    srcs += [os.path.join(a, "couple", n + ".png") for n in ("summer", "peter")]
    if newer(os.path.join(out, "manifest.json"), srcs):
        print("web/ is up to date.")
        return

    bg = Image.open(os.path.join(layers, m["background"])).convert("RGB")
    assert bg.size == (m["width"], m["height"]), "background size does not match manifest"
    bg = bg.resize((BG_WIDTH, round(BG_WIDTH * m["height"] / m["width"])), Image.LANCZOS)
    bg.save(os.path.join(out, "background.webp"), "WEBP", quality=BG_QUALITY, method=6)

    groups = []
    for g in sorted(m["groups"], key=lambda g: g["order"]):
        im = Image.open(os.path.join(layers, g["file"])).convert("RGBA")
        assert im.size == (g["w"], g["h"]), f"{g['file']} size does not match manifest"
        name = os.path.splitext(os.path.basename(g["file"]))[0] + ".webp"
        im.save(os.path.join(out, "groups", name), "WEBP",
                quality=GROUP_QUALITY, alpha_quality=GROUP_ALPHA_QUALITY, method=6)
        groups.append({k: g[k] for k in ("id", "label", "names", "x", "y", "w", "h", "order", "feetY")}
                      | {"file": "groups/" + name})

    Image.open(os.path.join(a, "virginia-v-photo-web-2400px.jpg")).convert("RGB").save(
        os.path.join(out, "boat-photo.webp"), "WEBP", quality=PHOTO_QUALITY, method=6)
    # the photo with us is taken right there in the scene: a crop of the venue (lawn, lake and the
    # Virginia V behind you) with the deckled watercolor edge of the sunset-lawn backdrop
    edge = Image.open(os.path.join(a, "photo-backdrop-sunset-lawn-v2.png")).convert("RGBA")
    cx, cy, cw = PHOTO_CROP
    ch = round(cw * edge.height / edge.width)
    full = Image.open(os.path.join(layers, m["background"])).convert("RGB")
    shot = full.crop((cx, cy, cx + cw, cy + ch)).convert("RGBA")
    shot.putalpha(edge.getchannel("A").resize((cw, ch), Image.LANCZOS))
    shot.save(os.path.join(out, "backdrop.webp"), "WEBP", quality=BACKDROP_QUALITY, alpha_quality=92, method=6)
    # the same venue with the boat gone from her berth (made once by assets/boat/inpaint.py)
    empty = Image.open(os.path.join(layers, "background-empty-berth.png")).convert("RGB")
    empty.resize((BG_WIDTH, round(BG_WIDTH * m["height"] / m["width"])), Image.LANCZOS).save(
        os.path.join(out, "background-empty.webp"), "WEBP", quality=BG_QUALITY, method=6)

    # the other photo spot: the sunset garden on its own
    edge.save(os.path.join(out, "backdrop-garden.webp"), "WEBP", quality=BACKDROP_QUALITY, alpha_quality=92, method=6)
    # the two of us one at a time (cut from our painting by assets/couple/split2.py; same canvas as the pair)
    for n in ("summer", "peter"):
        Image.open(os.path.join(a, "couple", n + ".png")).convert("RGBA").save(
            os.path.join(out, "solo-" + n + ".webp"), "WEBP", quality=GROUP_QUALITY, alpha_quality=GROUP_ALPHA_QUALITY, method=6)

    for n in boat_parts:
        Image.open(os.path.join(a, "boat", n + ".png")).convert("RGBA").save(
            os.path.join(out, n + ".webp"), "WEBP", quality=82, alpha_quality=90, method=6)

    manifest = {"width": m["width"], "height": m["height"], "background": "background.webp",
                "boatPhoto": "boat-photo.webp", "backdrop": "backdrop.webp", "backgroundEmpty": "background-empty.webp", "groups": groups,
                "backdropGarden": "backdrop-garden.webp", "solo": {"summer": "solo-summer.webp", "peter": "solo-peter.webp"},
                "photoCrop": list(PHOTO_CROP),
                # where the boat pieces sit on the card (card px)
                "boat": {"box": [1395, 430, 2700, 1290], "hull": "boat.webp",
                         "railUpper": "rail-upper.webp", "railBow": "rail-bow.webp"}}
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)
    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(out) for fn in fns)
    print(f"Wrote {len(groups)} groups + background + photos to {out} ({total / 1e6:.2f} MB)")


if __name__ == "__main__":
    main(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(REPO, "_private", "thank-you")))
