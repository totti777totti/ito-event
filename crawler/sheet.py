"""Googleスプレッドシート（Facebook・Instagram等から集めた情報）の取り込み

スプレッドシートの列：収集日 / 分類 / タイトル / 日時 / 会場 / 内容 / 掲載元URL / （任意）掲載

掲載するもの
- 日付が読み取れて、まだ終わっていない行だけ（ニュース・活動報告・終了済みは自動で除外）
- 公開するのは タイトル・日程・時間・会場・元の投稿へのリンク だけ
- 「内容」列は公開しない（個人名や元投稿の文章が含まれるため）

「掲載」列（任意）
- 「×」と書いた行は掲載しない
- 伊豆新聞の記事の行も、ほかと同じく ○ なしで掲載する
  （Muse には、記事の見出しではなくイベント名をタイトルに書くよう指示済み）

自動更新のしかた
- 環境変数 SHEET_CSV_URL にCSVの取得URLがあれば、そこから読み込む
- なければ data/sheet_events.json（前回取り込んだ結果）をそのまま使う
"""
from __future__ import annotations

import csv
from difflib import SequenceMatcher
import datetime as dt
import io
import json
import os
import re
import unicodedata
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
SNAPSHOT = ROOT / "data" / "sheet_events.json"

# 元の投稿元ごとの表示名とリンク文言
SOURCES = [
    (r"facebook\.com/ito\.city\.hall", "伊東市公式Facebook", "元の投稿を見る（Facebook）"),
    (r"facebook\.com", "Facebook", "元の投稿を見る（Facebook）"),
    (r"instagram\.com", "Instagram", "元の投稿を見る（Instagram）"),
    (r"goguynet\.jp", "号外NET 伊東・伊豆・熱海・伊豆の国", "元の記事を見る"),
    (r"izu-np\.co\.jp", "伊豆新聞", "元の記事を見る"),
]
# 既定では掲載しないサイト（○ を付けた行だけ載せる）。
# 伊豆新聞は Muse がイベント名でタイトルを書くようになったので、対象から外した
EXCLUDE_BY_DEFAULT: list[str] = []

TIME_RE = re.compile(r"\d{1,2}:\d{2}(?:\s*(?:[〜～~-]|と|、)\s*\d{1,2}:\d{2})*(?:\s*[（(]開場\s*\d{1,2}:\d{2}[)）])?")


def _source(url: str) -> tuple[str, str]:
    for pat, name, label in SOURCES:
        if re.search(pat, url):
            return name, label
    host = urlparse(url).netloc or "掲載元"
    return host, "元の情報を見る"


OVERRIDES = ROOT / "data" / "title_overrides.json"


def load_overrides() -> dict:
    if not OVERRIDES.exists():
        return {}
    return json.loads(OVERRIDES.read_text(encoding="utf-8")).get("overrides", {})


def _similar_title(a: str, b: str) -> bool:
    """同じイベントの書き直しとみなせるほどタイトルが似ているか"""
    import merge

    ka, kb = merge._key(a), merge._key(b)
    if not ka or not kb:
        return ka == kb
    short, long_ = sorted((ka, kb), key=len)
    return (len(short) >= 4 and short in long_) or SequenceMatcher(None, ka, kb, autojunk=False).ratio() >= 0.6


def _latest_rows(rows: list[dict]) -> list[dict]:
    """同じ掲載元URLで、タイトルも似ている行（同じイベントの更新）は、いちばん下（最新）の行だけを使う。
    1つの記事や投稿に複数のイベントが載っている場合は、タイトルが違うので別々に残す"""
    drop = set()
    for i, r in enumerate(rows):
        u = (r.get("掲載元URL") or "").strip()
        if not u:
            continue
        for j in range(i + 1, len(rows)):
            if (rows[j].get("掲載元URL") or "").strip() == u and _similar_title(r.get("タイトル", ""), rows[j].get("タイトル", "")):
                drop.add(i)
                break
    return [r for i, r in enumerate(rows) if i not in drop]


def rows_to_events(rows: list[dict], today: dt.date, parse_dates, categorize, area_of) -> list[dict]:
    events = []
    overrides = load_overrides()
    rows = _latest_rows(rows)
    for i, r in enumerate(rows):
        g = lambda k: unicodedata.normalize("NFKC", (r.get(k) or "")).strip()  # noqa: E731
        title, when, venue, url, flag = g("タイトル"), g("日時"), g("会場"), (r.get("掲載元URL") or "").strip(), g("掲載")
        if flag in ("×", "x", "X", "✕"):
            continue
        ov = overrides.get(url)
        if ov:
            title = ov.get("title", title)
        elif flag not in ("○", "〇", "o", "O") and any(re.search(p, url) for p in EXCLUDE_BY_DEFAULT):
            continue
        # 公開用タブでは、新聞記事の見出しは空欄にしてある（書き換えたタイトルで掲載する）
        if not title:
            continue
        if re.search(r"開催報告|結果報告", title):
            continue
        try:
            base = dt.date.fromisoformat(g("収集日"))
        except ValueError:
            base = today
        dates = parse_dates(when, base)
        if not dates or dates[-1]["end"] < today.isoformat():
            continue
        if re.search(r"[〜～~]\s*$", when):  # 「12月11日〜」のように終了日が書かれていない
            dates[-1]["openEnded"] = True
        m = TIME_RE.search(when)
        src_name, label = _source(url)
        events.append(
            {
                "id": "",
                "title": title[:80],
                "dates": dates,
                "dateText": when[:120],
                "ongoing": False,
                "time": m.group(0) if m else "",
                "venue": venue.split("（")[0][:80] if len(venue) > 40 else venue,
                "area": area_of(venue + " " + title),
                "categories": categorize(title),
                "links": [{"label": label, "url": url}] if url.startswith("http") else [],
                "source": {"name": src_name, "url": ""},
            }
        )
    # idは実行ごとに変わらないよう、タイトルとURLから安定した値にする
    for e in events:
        key = (e["title"] + (e["links"][0]["url"] if e["links"] else "")).encode("utf-8")
        e["id"] = "sheet-" + format(sum(b * (i + 1) for i, b in enumerate(key)) % 10**10, "010d")
    return events


def fetch_rows(url: str) -> list[dict]:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (ito-event-calendar)"})
    with urllib.request.urlopen(req, timeout=30) as res:
        text = res.read().decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text)))


def load_sheet_events(today: dt.date, parse_dates, categorize, area_of, log=print) -> list[dict]:
    def upcoming(evs):
        return [e for e in evs if e["dates"] and e["dates"][-1]["end"] >= today.isoformat()]

    previous = []
    if SNAPSHOT.exists():
        previous = upcoming(json.loads(SNAPSHOT.read_text(encoding="utf-8")).get("events", []))

    url = os.environ.get("SHEET_CSV_URL", "").strip()
    if url:
        try:
            rows = fetch_rows(url)
            fresh = rows_to_events(rows, today, parse_dates, categorize, area_of)
            # Museはシートを毎回入れ替えるので、前回までのイベントも終わるまで残す。
            # ただし、シートに残っていて「×」や対象外になった行は前回分からも消す。
            in_sheet = {(r.get("掲載元URL") or "").strip() for r in rows}
            fresh_ids = {e["id"] for e in fresh}
            fresh_titles = {e["title"] for e in fresh}
            kept = [
                e for e in previous
                if e["id"] not in fresh_ids
                and e["title"] not in fresh_titles
                and not (e["links"] and e["links"][0]["url"] in in_sheet)
            ]
            events = fresh + kept
            SNAPSHOT.write_text(json.dumps({"events": events}, ensure_ascii=False, indent=1), encoding="utf-8")
            log(f"sheet: {len(fresh)} from sheet + {len(kept)} kept from before")
            return events
        except Exception as e:  # noqa: BLE001
            log("sheet fetch failed; using snapshot:", e)
    log(f"sheet snapshot: {len(previous)} events")
    return previous
