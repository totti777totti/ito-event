"""情報源をまたいだ重複の統合

同じイベントが複数の情報源（観光協会・市・Museシートなど）に載っている場合、
「イベント名が似ていて、開催日が重なる」ものを1件にまとめる。

残すのは優先度の高い情報源の内容。低い方からは、リンクと空欄の項目だけ補う。
優先度：掲載依頼フォーム > 手動登録 > 観光協会 > 伊東市 > 商工会議所 > Museシート
"""
from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

PRIORITY = ["form-", "manual-", "itospa-", "city-", "cci-", "sheet-"]
FILL_FIELDS = ["time", "venue", "fee", "organizer"]


def _rank(e: dict) -> int:
    for i, p in enumerate(PRIORITY):
        if e.get("id", "").startswith(p):
            return i
    return len(PRIORITY)


def _key(title: str) -> str:
    s = unicodedata.normalize("NFKC", title or "").lower()
    s = re.sub(r"第\s*\d+\s*回|令和\s*\d+\s*年度?|20\d\d\s*年?度?", "", s)
    s = re.sub(r"開催(のご案内|のお知らせ|について)?|のご案内|のお知らせ|について", "", s)
    s = re.sub(r"\d{1,2}\s*[月/]\s*(\d{1,2}\s*日?)?|\d{1,2}\s*日|[月火水木金土日]曜日?", "", s)  # 日付・曜日
    return re.sub(r"[^\w]|_", "", s)


def _overlap(a: dict, b: dict) -> bool:
    if not a["dates"] or not b["dates"]:
        return bool(a.get("ongoing") and b.get("ongoing"))
    return any(ra["start"] <= rb["end"] and rb["start"] <= ra["end"] for ra in a["dates"] for rb in b["dates"])


def same_event(a: dict, b: dict) -> bool:
    ka, kb = _key(a["title"]), _key(b["title"])
    if not ka or not kb or not _overlap(a, b):
        return False
    short, long_ = sorted((ka, kb), key=len)
    if len(short) >= 4 and short in long_:
        return True
    sm = SequenceMatcher(None, short, long_, autojunk=False)
    if sm.ratio() >= 0.6:
        return True
    # 短い方の文字がほぼすべて、長い方に同じ順番で含まれている
    #（「伊東温泉花火大会」と「秋・冬の伊東温泉を彩る花火大会」など）
    covered = sum(b.size for b in sm.get_matching_blocks() if b.size >= 2)
    return len(short) >= 6 and covered / len(short) >= 0.85


def merge_duplicates(events: list[dict], log=print) -> list[dict]:
    ordered = sorted(events, key=_rank)  # 安定ソートなので、同じ情報源内の順番は保たれる
    out: list[dict] = []
    for e in ordered:
        # 同じ情報源どうしは基本的に別イベント扱い。ただしMuseシートは
        # 同じイベントがFacebookとInstagramの両方から入ることがあるので統合する
        hit = next(
            (o for o in out if (_rank(o) != _rank(e) or e["id"].startswith("sheet-")) and same_event(o, e)),
            None,
        )
        if hit is None:
            out.append(e)
            continue
        urls = {l["url"] for l in hit.get("links", [])}
        for l in e.get("links", []):
            if l["url"] not in urls and len(hit["links"]) < 3:
                hit["links"].append(l)
                urls.add(l["url"])
        for f in FILL_FIELDS:
            if not hit.get(f) and e.get(f):
                hit[f] = e[f]
        log(f"merged duplicate: {e['title']}  ->  {hit['title']}")
    return out
