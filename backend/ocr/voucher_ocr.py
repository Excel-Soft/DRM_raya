"""Free, offline voucher OCR (PaddleOCR models via RapidOCR + onnxruntime).

Usage: python voucher_ocr.py <image-path>
Prints JSON: {"width", "height", "rotation", "lines": [{"text", "score", "box": [x1, y1, x2, y2]}]}
The photo may be sideways: text-box shapes decide 0 vs 90, the angle classifier and a
keyword check decide the 180 flip.
"""
import json
import os
import sys

import cv2
from rapidocr_onnxruntime import RapidOCR

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER_REC = os.path.join(HERE, "models", "ch_PP-OCRv4_rec_server_infer.onnx")

KEYWORDS = ("voucher", "dated", "total", "amount", "debit", "credit", "cashier", "accountant", "rupees")


def keyword_hits(lines):
    text = " ".join(l["text"].lower() for l in lines)
    return sum(1 for k in KEYWORDS if k in text)


def run(engine, img):
    res, _ = engine(img, use_cls=True)
    out = []
    for box, txt, score in res or []:
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        out.append({"text": txt, "score": round(float(score), 3),
                    "box": [round(min(xs)), round(min(ys)), round(max(xs)), round(max(ys))]})
    return out


def main():
    img = cv2.imread(sys.argv[1])
    if img is None:
        print(json.dumps({"error": "Could not open image"}))
        return
    engine = RapidOCR()

    # Detection only: are most text boxes taller than wide? Then the page is sideways.
    # (on a small copy: only the box shapes matter here, and full size is slow)
    scale = min(1.0, 960.0 / max(img.shape[:2]))
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else img
    det, _ = engine(small, use_det=True, use_cls=False, use_rec=False)
    vertical = 0
    total = 0
    for box in det or []:
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        w, h = max(xs) - min(xs), max(ys) - min(ys)
        if max(w, h) < 30 * scale:
            continue
        total += 1
        if h > w * 1.5:
            vertical += 1
    candidates = [cv2.ROTATE_90_COUNTERCLOCKWISE, cv2.ROTATE_90_CLOCKWISE] if total and vertical > total / 2 else [None, cv2.ROTATE_180]

    best = None
    for rot in candidates:
        im = img if rot is None else cv2.rotate(img, rot)
        lines = run(engine, im)
        score = keyword_hits(lines) * 10 + sum(l["score"] for l in lines) / max(1, len(lines))
        if best is None or score > best[0]:
            best = (score, rot, lines, im.shape)
        if keyword_hits(lines) >= 4:
            break
    _, rot, lines, shape = best
    names = {None: 0, cv2.ROTATE_90_CLOCKWISE: 90, cv2.ROTATE_90_COUNTERCLOCKWISE: 270, cv2.ROTATE_180: 180}
    upright = img if rot is None else cv2.rotate(img, rot)
    reads = field_reads(upright, lines)
    print(json.dumps({"width": shape[1], "height": shape[0], "rotation": names[rot], "lines": lines, "reads": reads}))


def find_label(lines, *words):
    for l in lines:
        t = l["text"].lower().replace(" ", "")
        if any(w in t for w in words):
            return l
    return None


def field_reads(img, lines):
    """Handwriting next to a printed label is re-read several times (crop at 3 zoom levels)
    with the stronger server model; the caller votes on the answers."""
    if not os.path.exists(SERVER_REC):
        return {}
    rec = RapidOCR(rec_model_path=SERVER_REC)
    H, W = img.shape[:2]
    out = {}

    def crop_reads(box, up, down, right):
        x1, y1, x2, y2 = box
        h, w = y2 - y1, x2 - x1
        c = img[max(0, int(y1 - up * h)):min(H, int(y2 + down * h)), x2:min(W, int(x2 + right * w))]
        if c.size == 0:
            return []
        res = []
        for s in (1.5, 2, 3):
            z = cv2.resize(c, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
            z = cv2.copyMakeBorder(z, 20, 20, 20, 20, cv2.BORDER_REPLICATE)
            r, _ = rec(z, use_det=False, use_cls=False, use_rec=True)
            for txt, score in r or []:
                res.append({"text": txt, "score": round(float(score), 3)})
        return res

    dated = find_label(lines, "dated")
    if dated:
        out["date"] = crop_reads(dated["box"], 1.2, 0.3, 4.5)
    vno = find_label(lines, "voucherno", "voucherna")
    if vno:
        out["voucher"] = crop_reads(vno["box"], 1.5, 0.3, 2.2)
    totals = sorted([l for l in lines if "totalamount" in l["text"].lower().replace(" ", "")], key=lambda l: l["box"][1])
    if totals:
        out["amount"] = crop_reads(totals[0]["box"], 0.5, 0.5, 1.2)
    return out


if __name__ == "__main__":
    main()
