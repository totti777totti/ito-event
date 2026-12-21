"""イベントの写真：Google ドライブの写真を取り込み、人の顔をぼかしてサイトに置く。

- data/photos.json（Apps Script「写真」が書く）に、載せる写真のドライブの ID と説明が入っている
- Apps Script のウェブアプリ（gas/写真.gs の doGet）から、合言葉つきで縮小版（横 1600px）を受け取り、
  顔を見つけてぼかし、site/photos/ に保存する。ドライブのフォルダは非公開（制限付き）でよい
- 合言葉と窓口の URL は、GitHub の Secrets「PHOTOS_KEY」「PHOTOS_URL」（環境変数で渡す）
- サイトのファイル名は、ドライブのファイル ID から推測できない名前（ハッシュ）にする
- ぼかす前の写真は GitHub に置かない（作るたびにドライブから取り込む）
- 保存し直すので、撮影情報（EXIF・GPS）は付かない
- 顔の見つけ方：OpenCV の YuNet（crawler/models/face_detection_yunet_2023mar.onnx）。
  小さな顔や横顔も拾えるよう、写真を何段階かの大きさで調べる

使い方：python crawler/photos.py
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import urllib.parse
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
PHOTOS_URL = os.environ.get("PHOTOS_URL", "")
PHOTOS_KEY = os.environ.get("PHOTOS_KEY", "")
SCORE = 0.6  # 顔とみなす確からしさ（低いほど多く拾う）
TILTS = (-90, -60, -30, 30, 60, 90)  # 頭を倒した顔・横顔も拾えるよう、写真を傾けても調べる（度）
TILT_SCORE = 0.7  # 傾けたときの確からしさ（見間違いが増えるので少し高め）
# 人が写っていないのに顔と見間違えてぼけた写真（目で見て確かめたものだけ。ここにあるものはぼかさない）
NO_BLUR = {
    "1P-wNGO1BEF2EmDdPQzMxrXZ5dYix7k_A",  # 花火
    "163PB2QdC0JrQVoa3ZCh8_18oYlOE1C10",  # 花火
    "19pfDFnc9sP3AO-ANXEi3Obw1ivTVJ1KV",  # 提灯と看板
}


def log(*a):
    print("[photos]", *a, file=sys.stderr)


ERRORS: dict[str, int] = {}  # 受け取れなかった理由の数（合言葉や URL は入れない）


def fetch(pid: str) -> bytes | None:
    """Apps Script のウェブアプリから、縮小版の写真を受け取る"""
    url = PHOTOS_URL + "?" + urllib.parse.urlencode({"key": PHOTOS_KEY, "id": pid})
    last = ""
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ito-event photo fetch"})
            with urllib.request.urlopen(req, timeout=90) as r:
                body = r.read().decode("utf-8", "replace")
            try:
                res = json.loads(body)
            except json.JSONDecodeError:
                import re
                m = re.search(r"<title>(.*?)</title>", body, re.S)
                err = "html:" + (m.group(1).strip()[:40] if m else body[:40].replace(PHOTOS_KEY, "*"))
                ERRORS[err] = ERRORS.get(err, 0) + 1
                log("受け取れない", pid, err)
                return None
            if res.get("ok"):
                return base64.b64decode(res["data"])
            err = str(res.get("error"))[:30]
            ERRORS[err] = ERRORS.get(err, 0) + 1
            log("受け取れない", pid, err)
            return None
        except Exception as e:  # noqa: BLE001
            last = type(e).__name__
            log("取得に失敗", pid, last)  # URL には合言葉が入るので出さない
            time.sleep(3 * (i + 1))
    err = "fetch:" + last
    ERRORS[err] = ERRORS.get(err, 0) + 1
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
    det.setScoreThreshold(TILT_SCORE)
    for angle in TILTS:
        m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1)
        c, sn = abs(m[0, 0]), abs(m[0, 1])
        rw, rh = int(h * sn + w * c), int(h * c + w * sn)
        m[0, 2] += (rw - w) / 2
        m[1, 2] += (rh - h) / 2
        det.setInputSize((rw, rh))
        _, faces = det.detect(cv2.warpAffine(img, m, (rw, rh)))
        if faces is None:
            continue
        inv = cv2.invertAffineTransform(m)
        for f in faces:
            x, y, fw, fh = f[:4].tolist()
            cx, cy = inv @ np.array([x + fw / 2, y + fh / 2, 1.0])
            size = max(fw, fh)  # 傾いているので、正方形で囲む
            boxes.append((int(cx - size / 2), int(cy - size / 2), int(size), int(size)))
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


def process(data: bytes, blur: bool = True) -> tuple[bytes, int] | None:
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return None
    boxes = detect_faces(img) if blur else []
    if boxes:
        img = blur_faces(img, boxes)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 82, cv2.IMWRITE_JPEG_PROGRESSIVE, 1])
    return (buf.tobytes(), len(boxes)) if ok else None


def main() -> None:
    if not PHOTOS_URL or not PHOTOS_KEY:
        log("PHOTOS_URL / PHOTOS_KEY が未設定なので、写真は載せない")
        return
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
        name = hashlib.sha256(f"ito-event:{pid}:{ver}".encode()).hexdigest()[:20] + ".jpg"
        item = {"src": f"photos/{name}", "caption": p.get("caption", "")}
        if (OUT_DIR / name).exists():  # 前にぼかしたもの（GitHub Actions のキャッシュ）はそのまま使う
            out.append(item)
            continue
        data = fetch(pid)
        if not data:
            log("飛ばす（取り込めない）", pid)
            continue
        res = process(data, pid not in NO_BLUR)
        if not res:
            log("飛ばす（画像を読めない）", pid)
            continue
        jpg, n = res
        (OUT_DIR / name).write_bytes(jpg)
        log(f"{name}: 顔 {n} 件をぼかした")
        out.append(item)
    # フォルダから外した写真は、キャッシュに残っていてもサイトに置かない
    keep = {Path(x["src"]).name for x in out}
    for f in OUT_DIR.glob("*.jpg"):
        if f.name not in keep:
            f.unlink()
    doc = {"photos": out}
    if ERRORS:
        doc["skipped"] = ERRORS
    OUT_JSON.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"サイトに {len(out)} 枚")


if __name__ == "__main__":
    if len(sys.argv) == 3:  # 試し：python crawler/photos.py 入力.jpg 出力.jpg
        res = process(Path(sys.argv[1]).read_bytes())
        if res:
            Path(sys.argv[2]).write_bytes(res[0])
            print("faces", res[1])
    else:
        main()
