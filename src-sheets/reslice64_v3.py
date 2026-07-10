#!/usr/bin/env python3
"""Slice 8 chained Lola sheets into frames/<action>-1..64.png (300x300).

Per-cell masks drop the number label (small disconnected blob near the top)
before measuring. Each sheet gets one uniform scale, chained via pose
continuity (last cell of sheet k ~ first cell of sheet k+1), anchored to the
idle at both ends. Frames 1 and 64 are forced to the exact idle image.
"""
import os, sys, shutil
from PIL import Image
import numpy as np
from scipy import ndimage

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, 'frames')
CANVAS, PAD = 300, 20
WHITE_SUM = 720

def clean_mask(mask):
    lab, n = ndimage.label(mask)
    if n < 2:
        return mask
    sizes = ndimage.sum(mask, lab, range(1, n + 1))
    main = np.argmax(sizes) + 1
    H = mask.shape[0]
    out = mask.copy()
    for k in range(1, n + 1):
        if k == main:
            continue
        ys, xs = np.nonzero(lab == k)
        if sizes[k - 1] < 4000 and ys.max() < H * 0.45:
            out[lab == k] = False
    return out

def frame_crops(path):
    im = Image.open(path).convert('RGB')
    W, H = im.size
    cw, ch = W // 4, H // 2
    out = []
    for r in range(2):
        for c in range(4):
            x0, y0 = c * cw, r * ch
            cell = im.crop((x0, y0, x0 + cw, y0 + ch))
            arr = np.asarray(cell).astype(int)
            mask = clean_mask(arr.sum(axis=2) < WHITE_SUM)
            ys, xs = np.nonzero(mask)
            if len(xs) < 50:
                out.append(None)
                continue
            crop = np.array(cell)
            crop[~mask] = 255
            crop = Image.fromarray(crop).crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))
            out.append((crop, int(mask.sum())))
    return out

def render(crop, scale, path):
    w = max(1, int(crop.width * scale))
    h = max(1, int(crop.height * scale))
    if w > CANVAS - 4:
        h = max(1, int(h * (CANVAS - 4) / w)); w = CANVAS - 4
    if h > CANVAS - PAD:
        w = max(1, int(w * (CANVAS - PAD) / h)); h = CANVAS - PAD
    c2 = crop.resize((w, h), Image.LANCZOS)
    canvas = Image.new('RGB', (CANVAS, CANVAS), 'white')
    canvas.paste(c2, ((CANVAS - w) // 2, CANVAS - h - PAD))
    canvas.save(path)

action = sys.argv[1]
paths = sys.argv[2:]
idle_path = os.path.join(OUT, 'idle-1.png')
idle_arr = np.asarray(Image.open(idle_path).convert('RGB')).astype(int)
idle_mask = idle_arr.sum(axis=2) < WHITE_SUM
ys, _ = np.nonzero(idle_mask)
TARGET_H = ys.max() - ys.min() + 1
IDLE_AREA = int(idle_mask.sum())

sheets = [frame_crops(p) for p in paths]
N = len(sheets)
# scale so that Lola's body area matches the idle's; chain across sheet
# boundaries (shared pose) using area ratios, anchored to idle at both ends
fwd = [None] * N
bwd = [None] * N
fwd[0] = (IDLE_AREA / sheets[0][0][1]) ** 0.5
bwd[-1] = (IDLE_AREA / sheets[-1][7][1]) ** 0.5
for k in range(1, N):
    fwd[k] = fwd[k - 1] * (sheets[k - 1][7][1] / sheets[k][0][1]) ** 0.5
for k in range(N - 2, -1, -1):
    bwd[k] = bwd[k + 1] * (sheets[k + 1][0][1] / sheets[k][7][1]) ** 0.5
scales = [f * (b / f) ** (k / (N - 1)) for k, (f, b) in enumerate(zip(fwd, bwd))]
print(action, 'scales:', [round(s, 3) for s in scales])

frame = 0
for s, sc in zip(sheets, scales):
    for c in s:
        frame += 1
        if c is not None:
            render(c[0], sc, os.path.join(OUT, f'{action}-{frame}.png'))

shutil.copy(idle_path, os.path.join(OUT, f'{action}-1.png'))
shutil.copy(idle_path, os.path.join(OUT, f'{action}-{frame}.png'))
print(action, 'done:', frame, 'frames')
