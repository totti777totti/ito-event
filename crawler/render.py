"""検索エンジン向けに、イベント情報を index.html に直接書き込む

- これから開かれるイベントの一覧を HTML として書き出す（画面ではプログラムが描き直す）
- Google がイベントとして読み取れるよう、構造化データ（JSON-LD / schema.org の Event）を付ける

crawl.py の最後に呼ばれる。単独でも `python crawler/render.py` で実行できる。
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVENTS = ROOT / "site" / "events.json"
INDEX = ROOT / "site" / "index.html"
SITE_URL = "https://ito-event.planet-law.com/"
JST = dt.timezone(dt.timedelta(hours=9))
WD = "月火水木金土日"

LIST_START, LIST_END = "<!-- STATIC-LIST:START -->", "<!-- STATIC-LIST:END -->"
LD_START, LD_END = "<!-- JSON-LD:START -->", "<!-- JSON-LD:END -->"

MAX_LIST_DAYS = 120  # 一覧に載せるのは、ここまでの日数のうちに始まるもの
MAX_LD_OCCURRENCES = 4  # 1つのイベントにつき構造化データに出す開催回の上限


def _md(iso: str) -> str:
    d = dt.date.fromisoformat(iso)
    return f"{d.month}月{d.day}日({WD[d.weekday()]})"


def _range_text(r: dict) -> str:
    if r.get("openEnded"):
        return f"{_md(r['start'])}〜"
    if r["start"] == r["end"]:
        return _md(r["start"])
    return f"{_md(r['start'])}〜{_md(r['end'])}"


def _when(e: dict, upcoming: list[dict]) -> str:
    if upcoming[0].get("recurring"):
        days = sorted({dt.date.fromisoformat(r["start"]).weekday() for r in e["dates"]})
        return "毎週" + "・".join(WD[d] for d in days) + "曜日"
    if upcoming[0].get("approx"):
        return unicodedata.normalize("NFKC", e.get("dateText", ""))[:30]
    t = "、".join(_range_text(r) for r in upcoming[:4])
    return t + (" ほか" if len(upcoming) > 4 else "")


def _start_time(e: dict) -> str | None:
    """「13:30開場 14:00開演」なら 14:00、「10:00〜15:00」なら 10:00"""
    s = unicodedata.normalize("NFKC", e.get("time") or "")
    m = re.search(r"(\d{1,2}):(\d{2})\s*(?:開演|開始|スタート|start)", s, re.I) or re.search(r"(\d{1,2}):(\d{2})", s)
    if not m or int(m.group(1)) > 23:
        return None
    return f"{int(m.group(1)):02d}:{m.group(2)}"


def _card(e: dict, upcoming: list[dict]) -> str:
    esc = lambda s: html.escape(str(s or ""), quote=True)  # noqa: E731
    meta = "　/　".join(esc(x) for x in (e.get("time"), e.get("venue"), e.get("area")) if x)
    cat = e["categories"][0] if e["categories"] else "その他"
    tags = "".join(f'<span class="tag" data-cat="{esc(c)}">{esc(c)}</span>' for c in e["categories"])
    return (
        f'<article class="card" data-cat="{esc(cat)}">'
        f'<span class="when">{esc(_when(e, upcoming))}</span>'
        f'<h3 class="title">{esc(e["title"])}</h3>'
        + (f'<span class="meta">{meta}</span>' if meta else "")
        + f'<span class="tags">{tags}</span></article>'
    )


def _event_ld(e: dict, r: dict) -> dict:
    t = _start_time(e) if r["start"] == r["end"] else None
    start = f"{r['start']}T{t}:00+09:00" if t else r["start"]
    venue = e.get("venue") or "伊東市内"
    desc = f"{_range_text(r)}、{venue}で開催（静岡県伊東市）。"
    if e.get("time"):
        desc += f"時間：{e['time']}。"
    if e.get("fee"):
        desc += f"料金：{e['fee']}。"
    ld = {
        "@type": "Event",
        "name": e["title"],
        "startDate": start,
        "eventStatus": "https://schema.org/EventScheduled",
        "eventAttendanceMode": "https://schema.org/OfflineEventAttendanceMode",
        "location": {
            "@type": "Place",
            "name": venue,
            "address": {
                "@type": "PostalAddress",
                "addressLocality": "伊東市",
                "addressRegion": "静岡県",
                "addressCountry": "JP",
            },
        },
        "description": desc,
        "image": [SITE_URL + "ogp.png"],
        "url": (e.get("links") or [{"url": SITE_URL}])[0]["url"],
    }
    if not r.get("openEnded"):
        ld["endDate"] = r["end"]
    return ld


def build(events: list[dict], today: dt.date) -> tuple[str, str]:
    today_iso = today.isoformat()
    limit_iso = (today + dt.timedelta(days=MAX_LIST_DAYS)).isoformat()

    rows = []
    for e in events:
        upcoming = [r for r in e["dates"] if r["end"] >= today_iso]
        if not upcoming or upcoming[0]["start"] > limit_iso:
            continue
        rows.append((bool(upcoming[0].get("recurring")), max(upcoming[0]["start"], today_iso), e, upcoming))
    rows.sort(key=lambda x: (x[0], x[1]))

    cards = "\n".join(_card(e, up) for _, _, e, up in rows)
    static_list = (
        f'<div><h2>これからの伊東市のイベント（{len(rows)}件）</h2>\n'
        f'<div class="card-list">\n{cards}\n</div></div>'
    )

    graph: list[dict] = [
        {
            "@type": "WebSite",
            "@id": SITE_URL + "#website",
            "url": SITE_URL,
            "name": "伊東市イベントカレンダー",
            "inLanguage": "ja",
            "publisher": {"@id": SITE_URL + "#publisher"},
        },
        {
            "@type": "Organization",
            "@id": SITE_URL + "#publisher",
            "name": "プラネット行政書士事務所",
            "url": "https://planet-law.com/",
        },
    ]
    for recurring, _, e, upcoming in rows:
        if recurring or e.get("ongoing"):
            continue  # 毎週の定期開催・通年のものは個別のイベントとしては出さない
        for r in [r for r in upcoming if not r.get("approx")][:MAX_LD_OCCURRENCES]:
            graph.append(_event_ld(e, r))
    ld = json.dumps({"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False, indent=1)
    ld = ld.replace("</", "<\\/")  # script タグを閉じてしまわないように
    return static_list, f'<script type="application/ld+json">\n{ld}\n</script>'


def _replace(s: str, start: str, end: str, body: str) -> str:
    i, j = s.index(start) + len(start), s.index(end)
    return s[:i] + "\n" + body + "\n" + s[j:]


def main(today: dt.date | None = None) -> None:
    today = today or dt.datetime.now(JST).date()
    data = json.loads(EVENTS.read_text(encoding="utf-8"))
    static_list, ld = build(data["events"], today)
    page = INDEX.read_text(encoding="utf-8")
    page = _replace(page, LIST_START, LIST_END, static_list)
    page = _replace(page, LD_START, LD_END, ld)
    INDEX.write_text(page, encoding="utf-8")
    n_ev = ld.count('"@type": "Event"')
    print(f"render: wrote {static_list.count('<article')} cards and {n_ev} events to index.html")


if __name__ == "__main__":
    main()
