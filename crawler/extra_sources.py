"""追加の情報源：伊東市公式サイト・伊東商工会議所

どちらも取得するのは事実情報（イベント名・日程・時間・会場・料金）だけ。
紹介文・写真・問い合わせ先（個人名・電話番号）は取得も掲載もしない。

伊東市公式サイト
- 新着ページ一覧（index.update.json）のうち「イベント」タグの付いたページと、
  教育委員会後援イベントの紹介ページ（文化・芸術／スポーツ）を読む
- 新着一覧は最新100件だけなので、一度見つけたページは data/city_pages.json に
  覚えておき、開催日が過ぎるまで毎日読み直す
- リンクについて：トップページ以外も原則自由（新しいタブで開くこと）

伊東商工会議所
- WordPressの公開API（/wp-json/wp/v2/posts）で新着記事を読む
- 誰でも参加できるセミナー・交流会だけを対象にし、会員限定・募集・採用・制度の案内は除く
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CITY_PAGES = ROOT / "data" / "city_pages.json"
CCI_EVENTS = ROOT / "data" / "cci_events.json"

CITY = {
    "name": "伊東市公式サイト",
    "top": "https://www.city.ito.shizuoka.jp/",
    "feed": "https://www.city.ito.shizuoka.jp/index.update.json",
    # 教育委員会後援イベントの紹介（毎回読む）
    "fixed_pages": {
        "https://www.city.ito.shizuoka.jp/gyosei/bunka_sports/13358.html": "文化・芸術イベント",
        "https://www.city.ito.shizuoka.jp/gyosei/bunka_sports/13360.html": "スポーツイベント",
    },
    "skip_title": r"協議会|委員会|議事録|審議会|募集情報|申込期間|事故|スケジュールのお知らせ",
    "max_pages": 30,
}

CCI = {
    "name": "伊東商工会議所",
    "top": "https://ito-cci.or.jp/",
    "api": "https://ito-cci.or.jp/wp-json/wp/v2/posts?per_page=20&_fields=id,title,link,content",
    "want_title": r"開催|セミナー|講演|講座|交流会|経営塾|説明会|勉強会",
    "skip_title": r"会員親睦|部会員|会員限定|採用|助成|検定|規程|報告|募集",
}

OUTSIDE = r"小田原|神奈川|東京|熱海|伊豆市|伊豆の国|東伊豆|河津|下田|三島|沼津|函南|静岡市|浜松|富士"
DATE_LABELS = r"開催日時|開催日|開催期間|日時|日程|期間|会期"
VENUE_LABELS = r"開催場所|実施場所|会場|場所"
TIME_LABELS = r"時間|開催時間"
FEE_LABELS = r"観覧料|入場料又は参加料|入場料|参加料|参加費|受講料|料金"


def _nfkc(s: str) -> str:
    return unicodedata.normalize("NFKC", s or "")


def to_seireki(s: str) -> str:
    """令和8年 → 2026年。「から」「まで」も日付の範囲として読めるようにする"""
    s = _nfkc(s)
    s = re.sub(r"令和\s*(\d+|元)\s*年", lambda m: f"{2018 + (1 if m.group(1) == '元' else int(m.group(1)))}年", s)
    s = re.sub(r"(日|\))\s*から", r"\1〜", s)
    return s.replace("まで", "")


def html_lines(fragment: str) -> list[str]:
    t = re.sub(r"(?is)<(script|style)\b.*?</\1>", "", fragment)
    t = re.sub(r"(?i)<br\s*/?>|</(p|div|li|tr|h\d|dt|dd)>", "\n", t)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    return [re.sub(r"\s+", " ", x).strip() for x in t.split("\n") if x.strip()]


def labeled(lines: list[str], labels: str, max_lines: int = 1) -> str:
    """「期間：〇〇」または「◎日時」の次の行 のような、見出しつきの値を探す"""
    pat = re.compile(rf"^[◎●■◆・\s]*(?:{labels})\s*(?:[:：]\s*(.*))?$")
    for i, line in enumerate(lines):
        m = pat.match(_nfkc(line))
        if not m:
            continue
        vals = [m.group(1).strip()] if m.group(1) else []
        j = i + 1
        while len(vals) < max_lines and j < len(lines) and not re.match(r"^[◎●■◆]|^\S{1,8}[:：]", _nfkc(lines[j])):
            vals.append(lines[j].strip())
            j += 1
        return " / ".join(v for v in vals if v)
    return ""


def time_from(text: str) -> str:
    s = _nfkc(text)
    m = re.search(r"(午前|午後)?\s*\d{1,2}\s*(?:時(?:\s*\d{1,2}\s*分)?|:\d{2})(?:\s*(?:開場|開演|開始|〜|~|-)[^、。]*)?", s)
    return m.group(0).strip()[:40] if m else ""


def clean_title(t: str) -> str:
    s = _nfkc(html.unescape(t)).strip()
    s = re.sub(r"^\(令和[^)]*\)\s*", "", s)
    s = re.sub(r"^【[^】]*】\s*", "", s)
    s = re.sub(r"令和\s*\d+\s*年度\s*", "", s).rstrip("。.!！ 　")
    s = re.sub(r"(の開催日について|の開催について|開催のご案内|開催のお知らせ|を開催します|のご案内|について)$", "", s)
    return s.strip(" 　")


def make_event(eid, title, date_text, venue, time_text, fee, url, link_label, src, today, H, cats=None):
    dates = H["parse_dates"](to_seireki(date_text), today)
    if not dates or dates[-1]["end"] < today.isoformat():
        return None
    span = (dt.date.fromisoformat(dates[-1]["end"]) - dt.date.fromisoformat(dates[0]["start"])).days
    if span > 120 and "毎週" in date_text:
        return None  # 「1年間、毎週1回」のように曜日が読み取れないものは載せない
    venue_full = _nfkc(venue)
    if re.search(OUTSIDE, venue_full) and "伊東" not in venue_full:
        return None  # 伊東市外で開かれるもの
    fee = re.split(r"詳しくは|※", _nfkc(fee))[0].strip()
    if fee.startswith("出品料"):
        fee = ""  # 出品者向けの料金は来場者の料金と紛らわしいので載せない
    if re.search(r"[〜~～]", venue_full):  # 「小田原市(小田原城址公園)〜伊東市(伊東公園)」のような区間
        short_venue = re.sub(r"[（(][^）)]*[）)]", "", venue_full).strip()
    else:
        short_venue = re.split(r"[（(]", venue_full)[0].strip() or venue_full
    return {
        "id": eid,
        "title": title[:80],
        "dates": dates,
        "dateText": _nfkc(date_text)[:120],
        "ongoing": False,
        "time": (_nfkc(time_text)[:60] if time_text else time_from(date_text)),
        "venue": short_venue[:80],
        "area": H["area_of"](venue_full + " " + title),
        "categories": cats or H["categorize"](title),
        "fee": _nfkc(fee)[:60],
        "links": [{"label": link_label, "url": url}],
        "source": {"name": src["name"], "url": src["top"]},
    }


# ---- 伊東市公式サイト ----------------------------------------------------
TABLE_ROW = re.compile(r"(?is)<tr[^>]*>\s*<t[dh][^>]*>(.*?)</t[dh]>\s*<td[^>]*>(.*?)</td>\s*</tr>")


def city_page_events(url: str, page_name: str, page: str, today, H) -> list[dict]:
    body = page[page.find('id="contents-in"'):]
    for end_mark in ('class="toiawase"', "関連ページ"):
        if end_mark in body:
            body = body[: body.find(end_mark)]
    page_no = re.search(r"/(\d+)\.html", url)
    base_id = f"city-{page_no.group(1) if page_no else abs(hash(url)) % 10**8}"
    link_label = "伊東市のページを見る"
    events = []

    # 紹介ページ型：見出し（h2）ごとに「イベント詳細」の表がある
    sections = re.split(r"(?i)<h2[^>]*>", body)[1:]
    for i, sec in enumerate(sections):
        head = clean_title(" ".join(html_lines(sec[: sec.find("</h2>")])))
        rows = {}
        for k, v in TABLE_ROW.findall(sec):
            key = " ".join(html_lines(k))
            rows[key] = " ".join(html_lines(v))
        get = lambda labels: next((v for k, v in rows.items() if re.fullmatch(labels, _nfkc(k))), "")  # noqa: E731
        date_text = get(DATE_LABELS)
        if not date_text or not head:
            continue
        ev = make_event(f"{base_id}-{i}", head, date_text, get(VENUE_LABELS), get(TIME_LABELS),
                        get(FEE_LABELS), url, link_label, CITY, today, H)
        if ev:
            events.append(ev)
    if events or any(TABLE_ROW.search(s) for s in sections):
        return events

    # 単独ページ型：「期間：」「場所：」などの行がある
    lines = html_lines(body)
    date_text = labeled(lines, DATE_LABELS)
    if not date_text:
        return []
    ev = make_event(base_id, clean_title(page_name), date_text, labeled(lines, VENUE_LABELS),
                    labeled(lines, TIME_LABELS), labeled(lines, FEE_LABELS, 2), url, link_label, CITY, today, H)
    return [ev] if ev else []


def crawl_city(today, H) -> list[dict]:
    log, fetch = H["log"], H["fetch"]
    known = {}
    if CITY_PAGES.exists():
        known = json.loads(CITY_PAGES.read_text(encoding="utf-8")).get("pages", {})
    pages = dict(CITY["fixed_pages"])
    try:
        feed = json.loads(fetch(CITY["feed"]).lstrip("﻿"))
        for x in feed:
            if any(t.get("tag_no") == 1 for t in (x.get("tag") or [])) and not re.search(CITY["skip_title"], x["page_name"]):
                pages.setdefault(x["url"], x["page_name"])
    except Exception as e:  # noqa: BLE001
        log("city feed failed:", e)
    for u, n in known.items():
        pages.setdefault(u, n)

    events, still_live = [], {}
    for url, name in list(pages.items())[: CITY["max_pages"]]:
        try:
            evs = city_page_events(url, name, fetch(url), today, H)
        except Exception as e:  # noqa: BLE001
            log("city page failed", url, e)
            if url in known:
                still_live[url] = name  # 一時的な失敗なら次回また読む
            continue
        events += evs
        if evs and url not in CITY["fixed_pages"]:
            still_live[url] = name
    CITY_PAGES.write_text(json.dumps({"pages": still_live}, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"city: {len(events)} events from {len(pages)} pages")
    return events


# ---- 伊東商工会議所 ------------------------------------------------------
def crawl_cci(today, H) -> list[dict]:
    """商工会議所のサイトは GitHub のサーバーからのアクセスを断っている（403）。
    読めたときの結果を data/cci_events.json に残し、読めないときはそこから
    開催日が過ぎていないものを使う（パソコンから実行したときに更新される）"""
    log, fetch = H["log"], H["fetch"]
    try:
        posts = json.loads(fetch(CCI["api"]).lstrip("﻿"))
    except Exception as e:  # noqa: BLE001
        saved = json.loads(CCI_EVENTS.read_text(encoding="utf-8")).get("events", []) if CCI_EVENTS.exists() else []
        events = [ev for ev in saved if ev["dates"] and ev["dates"][-1]["end"] >= today.isoformat()]
        log(f"cci fetch failed ({e}); using {len(events)} saved events")
        return events
    events = []
    for p in posts:
        title = clean_title(p["title"]["rendered"])
        if not re.search(CCI["want_title"], title) or re.search(CCI["skip_title"], title):
            continue
        lines = html_lines(p["content"]["rendered"])
        date_text = labeled(lines, DATE_LABELS)
        if not date_text:
            continue
        ev = make_event(f"cci-{p['id']}", title, date_text, labeled(lines, VENUE_LABELS), "",
                        labeled(lines, FEE_LABELS, 2), p["link"], "伊東商工会議所の案内を見る", CCI, today, H,
                        cats=["講座・交流"])
        if ev:
            events.append(ev)
    CCI_EVENTS.write_text(json.dumps({"events": events}, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"cci: {len(events)} events")
    return events
