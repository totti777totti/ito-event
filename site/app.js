(() => {
  "use strict";

  const CATS = ["花火", "祭り", "市・マルシェ", "グルメ・出店", "ライトアップ", "花・自然", "スポーツ", "体験", "文化・クラフト", "講座・交流", "音楽・ナイト", "その他"];
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const todayIso = iso(today);

  // ---------- 日本の祝日（祝日法に基づいて計算。振替休日・国民の休日を含む） ----------
  const holidayCache = new Map();
  function holidaysOf(y) {
    if (holidayCache.has(y)) return holidayCache.get(y);
    const h = new Map();
    const put = (m, d, name) => h.set(iso(new Date(y, m - 1, d)), name);
    const nthMon = (m, n) => { const w = new Date(y, m - 1, 1).getDay(); return 1 + ((8 - w) % 7) + (n - 1) * 7; };
    const k = y - 1980, q = Math.floor(k / 4);
    put(1, 1, "元日"); put(1, nthMon(1, 2), "成人の日"); put(2, 11, "建国記念の日"); put(2, 23, "天皇誕生日");
    put(3, Math.floor(20.8431 + 0.242194 * k - q), "春分の日"); put(4, 29, "昭和の日");
    put(5, 3, "憲法記念日"); put(5, 4, "みどりの日"); put(5, 5, "こどもの日"); put(7, nthMon(7, 3), "海の日");
    put(8, 11, "山の日"); put(9, nthMon(9, 3), "敬老の日"); put(9, Math.floor(23.2488 + 0.242194 * k - q), "秋分の日");
    put(10, nthMon(10, 2), "スポーツの日"); put(11, 3, "文化の日"); put(11, 23, "勤労感謝の日");
    // 国民の休日：祝日にはさまれた平日（9月の敬老の日と秋分の日の間など）
    for (const key of [...h.keys()]) {
      const d = parse(key); d.setDate(d.getDate() + 2);
      const mid = new Date(d); mid.setDate(d.getDate() - 1);
      if (h.has(iso(d)) && !h.has(iso(mid)) && mid.getDay() !== 0) h.set(iso(mid), "国民の休日");
    }
    // 振替休日：祝日が日曜なら、その後の最初の祝日でない日
    for (const key of [...h.keys()].sort()) {
      const d = parse(key);
      if (d.getDay() !== 0) continue;
      do d.setDate(d.getDate() + 1); while (h.has(iso(d)));
      h.set(iso(d), "振替休日");
    }
    holidayCache.set(y, h);
    return h;
  }
  const holidayName = (d) => holidaysOf(d.getFullYear()).get(iso(d)) || "";

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  const state = {
    y: today.getFullYear(),
    m: today.getMonth(),
    view: store.get("ito-view") === "calendar" ? "calendar" : "list",
    cats: new Set(),
    area: "",
    showRecurring: true,
    selected: null,
    q: "", // キーワード検索
    range: "month", // 今月・今週・今週末・来週末・土日祝・今日・お気に入り のどれを表示しているか（今週＝今日から7日間）
  };

  let EVENTS = [];

  // ---------- お気に入り（この端末のブラウザの中だけに保存。サーバーには送らない） ----------
  // イベントIDと名前を覚える。名前でも照合するのは、出典元の書き換えでIDが変わっても外れないようにするため
  const FAV_KEY = "ito-favs";
  const favKey = (t) => String(t || "").normalize("NFKC").replace(/\s+/g, "");
  let FAVS = (() => { try { return JSON.parse(store.get(FAV_KEY) || "[]"); } catch { return []; } })();
  const isFav = (e) => FAVS.some((f) => f.id === e.id || f.key === favKey(e.title));
  // 最後の開催日（日程のないものは ""）。その日を過ぎたら「終わった」とみなす
  const lastDay = (e) => e.dates.reduce((m, r) => (r.end > m ? r.end : m), "");
  const isEnded = (e) => !!lastDay(e) && lastDay(e) < todayIso;
  // 期間が過ぎたお気に入りを外す（イベント情報を読み込めたときだけ呼ぶ）。
  // 最後の開催日も覚えておく：一覧から消えたあとでも外せて、翌年の同じ名前のイベントに ♥ が付かないようにするため
  function pruneFavs() {
    const kept = [];
    FAVS.forEach((f) => {
      const same = EVENTS.find((e) => e.id === f.id);
      if (!same && f.end && f.end < todayIso) return;
      const hits = same ? [same] : EVENTS.filter((e) => favKey(e.title) === f.key);
      if (hits.length && hits.every(isEnded)) return;
      const { end, ...rest } = f;
      if (!hits.length) kept.push({ ...rest, end: end || todayIso }); // 一覧から消えたもの：明日も無ければ外す
      else if (hits.some((e) => !lastDay(e))) kept.push(rest); // 日程のないものは期限なし
      else kept.push({ ...rest, end: hits.map(lastDay).sort().pop() });
    });
    FAVS = kept;
    store.set(FAV_KEY, JSON.stringify(FAVS));
  }
  function toggleFav(id) {
    const e = EVENTS.find((x) => x.id === id);
    if (!e) return;
    FAVS = isFav(e) ? FAVS.filter((f) => f.id !== e.id && f.key !== favKey(e.title)) : [...FAVS, { id: e.id, key: favKey(e.title), ...(lastDay(e) ? { end: lastDay(e) } : {}) }];
    store.set(FAV_KEY, JSON.stringify(FAVS));
    document.querySelectorAll(`.fav-btn[data-fav="${CSS.escape(id)}"]`).forEach((b) => setFavBtn(b, isFav(e)));
    updateFavCount();
    renderFavNotice();
    if (state.range === "fav") { renderList(); updateAreaCounts(); }
  }
  function setFavBtn(b, on) {
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "お気に入りから外す" : "お気に入りに追加");
    b.title = on ? "お気に入りから外す" : "お気に入りに追加";
    b.textContent = on ? "♥" : "♡";
  }
  // 終わったイベントには ♡ を出さない（付けてもすぐ外れるため）
  const favBtn = (e, cls = "") => isEnded(e) ? "" : `<button class="fav-btn ${cls}" data-fav="${esc(e.id)}" aria-pressed="${isFav(e)}" aria-label="${isFav(e) ? "お気に入りから外す" : "お気に入りに追加"}" title="${isFav(e) ? "お気に入りから外す" : "お気に入りに追加"}">${isFav(e) ? "♥" : "♡"}</button>`;
  // お気に入りの一覧に出すもの：開催中・通年（日程のない常設のもの）は出さない
  const favListed = (e) => isFav(e) && !(!e.dates.length && e.ongoing);
  function updateFavCount() {
    const n = EVENTS.filter(favListed).length;
    const c = $("#favCount"); if (c) { c.textContent = n ? String(n) : ""; c.hidden = !n; }
  }

  // ---------- 表示用フォーマット ----------
  const md = (d) => `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]}${holidayName(d) ? "・祝" : ""})`;
  const JUN = (d) => (d <= 10 ? "上旬" : d <= 20 ? "中旬" : "下旬");

  function rangeText(r) {
    const a = parse(r.start), b = parse(r.end);
    if (r.approx) {
      const s = `${a.getMonth() + 1}月${JUN(a.getDate())}`;
      const e = `${b.getMonth() + 1}月${JUN(b.getDate())}`;
      return (s === e ? s : `${s}〜${e}`) + "頃";
    }
    if (r.openEnded) return `${md(a)}〜（終了日は元の情報でご確認ください）`;
    if (r.start === r.end) return md(a);
    if (a.getMonth() === b.getMonth()) return `${md(a)}〜${b.getDate()}日(${WD[b.getDay()]})`;
    return `${md(a)}〜${md(b)}`;
  }

  function whenText(e, { inMonth, upcoming } = {}) {
    if (!e.dates.length) return e.ongoing ? "開催中・通年" : "日程要確認";
    if (e.dates[0].recurring) {
      const days = [...new Set(e.dates.map((r) => parse(r.start).getDay()))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WD[d]).join("・");
      return `毎週${days}曜日`;
    }
    let ranges = e.dates;
    if (upcoming) {
      const f = ranges.filter((r) => r.end >= todayIso);
      if (f.length) ranges = f;
    }
    if (inMonth) {
      const f = ranges.filter((r) => overlapsMonth(r, inMonth.y, inMonth.m));
      if (f.length) ranges = f;
    }
    const t = ranges.slice(0, 4).map(rangeText).join("、");
    return ranges.length > 4 ? `${t} ほか` : t;
  }

  const overlapsMonth = (r, y, m) => {
    const ms = iso(new Date(y, m, 1)), me = iso(new Date(y, m + 1, 0));
    return r.start <= me && r.end >= ms;
  };

  const nextRange = (e) => e.dates.find((r) => r.end >= todayIso) || e.dates[e.dates.length - 1];

  // ---------- 絞り込み ----------
  const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  function matchQ(e) {
    if (!state.q) return true;
    const hay = norm([e.title, e.venue, e.area, e.dateText, e.time, ...(e.categories || [])].join(" "));
    // 「花火 宇佐美」のように区切ると、すべての言葉を含むものを探す
    return String(state.q).normalize("NFKC").split(/[\s,、]+/).filter(Boolean).every((w) => hay.includes(norm(w)));
  }

  function visible(e) {
    if (!matchQ(e)) return false;
    if (state.area && e.area !== state.area) return false;
    if (state.cats.size && !e.categories.some((c) => state.cats.has(c))) return false;
    if (!state.showRecurring && e.dates[0]?.recurring) return false;
    return true;
  }

  // 日付 → その日に開催されるイベント
  function occurrencesByDay(from, to) {
    const map = new Map();
    const f = iso(from), t = iso(to);
    for (const e of EVENTS) {
      if (!visible(e)) continue;
      for (const r of e.dates) {
        if (r.end < f || r.start > t) continue;
        const long = (parse(r.end) - parse(r.start)) / 864e5 >= 7;
        for (let d = parse(r.start > f ? r.start : f); iso(d) <= (r.end < t ? r.end : t); d.setDate(d.getDate() + 1)) {
          const k = iso(d);
          if (!map.has(k)) map.set(k, []);
          map.get(k).push({ e, r, long });
        }
      }
    }
    // 単発 → 期間もの → 定期 の順に並べる
    const rank = (o) => (o.r.recurring ? 2 : o.long || o.r.approx ? 1 : 0);
    for (const list of map.values()) list.sort((a, b) => rank(a) - rank(b));
    return map;
  }

  // ---------- カレンダー ----------
  function renderCalendar() {
    const first = new Date(state.y, state.m, 1);
    const start = new Date(first); start.setDate(1 - first.getDay());
    const end = new Date(start); end.setDate(start.getDate() + 41);
    const occ = occurrencesByDay(start, end);
    const weeks = Math.ceil((first.getDay() + new Date(state.y, state.m + 1, 0).getDate()) / 7);

    let html = "";
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const k = iso(d);
      const list = occ.get(k) || [];
      const cls = ["day"];
      if (d.getMonth() !== state.m) cls.push("out");
      if (k === todayIso) cls.push("today");
      if (k < todayIso) cls.push("past");
      const hn = holidayName(d);
      if (d.getDay() === 0 || hn) cls.push("sun");
      if (d.getDay() === 6) cls.push("sat");
      if (state.selected === k) cls.push("selected");
      const shown = list.slice(0, 3);
      html += `<div class="${cls.join(" ")}" data-day="${k}" role="gridcell" aria-label="${md(d)}${hn ? ` ${hn}` : ""} ${list.length}件">
        <span class="day-top"><span class="num">${d.getDate()}</span>${hn ? `<span class="hol-name">${esc(hn)}</span>` : ""}</span>
        ${shown.map(({ e, r, long }) => `<button class="ev${r.recurring || long ? " recurring" : ""}${r.approx ? " approx" : ""}" data-cat="${esc(e.categories[0])}" data-id="${esc(e.id)}" title="${esc(e.title)}">${esc(e.title)}</button>`).join("")}
        ${list.length > 3 ? `<button class="more" data-day="${k}">ほか${list.length - 3}件</button>` : ""}
        <span class="dots">${list.slice(0, 6).map(({ e, r }) => `<i class="dot${r.recurring ? " recurring" : ""}" data-cat="${esc(e.categories[0])}"></i>`).join("")}</span>
      </div>`;
    }
    $("#calGrid").innerHTML = html;
    renderDayPanel(occ);
  }

  function renderDayPanel(occ) {
    const panel = $("#dayPanel");
    if (!state.selected) { panel.hidden = true; return; }
    const list = (occ || occurrencesByDay(parse(state.selected), parse(state.selected))).get(state.selected) || [];
    const d = parse(state.selected);
    panel.hidden = false;
    panel.innerHTML = `<h3>${md(d)} のイベント（${list.length}件）</h3>` +
      (list.length ? `<div class="card-list">${list.map(({ e }) => card(e)).join("")}</div>` : `<p class="muted">この日のイベントは見つかりませんでした。</p>`);
  }

  // ---------- リスト ----------
  function card(e, opts) {
    const meta = [e.time, e.venue, e.area].filter(Boolean).map(esc).join("　/　");
    return `<div class="card" role="button" tabindex="0" data-cat="${esc(e.categories[0])}" data-id="${esc(e.id)}">
      ${favBtn(e)}
      <span class="when">${esc(whenText(e, opts))}</span>
      <span class="title">${esc(e.title)}</span>
      ${meta ? `<span class="meta">${meta}</span>` : ""}
      <span class="tags">${e.categories.map((c) => `<span class="tag" data-cat="${esc(c)}">${esc(c)}</span>`).join("")}</span>
    </div>`;
  }

  function renderFavs() {
    const items = EVENTS.filter((e) => favListed(e) && visible(e));
    const next = (e) => nextRange(e)?.start || "9999";
    const ended = (e) => e.dates.length && e.dates[e.dates.length - 1].end < todayIso;
    items.sort((a, b) => ended(a) - ended(b) || next(a).localeCompare(next(b)));
    $("#listView").innerHTML = `<div><h2>♥ お気に入りのイベント（${items.length}件）</h2>` +
      (items.length
        ? `<div class="fav-tools"><button class="btn" id="icsBtn">📅 まとめてカレンダーに追加</button>
             <span class="muted">iPhone・Android・Googleカレンダーなどに、これからの開催日をまとめて登録できます</span></div>
           <div class="card-list">${items.map((e) => card(e, { upcoming: true })).join("")}</div>
           <p class="muted fav-note">お気に入りは、この端末のブラウザの中だけに保存しています（ほかの端末やブラウザには引き継がれません）。開催期間が過ぎたイベントは、自動で外れます。</p>`
        : `<div class="empty">まだお気に入りはありません。<br>イベントの ♡ を押すと、ここに表示されます。</div>`) + `</div>`;
  }

  // お気に入りのこれからの開催日を、カレンダーに読み込めるファイル（.ics）にする
  function downloadIcs() {
    const pad = (n) => String(n).padStart(2, "0");
    const txt = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/[,;]/g, (c) => "\\" + c).replace(/\r?\n/g, "\\n");
    const ymd = (s) => s.replaceAll("-", "");
    const now = new Date();
    const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}00Z`;
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ito-event.planet-law.com//favorites//JA", "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:伊東市イベント（お気に入り）", "X-WR-TIMEZONE:Asia/Tokyo"];
    let n = 0;
    EVENTS.filter(isFav).forEach((e) => {
      const t = String(e.time || "").normalize("NFKC");
      const m = t.match(/(\d{1,2}):(\d{2})\s*(?:開演|開始)/) || t.match(/(\d{1,2}):(\d{2})/);
      const m2 = t.match(/\d{1,2}:\d{2}\s*[〜~～-]\s*(\d{1,2}):(\d{2})/);
      e.dates.filter((r) => !r.approx && !r.recurring && r.end >= todayIso).slice(0, 20).forEach((r) => {
        lines.push("BEGIN:VEVENT", `UID:${e.id}-${r.start}@ito-event.planet-law.com`, `DTSTAMP:${stamp}`);
        if (m && r.start === r.end) {
          const sh = +m[1], sm = +m[2];
          const [eh, em] = m2 && +m2[1] * 60 + +m2[2] > sh * 60 + sm ? [+m2[1], +m2[2]] : [Math.min(sh + 2, 23), sm];
          lines.push(`DTSTART;TZID=Asia/Tokyo:${ymd(r.start)}T${pad(sh)}${pad(sm)}00`, `DTEND;TZID=Asia/Tokyo:${ymd(r.start)}T${pad(eh)}${pad(em)}00`);
        } else {
          const end = parse(r.end); end.setDate(end.getDate() + 1);
          lines.push(`DTSTART;VALUE=DATE:${ymd(r.start)}`, `DTEND;VALUE=DATE:${ymd(iso(end))}`);
        }
        lines.push(`SUMMARY:${txt(e.title)}`, e.venue ? `LOCATION:${txt(e.venue + "（静岡県伊東市）")}` : "",
          `DESCRIPTION:${txt([e.time && "時間：" + e.time, "中止・変更の場合があります。最新情報は主催者・出典元でご確認ください。", eventUrl(e)].filter(Boolean).join("\n"))}`,
          `URL:${eventUrl(e)}`, "END:VEVENT");
        n++;
      });
    });
    lines.push("END:VCALENDAR");
    if (!n) { alert("これから開催される日程が決まっているお気に入りがありません。"); return; }
    const blob = new Blob([lines.filter(Boolean).join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "ito-event-favorites.ics";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- お気に入りのお知らせ（今日・明日に開かれるお気に入りがあれば上に出す） ----------
  function renderFavNotice() {
    const box = $("#favNotice"); if (!box) return;
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    const tIso = iso(tomorrow);
    const on = (e, d) => e.dates.some((r) => !r.approx && !r.recurring && r.start <= d && r.end >= d);
    const favs = EVENTS.filter(isFav);
    const list = [...favs.filter((e) => on(e, todayIso)).map((e) => ["今日", e]), ...favs.filter((e) => !on(e, todayIso) && on(e, tIso)).map((e) => ["明日", e])];
    if (!list.length || store.get("ito-favnotice-closed") === todayIso) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<span class="fav-notice-head">♥ お気に入りのイベント</span>
      <span class="fav-notice-list">${list.map(([w, e]) => `<button class="link-btn" data-id="${esc(e.id)}"><b>${w}</b> ${esc(e.title)}</button>`).join("")}</span>
      <button class="fav-notice-close" id="favNoticeClose" aria-label="今日はこのお知らせを閉じる">×</button>`;
  }

  // 今週・今週末・今日 の期間。今週末は、今日が土曜なら今日と明日、日曜なら今日だけ、平日なら次の土日
  function rangeBounds() {
    const start = new Date(today), end = new Date(today);
    if (state.range === "week") end.setDate(end.getDate() + 6);
    if (state.range === "weekend") {
      const dow = today.getDay();
      if (dow >= 1 && dow <= 5) start.setDate(start.getDate() + (6 - dow));
      end.setTime(start.getTime()); if (start.getDay() === 6) end.setDate(end.getDate() + 1);
    }
    // 来週末：今週末の土曜日（日曜なら前日の土曜）の7日後の土日
    if (state.range === "nextweekend") {
      const dow = today.getDay();
      start.setDate(start.getDate() + (dow === 0 ? -1 : 6 - dow) + 7);
      end.setTime(start.getTime()); end.setDate(end.getDate() + 1);
    }
    // 今月の土日祝：今日から月末までの土曜・日曜・祝日
    if (state.range === "holidays") {
      end.setTime(new Date(today.getFullYear(), today.getMonth() + 1, 0).getTime());
      const days = [];
      for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        if (d.getDay() === 0 || d.getDay() === 6 || holidayName(d)) days.push(iso(d));
      }
      return { start, end, startIso: iso(start), endIso: iso(end), days,
        hit: (r) => !r.approx && days.some((k) => r.start <= k && r.end >= k) };
    }
    const startIso = iso(start), endIso = iso(end);
    return { start, end, startIso, endIso, hit: (r) => !r.approx && r.start <= endIso && r.end >= startIso };
  }

  // いま一覧に出している期間・条件に入るか（エリア以外の条件で判定。エリアの件数表示に使う）
  function inScope(e) {
    if (!matchQ(e)) return false;
    if (state.cats.size && !e.categories.some((c) => state.cats.has(c))) return false;
    if (!state.showRecurring && e.dates[0]?.recurring) return false;
    if (state.range === "fav") return favListed(e);
    if (state.q) return !e.dates.length || e.dates[e.dates.length - 1].end >= todayIso;
    if (state.range === "month") return e.dates.some((r) => overlapsMonth(r, state.y, state.m));
    return e.dates.some(rangeBounds().hit);
  }

  // エリアのボタンの件数を、いま表示している一覧の件数に合わせる
  function updateAreaCounts() {
    document.querySelectorAll(".area-chip").forEach((b) => {
      const a = b.dataset.area;
      b.querySelector(".chip-count").textContent = EVENTS.filter((e) => inScope(e) && (!a || e.area === a)).length;
    });
  }

  function renderRange() {
    if (state.range === "fav") { renderFavs(); return; }
    const { start, end, startIso, endIso, hit } = rangeBounds();
    const items = EVENTS.filter((e) => visible(e) && e.dates.some(hit));
    const bounds = rangeBounds();
    const first = (e) => {
      const r = e.dates.find(hit);
      if (bounds.days) return bounds.days.find((k) => r.start <= k && r.end >= k);
      return r.start < startIso ? startIso : r.start;
    };
    items.sort((a, b) => (!!a.dates[0].recurring - !!b.dates[0].recurring) || first(a).localeCompare(first(b)) || (a.time || "").localeCompare(b.time || ""));
    const label = state.range === "week" ? `今週 ${md(today)}〜${md(end)} のイベント`
      : state.range === "weekend" ? `今週末 ${md(start)}${startIso === endIso ? "" : `・${md(end)}`} のイベント`
      : state.range === "nextweekend" ? `来週末 ${md(start)}・${md(end)} のイベント`
      : state.range === "holidays" ? `${today.getMonth() + 1}月の土日祝（${bounds.days.length ? bounds.days.map((k) => { const d = parse(k); return `${d.getDate()}日(${WD[d.getDay()]}${holidayName(d) ? "・祝" : ""})`; }).join("・") : "今月はもうありません"}）のイベント`
      : `今日 ${md(today)} のイベント`;
    if (state.range === "holidays" && items.length) { renderHolidayWeeks(items, bounds); return; }
    $("#listView").innerHTML = `<div><h2>${label}（${items.length}件）</h2>` +
      (items.length
        ? `<div class="card-list">${items.map((e) => card(e, { upcoming: true })).join("")}</div>`
        : `<div class="empty">${{ week: "この7日間", weekend: "今週末", nextweekend: "来週末", holidays: "今月の残りの土日祝" }[state.range] || "今日"}開催のイベントは見つかりませんでした。</div>`) + `</div>`;
  }

  // 土日祝：月曜始まりの週ごとにまとめる。毎週の定期開催と、8日以上続くもの（展示など）・すでに始まっていて終了日が分からないものは最後の欄に1回だけ出す
  function renderHolidayWeeks(items, bounds) {
    const dayLabel = (k) => { const d = parse(k); return `${d.getDate()}日(${WD[d.getDay()]}${holidayName(d) ? "・祝" : ""})`; };
    const weekStart = (k) => { const d = parse(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
    const covers = (r, k) => !r.approx && r.start <= k && r.end >= k;
    const isLong = (r) => r.recurring || (parse(r.end) - parse(r.start)) / 864e5 >= 7;
    const weeks = new Map();
    for (const k of bounds.days) {
      const w = weekStart(k);
      if (!weeks.has(w)) weeks.set(w, []);
      weeks.get(w).push(k);
    }
    const longOnes = [];
    const groups = [...weeks].map(([w, days]) => ({ w, days, list: [] }));
    for (const e of items) {
      // 終了日が分からないもの（〜）は、開始日がある週に出す
      const short = e.dates.map((r) => (r.openEnded && !r.recurring ? { ...r, end: r.start } : r)).filter((r) => !isLong(r));
      let placed = false;
      for (const g of groups) {
        const k = g.days.find((d) => short.some((r) => covers(r, d)));
        if (k) { g.list.push({ e, k }); placed = true; }
      }
      if (!placed) longOnes.push(e);
    }
    const byDay = (a, b) => a.k.localeCompare(b.k) || (a.e.time || "").localeCompare(b.e.time || "");
    const head = (g) => {
      const s = parse(g.w), en = new Date(s); en.setDate(s.getDate() + 6);
      const range = s.getMonth() === en.getMonth() ? `${md(s)}〜${en.getDate()}日(${WD[en.getDay()]})` : `${md(s)}〜${md(en)}`;
      return `${range}の週<span class="group-days">${g.days.map(dayLabel).join("・")}</span>`;
    };
    const section = (title, list) => `<section class="range-group"><h3>${title}<span class="group-count">${list.length}件</span></h3>` +
      (list.length ? `<div class="card-list">${list.map((e) => card(e, { upcoming: true })).join("")}</div>` : `<p class="muted group-empty">この週の土日祝に開催するイベントは見つかりませんでした。</p>`) + `</section>`;
    $("#listView").innerHTML = `<div><h2>${today.getMonth() + 1}月の土日祝のイベント（${items.length}件）</h2>` +
      groups.map((g) => section(head(g), g.list.sort(byDay).map((x) => x.e))).join("") +
      (longOnes.length ? section("期間中・毎週のイベント", longOnes) : "") + `</div>`;
  }

  function renderSearch() {
    const live = (e) => !e.dates.length || e.dates[e.dates.length - 1].end >= todayIso;
    const items = EVENTS.filter((e) => visible(e) && live(e));
    const next = (e) => nextRange(e)?.start || "9999";
    items.sort((a, b) => (a.dates[0]?.recurring ? 1 : 0) - (b.dates[0]?.recurring ? 1 : 0) || next(a).localeCompare(next(b)));
    $("#listView").innerHTML = `<div><h2>「${esc(state.q)}」の検索結果（${items.length}件）</h2>` +
      (items.length
        ? `<div class="card-list">${items.map((e) => card(e, { upcoming: true })).join("")}</div>`
        : `<div class="empty">これから開かれるイベントの中に、該当するものは見つかりませんでした。<br>言葉を変えて探してみてください。</div>`) + `</div>`;
  }

  function renderList() {
    if (state.q && state.range !== "fav") { renderSearch(); return; }
    if (state.range !== "month") { renderRange(); return; }
    const inMonth = { y: state.y, m: state.m };
    const items = EVENTS.filter((e) => visible(e) && e.dates.some((r) => overlapsMonth(r, state.y, state.m)));
    const firstIn = (e) => e.dates.find((r) => overlapsMonth(r, state.y, state.m)).start;
    items.sort((a, b) => (!!a.dates[0].recurring - !!b.dates[0].recurring) || firstIn(a).localeCompare(firstIn(b)));
    $("#listView").innerHTML = items.length
      ? `<div><h2>${state.y}年${state.m + 1}月のイベント（${items.length}件）</h2><div class="card-list">${items.map((e) => card(e, { inMonth })).join("")}</div></div>`
      : `<div class="empty">この月に該当するイベントはまだ登録されていません。<br>前後の月もご覧ください。</div>`;
  }

  function renderExtra() {
    const items = EVENTS.filter((e) => visible(e) && !e.dates.length);
    // お気に入りを表示しているときは、下の「開催中・通年」の欄も出さない
    $("#extraSection").hidden = !items.length || state.range === "fav";
    $("#extraList").innerHTML = items.map((e) => card(e)).join("");
  }

  // ---------- 詳細ダイアログ ----------
  function gcalUrl(e) {
    const r = nextRange(e);
    if (!r || r.approx) return null;
    const end = parse(r.end); end.setDate(end.getDate() + 1);
    const p = new URLSearchParams({
      action: "TEMPLATE",
      text: e.title,
      dates: `${r.start.replaceAll("-", "")}/${iso(end).replaceAll("-", "")}`,
      details: [e.time && `時間：${e.time}`, "最新情報は主催者・出典元でご確認ください。", location.href.split("#")[0]].filter(Boolean).join("\n"),
      location: e.venue ? `${e.venue}（静岡県伊東市）` : "静岡県伊東市",
    });
    return `https://calendar.google.com/calendar/render?${p}`;
  }

  const SITE_URL = "https://ito-event.planet-law.com/";
  const eventUrl = (e) => `${SITE_URL}?e=${encodeURIComponent(e.id)}`;
  const lineUrl = (e) => `https://line.me/R/share?text=${encodeURIComponent(`${e.title}\n${whenText(e, { upcoming: true })}\n${eventUrl(e)}`)}`;
  // 会場が「A、B、C」のように複数書かれているときは最初の1つで探す
  const mapUrl = (e) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venue.split(/[、,／/]/)[0].trim()} 静岡県伊東市`)}`;

  function openEvent(id) {
    const e = EVENTS.find((x) => x.id === id);
    if (!e) return;
    const gc = gcalUrl(e);
    const rows = [
      ["日程", whenText(e)],
      ["時間", e.time],
      ["会場", e.venue],
      ["エリア", e.area],
      ["料金", e.fee],
      ["主催", e.organizer],
    ].filter(([, v]) => v);
    $("#dlgBody").innerHTML = `
      <div class="tags">${e.categories.map((c) => `<span class="tag" data-cat="${esc(c)}">${esc(c)}</span>`).join("")}</div>
      <h2 id="dlgTitle">${esc(e.title)}</h2>
      ${e.summary ? `<p>${esc(e.summary)}</p>` : ""}
      <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      ${e.dates.length > 1 && !e.dates[0].recurring ? `<p class="muted" style="font-size:14px">開催日一覧：${esc(e.dates.map(rangeText).join("、"))}</p>` : ""}
      ${e.dateText && !e.dates.length ? `<p class="muted" style="font-size:14px">出典元の表記：${esc(e.dateText)}</p>` : ""}
      <div class="dlg-actions">
        ${favBtn(e, "fav-wide")}
        ${e.links.map((l) => `<a class="btn primary" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join("")}
        ${gc ? `<a class="btn" href="${esc(gc)}" target="_blank" rel="noopener">Googleカレンダーに追加</a>` : ""}
        ${e.venue ? `<a class="btn" href="${esc(mapUrl(e))}" target="_blank" rel="noopener">📍 地図で見る</a>` : ""}
      </div>
      <div class="share-row">
        <span class="share-label">共有：</span>
        <a class="btn line-btn" href="${esc(lineUrl(e))}" target="_blank" rel="noopener">LINEで送る</a>
        <button class="btn" data-copy="${esc(eventUrl(e))}">リンクをコピー</button>
        ${navigator.share ? `<button class="btn" data-share="${esc(e.id)}">その他のアプリ</button>` : ""}
      </div>
      <p class="src">出典：${e.source?.url ? `<a href="${esc(e.source.url)}" target="_blank" rel="noopener">${esc(e.source.name)}</a>` : esc(e.source?.name || "")}${e.source?.url ? `（「${esc(e.title)}」で検索すると詳細をご覧いただけます）` : ""}<br>
      中止・変更の場合があります。お出かけ前に必ず主催者・出典元の最新情報をご確認ください。</p>`;
    $("#eventDialog").showModal();
  }

  // ---------- 本日の新着 ----------
  const NEW_LIMIT = window.matchMedia("(max-width: 720px)").matches ? 3 : 6; // スマホでは3件まで
  let newExpanded = false;
  let newOpen = false; // 新着のカードは最初は隠しておき、見出しを押すと表示する
  function renderNew() {
    const items = EVENTS.filter((e) => e.addedAt === todayIso && (!e.dates.length || e.dates[e.dates.length - 1].end >= todayIso))
      .sort((a, b) => (nextRange(a)?.start || "9").localeCompare(nextRange(b)?.start || "9"));
    const label = `本日（${today.getMonth() + 1}/${today.getDate()}）の新着`;
    $("#newSection").hidden = false;
    $("#newTitleText").textContent = items.length ? `${label}（${items.length}件）` : label;
    const toggle = $("#newToggle");
    if (!items.length) {
      // 新着がないときは、開け閉めせずに一言だけ出す
      toggle.disabled = true; toggle.removeAttribute("aria-expanded"); $("#newToggleLabel").hidden = true;
      $("#newBody").hidden = false;
      $("#newList").innerHTML = `<p class="muted new-empty">本日の新着イベントはまだありません。情報は毎日深夜（3時ごろ）に更新します。</p>`;
      $("#newMore").hidden = true;
      return;
    }
    toggle.disabled = false; $("#newToggleLabel").hidden = false;
    toggle.setAttribute("aria-expanded", String(newOpen));
    $("#newToggleLabel").textContent = newOpen ? "閉じる" : "表示する";
    $("#newBody").hidden = !newOpen;
    if (!newOpen) return;
    const shown = newExpanded ? items : items.slice(0, NEW_LIMIT);
    $("#newList").innerHTML = shown.map((e) => card(e, { upcoming: true })).join("");
    $("#newMore").hidden = items.length <= NEW_LIMIT;
    $("#newMore").textContent = newExpanded ? "たたむ" : `すべて見る（${items.length}件）`;
  }

  // ---------- 全体描画 ----------
  function render() {
    $("#monthLabel").textContent = `${state.y}年 ${state.m + 1}月`;
    document.querySelectorAll(".view-toggle button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === state.view)));
    $("#calendarView").hidden = state.view !== "calendar";
    $("#listView").hidden = state.view !== "list";
    const isThisMonth = state.y === today.getFullYear() && state.m === today.getMonth();
    document.querySelectorAll(".range-btn").forEach((b) => b.setAttribute("aria-pressed",
      String(b.dataset.range === state.range && (state.range !== "month" || (isThisMonth && !state.q)))));
    if (state.view === "calendar") renderCalendar(); else renderList();
    renderExtra();
    updateAreaCounts();
  }

  function buildFilters() {
    const used = new Set(EVENTS.flatMap((e) => e.categories));
    $("#catChips").innerHTML = CATS.filter((c) => used.has(c))
      .map((c) => `<button class="chip" data-cat="${esc(c)}" aria-pressed="false">${esc(c)}</button>`).join("");
    const areas = [...new Set(EVENTS.map((e) => e.area).filter(Boolean))].sort();
    // 件数は updateAreaCounts() で、表示している一覧に合わせて入れる
    $("#areaChips").innerHTML = ["", ...areas].map((a) =>
      `<button class="chip area-chip" data-area="${esc(a)}" aria-pressed="${a === state.area}">${esc(a || "すべて")}<span class="chip-count"></span></button>`).join("");
  }

  function bind() {
    const move = (n) => { state.range = "month"; const d = new Date(state.y, state.m + n, 1); state.y = d.getFullYear(); state.m = d.getMonth(); state.selected = null; render(); };
    $("#prevMonth").onclick = () => move(-1);
    $("#nextMonth").onclick = () => move(1);
    // 今月・今週・今日：今週と今日はリストで、その期間に開催するイベントだけを表示する
    let qTimer;
    $("#searchBox").addEventListener("input", (ev) => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => {
        state.q = ev.target.value.trim();
        if (state.q && state.range !== "fav") { state.range = "month"; state.view = "list"; }
        render();
      }, 250);
    });
    document.querySelectorAll(".range-btn").forEach((b) => (b.onclick = () => {
      if (b.dataset.range !== "fav" && state.q) { state.q = ""; $("#searchBox").value = ""; }
      state.range = b.dataset.range;
      state.y = today.getFullYear(); state.m = today.getMonth();
      state.selected = window.matchMedia("(max-width: 720px)").matches ? todayIso : null;
      if (state.range !== "month") state.view = "list";
      render();
      if (state.range !== "month") $(".toolbar").scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    document.querySelectorAll(".view-toggle button").forEach((b) => (b.onclick = () => { state.range = "month"; state.view = b.dataset.view; store.set("ito-view", state.view); render(); }));
    $("#catChips").onclick = (ev) => {
      const b = ev.target.closest(".chip"); if (!b) return;
      const c = b.dataset.cat;
      state.cats.has(c) ? state.cats.delete(c) : state.cats.add(c);
      b.setAttribute("aria-pressed", String(state.cats.has(c)));
      render();
    };
    $("#areaChips").onclick = (ev) => {
      const b = ev.target.closest(".area-chip"); if (!b) return;
      state.area = b.dataset.area;
      document.querySelectorAll(".area-chip").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      render();
    };
    $("#showRecurring").onchange = (ev) => { state.showRecurring = ev.target.checked; render(); };

    document.addEventListener("click", (ev) => {
      if (ev.target.closest("#icsBtn")) { downloadIcs(); return; }
      if (ev.target.closest("#favNoticeClose")) { store.set("ito-favnotice-closed", todayIso); $("#favNotice").hidden = true; return; }
      const copy = ev.target.closest("[data-copy]");
      if (copy) {
        const done = () => { copy.textContent = "コピーしました ✓"; setTimeout(() => (copy.textContent = "リンクをコピー"), 2000); };
        (navigator.clipboard?.writeText(copy.dataset.copy) || Promise.reject()).then(done, () => { window.prompt("このリンクをコピーしてください", copy.dataset.copy); });
        return;
      }
      const share = ev.target.closest("[data-share]");
      if (share) {
        const e = EVENTS.find((x) => x.id === share.dataset.share);
        if (e) navigator.share({ title: e.title, text: `${e.title}（${whenText(e, { upcoming: true })}）`, url: eventUrl(e) }).catch(() => {});
        return;
      }
      const fav = ev.target.closest(".fav-btn");
      if (fav) { ev.stopPropagation(); toggleFav(fav.dataset.fav); return; }
      const evBtn = ev.target.closest("[data-id]");
      if (evBtn && !ev.target.closest("dialog")) { openEvent(evBtn.dataset.id); return; }
      const more = ev.target.closest(".more");
      const day = ev.target.closest(".day");
      const k = more?.dataset.day || (day && window.matchMedia("(max-width: 720px)").matches ? day.dataset.day : null);
      if (k) { state.selected = state.selected === k ? null : k; renderCalendar(); if (state.selected) $("#dayPanel").scrollIntoView({ behavior: "smooth", block: "nearest" }); }
    });
    // カード（div）をキーボードでも開けるように
    document.addEventListener("keydown", (ev) => {
      const c = ev.target.closest?.(".card[role=button]");
      if (c && ev.target === c && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); openEvent(c.dataset.id); }
    });
    $("#eventDialog").addEventListener("click", (ev) => {
      if (ev.target.id === "eventDialog") ev.target.close(); });
    $("#newMore").onclick = () => { newExpanded = !newExpanded; renderNew(); };
    $("#newToggle").onclick = () => { newOpen = !newOpen; if (!newOpen) newExpanded = false; renderNew(); };

    const url = window.SITE_CONFIG?.submitUrl;
    if (url) {
      ["#submitLink", "#footerSubmitLink"].forEach((s) => { const a = $(s); if (a) { a.href = url; a.target = "_blank"; a.rel = "noopener"; } });
    }
  }

  async function init() {
    bind();
    try {
      const res = await fetch("events.json", { cache: "no-cache" });
      const data = await res.json();
      EVENTS = data.events || [];
      if (data.updatedAt) {
        const u = new Date(data.updatedAt);
        $("#updatedAt").textContent = `（最終更新：${u.getFullYear()}年${u.getMonth() + 1}月${u.getDate()}日 ${String(u.getHours()).padStart(2, "0")}:${String(u.getMinutes()).padStart(2, "0")}）`;
        $("#headerUpdated").textContent = `更新：${u.getMonth() + 1}月${u.getDate()}日`;
      }
    } catch (err) {
      $("#calGrid").innerHTML = `<div class="empty" style="grid-column:1/-1">イベント情報を読み込めませんでした。時間をおいて再度お試しください。</div>`;
      console.error(err);
    }
    if (EVENTS.length) pruneFavs();
    buildFilters();
    updateFavCount();
    renderFavNotice();
    renderNew();
    if (window.matchMedia("(max-width: 720px)").matches) state.selected = todayIso;
    render();
    // ?e=イベントID で開いたときは、そのイベントの詳細を表示する（スプシの「サイトで見る」リンク・今週のページから）
    const linked = new URLSearchParams(location.search).get("e");
    if (linked && EVENTS.some((e) => e.id === linked)) openEvent(linked);
  }

  init();
})();
