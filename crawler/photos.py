"""イベントの写真：Google ドライブの写真を取り込み、人の顔をぼかしてサイトに置く。

- data/photos.json（Apps Script「写真」が書く）に、載せる写真のドライブの ID と説明が入っている
- ドライブの縮小版（横 1600px）を取り込み、顔を見つけてぼかし、site/photos/ に保存する
- ぼかす前の写真は GitHub に置かない（作るたびにドライブから取り込む）
- 保存し直すので、撮影情報（EXIF・GPS）は付かない
- 顔の見つけ方：OpenCV の YuNet（crawler/models/face_detection_yunet_2023mar.onnx）。
  小さな顔や横顔も拾えるよう、写真を何段階かの大きさで調べる

使い方：python crawler/photos.py
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "data" / "photos.json"
OUT_DIR = ROOT / "site" / "photos"
OUT_JSON = ROOT / "site" / "photos.json"
MODEL = ROOT / "crawler" / "models" / "face_detection_yunet_2023mar.onnx"
THUMB = "https://drive.google.com/thumbnail?id={id}&sz=w1600"
SCORE = 0.6  # 顔とみなす確からしさ（低いほど多く拾う）


def log(*a):
    print("[photos]", *a, file=sys.stderr)


def fetch(url: str) -> bytes | None:
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (ito-event photo fetch)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                if r.headers.get("Content-Type", "").startswith("image/"):
                    return r.read()
                log("画像ではない応答", url, r.headers.get("Content-Type"))
                return None
        except Exception as e:  # noqa: BLE001
            log("取得に失敗", url, e)
            time.sleep(2 * (i + 1))
    return None


def detect_faces(img: np.ndarray) -> list[tuple[int, int, int, int]]:
    """顔の枠（x, y, w, h）を返す。大きさを変えて何回か調べ、まとめる"""
    h, w = img.shape[:2]
    # モデルはバイト列で渡す（Windows の日本語のフォルダ名でも読めるように）
    det = cv2.FaceDetectorYN.create("onnx", np.frombuffer(MODEL.read_bytes(), np.uint8), np.array([], np.uint8), (w, h), SCORE, 0.3, 5000)
    boxes = []
    for scale in (1.0, 1.6, 2.4):  # 拡大すると遠くの小さな顔も拾える
        sw, sh = int(w * scale), int(h * scale)
        if max(sw, sh) > 4000:
            continue
        im = img if scale == 1.0 else cv2.resize(img, (sw, sh), interpolation=cv2.INTER_LINEAR)
        det.setInputSize((sw, sh))
        _, faces = det.detect(im)
        if faces is None:
            continue
        for f in faces:
            x, y, fw, fh = (f[:4] / scale).tolist()
            boxes.append((int(x), int(y), int(fw), int(fh)))
    return boxes


def blur_faces(img: np.ndarray, boxes) -> np.ndarray:
    out = img.copy()
    h, w = img.shape[:2]
    for x, y, fw, fh in boxes:
        # 髪や耳まで隠れるよう、枠を広げる
        px, py = int(fw * 0.35), int(fh * 0.45)
        x0, y0 = max(0, x - px), max(0, y - py)
        x1, y1 = min(w, x + fw + px), min(h, y + fh + int(fh * 0.25))
        if x1 - x0 < 4 or y1 - y0 < 4:
            continue
        roi = out[y0:y1, x0:x1]
        # 強いモザイク＋ぼかし（元の顔が分からないように）
        small = cv2.resize(roi, (max(1, (x1 - x0) // 12), max(1, (y1 - y0) // 12)), interpolation=cv2.INTER_LINEAR)
        mosaic = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)
        k = max(3, ((x1 - x0) // 4) | 1)
        blurred = cv2.GaussianBlur(mosaic, (k, k), 0)
        # 楕円の形でなじませる
        mask = np.zeros((y1 - y0, x1 - x0), np.uint8)
        cv2.ellipse(mask, ((x1 - x0) // 2, (y1 - y0) // 2), ((x1 - x0) // 2, (y1 - y0) // 2), 0, 0, 360, 255, -1)
        mask = cv2.GaussianBlur(mask, (k, k), 0).astype(np.float32)[..., None] / 255.0
        out[y0:y1, x0:x1] = (blurred * mask + roi * (1 - mask)).astype(np.uint8)
    return out


def process(data: bytes) -> tuple[bytes, int] | None:
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return None
    boxes = detect_faces(img)
    if boxes:
        img = blur_faces(img, boxes)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 82, cv2.IMWRITE_JPEG_PROGRESSIVE, 1])
    return (buf.tobytes(), len(boxes)) if ok else None


def main() -> None:
    if not MANIFEST.exists():
        log("data/photos.json がないので、写真は載せない")
        return
    items = json.loads(MANIFEST.read_text(encoding="utf-8")).get("photos", [])
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = []
    for p in items:
        pid, ver = p.get("id", ""), p.get("ver", "")
        if not pid:
            continue
        name = f"{pid}-{ver}.jpg"
        data = fetch(THUMB.format(id=pid))
        if not data:
            log("飛ばす（取り込めない）", pid)
            continue
        res = process(data)
        if not res:
            log("飛ばす（画像を読めない）", pid)
            continue
        jpg, n = res
        (OUT_DIR / name).write_bytes(jpg)
        log(f"{name}: 顔 {n} 件をぼかした")
        out.append({"src": f"photos/{name}", "caption": p.get("caption", "")})
    OUT_JSON.write_text(json.dumps({"photos": out}, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"サイトに {len(out)} 枚")


if __name__ == "__main__":
    if len(sys.argv) == 3:  # 試し：python crawler/photos.py 入力.jpg 出力.jpg
        res = process(Path(sys.argv[1]).read_bytes())
        if res:
            Path(sys.argv[2]).write_bytes(res[0])
            print("faces", res[1])
    else:
        main()
