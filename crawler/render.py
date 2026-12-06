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
WEEK = ROOT / "site" / "week.html"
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


# ---- 今週のイベント（共有用ページ site/week.html） ----------------------------
WEEK_DAYS = 7
LONG_DAYS = 7  # これより長く続くものは「期間中」の欄にまとめる


def _week_card(e: dict, when: str) -> str:
    esc = lambda s: html.escape(str(s or ""), quote=True)  # noqa: E731
    meta = "　/　".join(esc(x) for x in (when, e.get("time"), e.get("venue")) if x)
    cat = e["categories"][0] if e["categories"] else "その他"
    tags = "".join(f'<span class="tag" data-cat="{esc(c)}">{esc(c)}</span>' for c in e["categories"])
    return (
        f'<article class="card" data-cat="{esc(cat)}">'
        f'<h3 class="title"><a href="./?e={esc(e["id"])}">{esc(e["title"])}</a></h3>'
        + (f'<span class="meta">{meta}</span>' if meta else "")
        + f'<span class="tags">{tags}</span></article>'
    )


def build_week(events: list[dict], today: dt.date) -> str:
    days = [today + dt.timedelta(days=i) for i in range(WEEK_DAYS)]
    first, last = days[0].isoformat(), days[-1].isoformat()
    per_day: dict[str, list[str]] = {d.isoformat(): [] for d in days}
    ongoing: list[tuple[str, str]] = []
    for e in events:
        rs = [r for r in e["dates"] if r["start"] <= last and r["end"] >= first and not r.get("approx")]
        if not rs:
            continue
        long_ = e.get("ongoing") or any(
            r.get("recurring") or r.get("openEnded")
            or (dt.date.fromisoformat(r["end"]) - dt.date.fromisoformat(r["start"])).days >= LONG_DAYS
            for r in rs
        )
        if long_:
            when = "毎週" if rs[0].get("recurring") else _range_text(rs[0])
            ongoing.append((e["title"], _week_card(e, when)))
            continue
        for r in rs:
            d = dt.date.fromisoformat(max(r["start"], first))
            end = dt.date.fromisoformat(min(r["end"], last))
            while d <= end:
                per_day[d.isoformat()].append(_week_card(e, ""))
                d += dt.timedelta(days=1)

    title = f"今週の伊東市のイベント（{_md(first)}〜{_md(last)}）"
    sections = []
    for d in days:
        cards = per_day[d.isoformat()]
        label = ("今日 " if d == today else "") + _md(d.isoformat())
        body = "\n".join(cards) if cards else '<p class="muted">掲載中のイベントはありません</p>'
        sections.append(f'<section class="week-day"><h2>{label}</h2>\n<div class="card-list">\n{body}\n</div></section>')
    if ongoing:
        body = "\n".join(c for _, c in sorted(ongoing))
        sections.append(f'<section class="week-day"><h2>期間中・毎週のイベント</h2>\n<div class="card-list">\n{body}\n</div></section>')
    n = sum(len(v) for v in per_day.values())
    desc = f"{_md(first)}〜{_md(last)}に静岡県伊東市で開かれるイベント・祭り・催しの一覧（毎日更新）。"
    return WEEK_TEMPLATE.format(title=html.escape(title), desc=html.escape(desc), sections="\n".join(sections), n=n,
                                updated=f"{today.month}月{today.day}日")


WEEK_TEMPLATE = """<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}｜伊東市イベントカレンダー</title>
<meta name="description" content="{desc}運営：プラネット行政書士事務所">
<link rel="canonical" href="https://ito-event.planet-law.com/week.html">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:type" content="website">
<meta property="og:url" content="https://ito-event.planet-law.com/week.html">
<meta property="og:site_name" content="伊東市イベントカレンダー">
<meta property="og:locale" content="ja_JP">
<meta property="og:image" content="https://ito-event.planet-law.com/ogp.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='7' fill='%230e6e8c'/><path d='M4 21c4-4 8 4 12 0s8 4 12 0v7H4z' fill='%23fff'/><circle cx='22' cy='10' r='4' fill='%23ffb347'/></svg>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Zen+Maru+Gothic:wght@500;700&family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#0e6e8c">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="apple-mobile-web-app-title" content="伊東イベント">
<link rel="stylesheet" href="style.css?v=20261206b">
</head>
<body>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="./">
      <span class="brand-mark" aria-hidden="true"></span>
      <span>
        <span class="brand-name">伊東市イベントカレンダー</span>
        <span class="brand-sub">非公式・非営利・非広告・ボランティア運営</span>
      </span>
    </a>
    <nav class="header-nav">
      <a href="./">カレンダーへ</a>
    </nav>
  </div>
</header>

<main class="wrap week-page">
  <h1>{title}</h1>
  <p class="muted">今日から7日間のイベントです（{updated}更新・{n}件）。イベント名を押すと詳しい情報を表示します。中止・変更の場合があるため、お出かけ前に主催者の最新情報をご確認ください。</p>
{sections}
  <p><a class="btn" href="./">カレンダーで全部のイベントを見る</a></p>
</main>

<footer class="site-footer">
  <div class="wrap footer-inner">
    <div>
      <p class="footer-title">伊東市イベントカレンダー（非公式）</p>
      <p>運営：<a href="https://planet-law.com/" rel="noopener">プラネット行政書士事務所</a>（地域貢献活動として運営）</p>
    </div>
    <nav class="footer-links"><a href="about.html">このサイトについて・免責事項</a></nav>
  </div>
</footer>
<script src="config.js"></script>
</body>
</html>
"""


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
    WEEK.write_text(build_week(data["events"], today), encoding="utf-8")
    n_ev = ld.count('"@type": "Event"')
    print(f"render: wrote {static_list.count('<article')} cards and {n_ev} events to index.html")


if __name__ == "__main__":
    main()
