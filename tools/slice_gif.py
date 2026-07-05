import sys
import numpy as np
from PIL import Image

WHITE_THRESHOLD = 245

def find_bands(mask, min_gap=8, min_size=30):
    idx = np.where(mask)[0]
    if len(idx) == 0:
        return []
    bands = []
    start = idx[0]
    prev = idx[0]
    for i in idx[1:]:
        if i - prev > min_gap:
            bands.append((start, prev))
            start = i
        prev = i
    bands.append((start, prev))
    return [(a, b) for a, b in bands if b - a + 1 >= min_size]

def main(sheet_path, out_path, dur=60):
    img = Image.open(sheet_path).convert("RGB")
    a = np.asarray(img)
    nonwhite = (a < WHITE_THRESHOLD).any(axis=2)
    row_bands = find_bands(nonwhite.any(axis=1), min_gap=15, min_size=60)
    frames = []
    for (y0, y1) in row_bands:
        strip = nonwhite[y0:y1 + 1]
        col_bands = find_bands(strip.any(axis=0), min_gap=15, min_size=40)
        for (x0, x1) in col_bands:
            frames.append(img.crop((x0, y0, x1 + 1, y1 + 1)))
    print(f"detected {len(frames)} cells")
    if not frames:
        print("error: no sprite cells detected in sheet")
        sys.exit(1)
    # drop the number labels: crop each cell to its dog region below the label
    cleaned = []
    for f in frames:
        fa = np.asarray(f)
        nw = (fa < WHITE_THRESHOLD).any(axis=2)
        ys = np.where(nw.any(axis=1))[0]
        # find gap between number and dog
        bands = find_bands(nw.any(axis=1), min_gap=10, min_size=5)
        if len(bands) > 1:
            y0 = bands[1][0]
        else:
            y0 = ys[0]
        cleaned.append(f.crop((0, y0, f.width, f.height)))
    # normalize to common canvas, bottom-aligned, centered
    w = max(c.width for c in cleaned)
    h = max(c.height for c in cleaned)
    canvas_frames = []
    for c in cleaned:
        canvas = Image.new("RGB", (w, h), (255, 255, 255))
        canvas.paste(c, ((w - c.width) // 2, h - c.height))
        canvas_frames.append(canvas)
    canvas_frames[0].save(out_path, save_all=True, append_images=canvas_frames[1:],
                          duration=dur, loop=0, disposal=2)
    print(f"saved {out_path} with {len(canvas_frames)} frames")

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("usage: slice_gif.py <sheet.png> <out.gif> [frame_duration_ms]")
        sys.exit(1)
    main(sys.argv[1], sys.argv[2], dur=int(sys.argv[3]) if len(sys.argv) > 3 else 60)
