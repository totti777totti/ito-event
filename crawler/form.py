"""掲載依頼フォームで承認（OK）されたイベントの取り込み

data/form_events.json は、スプレッドシートの Apps Script（gas/受付フォーム.gs）が
「承認」列で OK になった行だけを書き出して GitHub に保存するファイル。
担当者名・メール・電話番号は含まれない。
"""
from __future__ import annotations

import datetime as dt
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FORM_FILE = ROOT / "data" / "form_events.json"


def _d(s: str) -> dt.date | None:
    try:
        return dt.date.fromisoformat(s[:10])
    except (ValueError, TypeError):
        return None


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "")
    return re.sub(r"[\s「」『』【】()（）〜~・、。!！?？\-ー―]", "", s).lower()


def apply_hidden(events: list[dict], log=print) -> list[dict]:
    """掲載停止の依頼で「非表示にする」になったイベントを除く（イベント名で照合）"""
    if not FORM_FILE.exists():
        return events
    hidden = [_norm(t) for t in json.loads(FORM_FILE.read_text(encoding="utf-8")).get("hiddenTitles", [])]
    hidden = [h for h in hidden if len(h) >= 3]
    if not hidden:
        return events
    kept = []
    for e in events:
        t = _norm(e.get("title", ""))
        if any(h == t or (len(h) >= 5 and (h in t or t in h)) for h in hidden):
            log(f"hidden by request: {e.get('title')}")
            continue
        kept.append(e)
    return kept


def load_form_events(today: dt.date, parse_dates, categorize, area_of, valid_cats, log=print) -> list[dict]:
    if not FORM_FILE.exists():
        return []
    raw = json.loads(FORM_FILE.read_text(encoding="utf-8")).get("events", [])
    out = []
    for r in raw:
        start = _d(r.get("start", ""))
        if not start or not r.get("title"):
            continue
        end = _d(r.get("end", "")) or start
        if end < start:
            end = start
        dates = [{"start": start.isoformat(), "end": end.isoformat()}]
        if r.get("otherDates"):
            dates += parse_dates(r["otherDates"], start)
        dates = sorted({(d["start"], d["end"]): d for d in dates}.values(), key=lambda d: d["start"])
        if dates[-1]["end"] < today.isoformat():
            continue

        cats = [c for c in r.get("categories", []) if c in valid_cats] or categorize(r["title"])
        url = r.get("url", "").strip()
        out.append(
            {
                "id": r.get("id") or f"form-{start.isoformat()}-{len(out)}",
                "title": r["title"][:80],
                "dates": dates,
                "dateText": "",
                "ongoing": False,
                "time": r.get("time", "")[:60],
                "venue": r.get("venue", "")[:80],
                "area": area_of(" ".join([r.get("venue", ""), r.get("address", ""), r["title"]])),
                "categories": cats,
                "summary": r.get("summary", "")[:120],
                "fee": r.get("fee", "")[:60],
                "organizer": r.get("organizer", "")[:60],
                "links": [{"label": "公式サイト・SNS", "url": url}] if re.match(r"https?://", url) else [],
                "source": {"name": "主催者からの掲載依頼", "url": ""},
            }
        )
    log(f"form: {len(out)} approved events")
    return out
