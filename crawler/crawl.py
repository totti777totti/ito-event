"""伊東市イベントカレンダー用クローラー（標準ライブラリのみ）

方針（リスクの低い掲載方法）
- 取得するのは「事実情報」だけ：イベント名・開催日・時間・会場・公式サイトURL
- 説明文・写真・イラストは取得も掲載もしない
- カテゴリ・エリアは当サイト独自の分類（キーワードから自動判定）
- アクセスは1リクエストごとに数秒あけ、1日1回だけ巡回する
- 伊東市公式サイトは extra_sources.py、index.html への書き出しは render.py、情報源をまたいだ重複の統合は merge.py
- 伊豆・伊東観光ガイドはリンク先をトップページとするよう求めているため、
  許諾を得るまでは個別ページへのディープリンクはしない（DEEP_LINK_ALLOWED）

使い方:  python crawler/crawl.py   → site/events.json を出力
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import sys
import time
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "events.json"
MANUAL = ROOT / "data" / "manual_events.json"

UA = "Mozilla/5.0 (compatible; ito-event-calendar/1.0; +https://ito-event.planet-law.com/about.html)"
WAIT_SEC = 3.0
JST = dt.timezone(dt.timedelta(hours=9))

# ---- 情報源の設定 -------------------------------------------------------
ITOSPA = {
    "name": "伊豆・伊東観光ガイド（伊東観光協会）",
    "top": "https://itospa.com/",
    "list_pages": [
        "https://itospa.com/event/index_1_1______0_.html",
        "https://itospa.com/event/index_2_1______0_.html",
    ],
    "detail_base": "https://itospa.com/event/",
    # 観光協会から個別ページへのリンク許諾を得たら True にする
    "DEEP_LINK_ALLOWED": False,
}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        b = r.read()
        cs = r.headers.get_content_charset()
    if not cs:
        m = re.search(rb'charset=["\']?([\w-]+)', b[:3000])
        cs = m.group(1).decode() if m else "utf-8"
    time.sleep(WAIT_SEC)
    return b.decode(cs, "replace")


def clean(s: str) -> str:
    s = re.sub(r"(?s)<br\s*/?>", " ", s)
    s = re.sub(r"(?s)<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


# ---- 日付の解析 ---------------------------------------------------------
TOKEN = re.compile(
    r"(?P<y>\d{4})\s*年"
    r"|(?P<md_m>\d{1,2})\s*[月/]\s*(?P<md_d>\d{1,2})(?!\d)\s*日?"
    r"|(?P<m>\d{1,2})\s*月"
    r"|(?P<d>\d{1,2})(?![\d:：])\s*(?:日|(?=[、・,，～〜~\s]|$))"
    r"|(?P<range>[～〜~])"
)


def parse_dates(text: str, today: dt.date) -> list[dict]:
    """「2026年10月11日（日）、11月7日（土）」「９月２５日〜２７日」などを
    [{start, end}] に変換する。年がなければ今日以降で最も近い年を補う。"""
    s = unicodedata.normalize("NFKC", text)
    s = re.sub(r"[（(][^）)]*[）)]", " ", s)  # (日) (予定) などを除去
    s = s.replace("【", " ").replace("】", " ")
    s = re.sub(r"\d{1,2}:\d{2}", " ", s)  # 時刻は除外
    s = s.split("※")[0]

    cur_y: int | None = None
    explicit_year = bool(re.search(r"\d{4}\s*年", s))
    cur_m: int | None = None
    items: list[list[dt.date]] = []
    pending_range = False

    def add(m: int, d: int):
        nonlocal cur_y, pending_range
        if not (1 <= m <= 12 and 1 <= d <= 31):
            return
        y = cur_y if cur_y else today.year
        try:
            date = dt.date(y, m, d)
        except ValueError:
            return
        # 年の繰り上げ（12月→1月 など）
        if items and date < items[-1][-1] - dt.timedelta(days=1):
            try:
                date = dt.date(date.year + 1, m, d)
            except ValueError:
                return
            cur_y = date.year
        if pending_range and items:
            items[-1] = [items[-1][0], date]
            pending_range = False
        else:
            items.append([date, date])

    for t in TOKEN.finditer(s):
        if t.group("y"):
            cur_y = int(t.group("y"))
        elif t.group("md_m"):
            cur_m = int(t.group("md_m"))
            add(cur_m, int(t.group("md_d")))
        elif t.group("m"):
            cur_m = int(t.group("m"))
        elif t.group("d"):
            if cur_m is not None:
                add(cur_m, int(t.group("d")))
        elif t.group("range"):
            pending_range = True

    # 年の記載がない場合：「毎年11月10日」のような定例日は翌年に回す。
    # それ以外（曜日つきで前年の日程が残っている等）は日付を確定できないので
    # カレンダーには載せず「日程要確認」として扱う。
    if items and not explicit_year and items[-1][-1] < today:
        if "毎年" in s:
            items = [[_add_year(a), _add_year(b)] for a, b in items]
        else:
            items = []

    out = [{"start": a.isoformat(), "end": b.isoformat()} for a, b in items if b >= a]
    return out or parse_approx(s, today) or parse_weekly(s, today)


JUN = {"上旬": (1, 10), "中旬": (11, 20), "下旬": (21, 31)}


def _month_end(y: int, m: int) -> int:
    return ((dt.date(y + (m == 12), m % 12 + 1, 1)) - dt.timedelta(days=1)).day


def parse_approx(s: str, today: dt.date) -> list[dict]:
    """「2027年2月中旬～3月上旬」「3月下旬」→ おおよその期間（approx=True）"""
    hits = re.findall(r"(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(上旬|中旬|下旬)", s)
    if not hits:
        return []
    y = int(hits[0][0]) if hits[0][0] else today.year
    pts = []
    for yy, m, j in hits:
        y = int(yy) if yy else y
        m = int(m)
        lo, hi = JUN[j]
        pts.append((dt.date(y, m, lo), dt.date(y, m, min(hi, _month_end(y, m)))))
    start, end = pts[0][0], pts[-1][1]
    if end < start:
        end = end.replace(year=end.year + 1)
    if end < today and not re.search(r"\d{4}\s*年", s):
        return []
    return [{"start": start.isoformat(), "end": end.isoformat(), "approx": True}]


WEEKDAYS = "月火水木金土日"


def parse_weekly(s: str, today: dt.date) -> list[dict]:
    """「毎週土日」「毎週土・日曜日」→ 今後26週分の該当曜日（recurring=True）"""
    m = re.search(r"毎週\s*([月火水木金土日・、\s]+)", s)
    if not m:
        return []
    wds = {WEEKDAYS.index(c) for c in m.group(1) if c in WEEKDAYS}
    out = []
    for i in range(26 * 7):
        d = today + dt.timedelta(days=i)
        if d.weekday() in wds:
            out.append({"start": d.isoformat(), "end": d.isoformat(), "recurring": True})
    return out


def _add_year(d: dt.date) -> dt.date:
    try:
        return d.replace(year=d.year + 1)
    except ValueError:
        return d.replace(year=d.year + 1, day=28)


# ---- 独自の分類 ---------------------------------------------------------
CATEGORIES = [
    ("花火", r"花火"),
    ("祭り", r"祭|まつり|よさこい"),
    ("市・マルシェ", r"市$|朝市|露天市|マルシェ|わくわく市|めちゃくちゃ市"),
    ("ライトアップ", r"イルミ|あかり|ライトアップ|竹あかり"),
    ("スポーツ", r"マラソン|競走|まくら投げ|サイクル|トライアスロン|ウォーク|ウォーキング|駅伝|サッカー|カップ|CUP"),
    ("体験", r"体験|地引網|狩り|ウォータ"),
    ("花・自然", r"桜|さくら|サクラ|つばき|椿|ほたる|たけのこ|みかん|紅葉|山焼き|観月|つつじ|あじさい|梅"),
    ("文化・クラフト", r"按針|クラフト|アート|美術|箸|伝統|文化|展示|特別展|企画展|ビエンナーレ|ギャラリー|文豪|西陣"),
    ("講座・交流", r"セミナー|講演|教室|エクササイズ|集会|交流会|トーク|講座|勉強会"),
    ("グルメ・出店", r"出店|レモネード|からあげ|グルメ|カフェ|フード"),
    ("音楽・ナイト", r"DJ|ライブ|コンサート|演奏会|Groove|踊ら|ナイト|音楽|ダンス|Dance|Music"),
]

AREAS = [
    ("宇佐美", r"宇佐美"),
    ("伊豆高原", r"伊豆高原|八幡野|大室|富戸|池|十足|吉田|荻|赤沢|城ヶ崎|城ケ崎|一碧湖"),
    ("川奈", r"川奈"),
]


def categorize(title: str) -> list[str]:
    cats = [name for name, pat in CATEGORIES if re.search(pat, title)]
    return cats or ["その他"]


def area_of(text: str) -> str:
    for name, pat in AREAS:
        if re.search(pat, text):
            return name
    return "伊東市街地"


# ---- 伊豆・伊東観光ガイド ----------------------------------------------
LIST_ITEM = re.compile(
    r'<h3><a href="(detail_(\d+)\.html)"[^>]*>(.*?)</a></h3>.*?<time>(.*?)</time>', re.S
)
DL_ROW = re.compile(r"<dt>(.*?)</dt>\s*<dd>(.*?)</dd>", re.S)


def crawl_itospa(today: dt.date) -> list[dict]:
    src = ITOSPA
    seen: dict[str, tuple[str, str]] = {}
    for url in src["list_pages"]:
        try:
            page = fetch(url)
        except Exception as e:  # noqa: BLE001
            log("list fetch failed", url, e)
            continue
        for href, eid, title, tm in LIST_ITEM.findall(page):
            seen.setdefault(eid, (clean(title), clean(tm)))
    log(f"itospa: {len(seen)} events in list")

    events = []
    for eid, (title, date_text) in seen.items():
        detail_url = src["detail_base"] + f"detail_{eid}.html"
        info: dict[str, str] = {}
        official = None
        try:
            d = fetch(detail_url)
            sec = d[d.find('id="detailInformation"'):]
            sec = sec[: sec.find("</section>")]
            for k, v in DL_ROW.findall(sec):
                key = clean(k)
                info[key] = clean(v)
                if "公式" in key:
                    m = re.search(r'href="(https?://[^"]+)"', v)
                    if m and "itospa.com" not in m.group(1):
                        official = m.group(1)
        except Exception as e:  # noqa: BLE001
            log("detail fetch failed", detail_url, e)

        dates = parse_dates(date_text, today)
        if not dates and info.get("開催日"):
            dates = parse_dates(info["開催日"], today)
            date_text = info["開催日"]

        nf = lambda x: unicodedata.normalize("NFKC", x).split("※")[0].strip()  # noqa: E731
        venue = nf(info.get("会場名", ""))[:80]
        time_text = nf(info.get("開催時間", ""))[:60]
        title = unicodedata.normalize("NFKC", title)
        address = info.get("住所", "")

        links = []
        if official:
            links.append({"label": "公式サイト", "url": official})
        if src["DEEP_LINK_ALLOWED"]:
            links.append({"label": "伊豆・伊東観光ガイドで詳細を見る", "url": detail_url})

        events.append(
            {
                "id": f"itospa-{eid}",
                "title": title,
                "dates": dates,
                "dateText": date_text[:120],
                "ongoing": not dates and bool(re.search(r"開催中|通年|常設|毎日(?!曜)", date_text)),
                "time": time_text,
                "venue": venue,
                "area": area_of(venue + " " + address + " " + title),
                "categories": categorize(title),
                "links": links,
                "source": {"name": src["name"], "url": src["top"]},
            }
        )
    return events


# ---- 手動登録（主催者からの掲載依頼など） -------------------------------
def load_manual() -> list[dict]:
    if not MANUAL.exists():
        return []
    data = json.loads(MANUAL.read_text(encoding="utf-8"))
    out = []
    for i, e in enumerate(data.get("events", [])):
        e = dict(e)
        e.setdefault("id", f"manual-{i}")
        e.setdefault("categories", categorize(e.get("title", "")))
        e.setdefault("area", area_of(e.get("venue", "") + e.get("title", "")))
        e.setdefault("links", [])
        e.setdefault("source", {"name": "主催者からの掲載依頼", "url": ""})
        e.setdefault("dateText", "")
        e.setdefault("time", "")
        e.setdefault("venue", "")
        out.append(e)
    return out


HIDDEN = ROOT / "data" / "hidden.json"
CAT_OVERRIDES = ROOT / "data" / "category_overrides.json"


def apply_category_overrides(events: list[dict], log=print) -> None:
    """「サイト掲載一覧」タブで手直しした分類に置き換える。IDが変わっても効くよう、イベント名でも照合する"""
    import merge

    if not CAT_OVERRIDES.exists():
        return
    items = json.loads(CAT_OVERRIDES.read_text(encoding="utf-8")).get("items", [])
    valid = {name for name, _ in CATEGORIES} | {"その他"}
    by_id = {it["id"]: it for it in items}
    by_key = {merge._key(it.get("title", "")): it for it in items if merge._key(it.get("title", ""))}
    for e in events:
        it = by_id.get(e["id"]) or by_key.get(merge._key(e["title"]))
        if not it:
            continue
        cats = [c for c in it.get("categories", []) if c in valid]
        if cats and cats != e["categories"]:
            log(f"category fixed: {e['title']} {e['categories']} -> {cats}")
            e["categories"] = cats


def apply_listing_hidden(events: list[dict], log=print) -> list[dict]:
    """「サイト掲載一覧」タブで ✕ を付けたイベントを除く。IDが変わっても外れないよう、イベント名でも照合する"""
    import merge

    if not HIDDEN.exists():
        return events
    h = json.loads(HIDDEN.read_text(encoding="utf-8"))
    ids = set(h.get("ids", []))
    keys = {k for k in (merge._key(t) for t in h.get("titles", [])) if k}
    kept = []
    for e in events:
        if e["id"] in ids or merge._key(e["title"]) in keys:
            log(f"hidden in listing: {e['title']}")
            continue
        kept.append(e)
    return kept


FIRST_SEEN = ROOT / "data" / "first_seen.json"


def mark_first_seen(events: list[dict], today: dt.date) -> None:
    """各イベントに addedAt（初めて掲載した日）を付ける。
    同じイベントのIDが変わっても新着扱いにならないよう、イベント名でも照合する"""
    import merge

    seen = {"ids": {}, "titles": {}}
    if FIRST_SEEN.exists():
        seen = json.loads(FIRST_SEEN.read_text(encoding="utf-8"))
    for e in events:
        key = merge._key(e["title"])
        date = seen["ids"].get(e["id"]) or (seen["titles"].get(key) if key else None) or today.isoformat()
        e["addedAt"] = date
        seen["ids"].setdefault(e["id"], date)
        if key:
            seen["titles"].setdefault(key, date)
    FIRST_SEEN.write_text(json.dumps(seen, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")


def main():
    today = dt.datetime.now(JST).date()
    events = []
    try:
        events += crawl_itospa(today)
    except Exception as e:  # noqa: BLE001
        log("itospa crawl failed:", e)

    if not events and OUT.exists():
        # 取得に失敗したら前回のデータを残す（サイトを空にしない）
        log("no events crawled; keeping previous itospa data")
        prev = json.loads(OUT.read_text(encoding="utf-8"))
        events = [e for e in prev.get("events", []) if e["id"].startswith("itospa-")]

    # 伊東市公式サイト（extra_sources.py）
    import extra_sources

    H = {"fetch": fetch, "log": log, "parse_dates": parse_dates, "categorize": categorize, "area_of": area_of}
    for name, crawler in (("city", extra_sources.crawl_city),):
        try:
            events += crawler(today, H)
        except Exception as e:  # noqa: BLE001
            log(f"{name} crawl failed:", e)
            if OUT.exists():  # 失敗したら前回の分を残す
                prev = json.loads(OUT.read_text(encoding="utf-8")).get("events", [])
                events += [e for e in prev if e["id"].startswith(name + "-")]

    try:
        import sheet  # 同じフォルダの sheet.py

        events += sheet.load_sheet_events(today, parse_dates, categorize, area_of, log)
    except Exception as e:  # noqa: BLE001
        log("sheet load failed:", e)

    try:
        import form  # 同じフォルダの form.py（掲載依頼フォームで承認されたもの）

        valid = {name for name, _ in CATEGORIES} | {"その他"}
        events += form.load_form_events(today, parse_dates, categorize, area_of, valid, log)
    except Exception as e:  # noqa: BLE001
        log("form load failed:", e)

    events += load_manual()

    # 掲載停止の依頼で「非表示にする」になったものを除く
    try:
        import form

        events = form.apply_hidden(events, log)
    except Exception as e:  # noqa: BLE001
        log("hidden filter failed:", e)

    # 日程が確定していないもの（開催中・通年を除く）は掲載しない
    events = [e for e in events if e["dates"] or e.get("ongoing")]

    # 情報源をまたいだ重複を1件にまとめる
    try:
        import merge

        events = merge.merge_duplicates(events, log)
    except Exception as e:  # noqa: BLE001
        log("merge failed:", e)

    # シートの「サイト掲載一覧」タブの「分類の手直し」を反映する（data/category_overrides.json も Apps Script が書く）
    try:
        apply_category_overrides(events, log)
    except Exception as e:  # noqa: BLE001
        log("category overrides failed:", e)

    # シートの「サイト掲載一覧」タブで ✕ を付けたものを除く（data/hidden.json は Apps Script が書く）
    try:
        events = apply_listing_hidden(events, log)
    except Exception as e:  # noqa: BLE001
        log("listing hidden failed:", e)

    # 1年以上前に終わったものは除外
    cutoff = today - dt.timedelta(days=365)
    events = [e for e in events if not e["dates"] or e["dates"][-1]["end"] >= cutoff.isoformat()]

    # 新着の判定用に、各イベントを初めて掲載した日を付ける
    try:
        mark_first_seen(events, today)
    except Exception as e:  # noqa: BLE001
        log("first_seen failed:", e)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(
            {"updatedAt": dt.datetime.now(JST).isoformat(timespec="minutes"), "events": events},
            ensure_ascii=False,
            indent=1,
        ),
        encoding="utf-8",
    )
    log(f"wrote {len(events)} events -> {OUT}")

    # 検索エンジン向けに、イベント一覧と構造化データを index.html に書き込む
    try:
        import render

        render.main(today)
    except Exception as e:  # noqa: BLE001
        log("render failed:", e)


if __name__ == "__main__":
    main()
