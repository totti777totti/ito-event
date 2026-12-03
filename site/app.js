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
    range: "month", // 今月・今週・今日 のどれを表示しているか（今週＝今日から7日間）
  };

  let EVENTS = [];

  // ---------- お気に入り（この端末のブラウザの中だけに保存。サーバーには送らない） ----------
  // イベントIDと名前を覚える。名前でも照合するのは、出典元の書き換えでIDが変わっても外れないようにするため
  const FAV_KEY = "ito-favs";
  const favKey = (t) => String(t || "").normalize("NFKC").replace(/\s+/g, "");
  let FAVS = (() => { try { return JSON.parse(store.get(FAV_KEY) || "[]"); } catch { return []; } })();
  const isFav = (e) => FAVS.some((f) => f.id === e.id || f.key === favKey(e.title));
  function toggleFav(id) {
    const e = EVENTS.find((x) => x.id === id);
    if (!e) return;
    FAVS = isFav(e) ? FAVS.filter((f) => f.id !== e.id && f.key !== favKey(e.title)) : [...FAVS, { id: e.id, key: favKey(e.title) }];
    store.set(FAV_KEY, JSON.stringify(FAVS));
    document.querySelectorAll(`.fav-btn[data-fav="${CSS.escape(id)}"]`).forEach((b) => setFavBtn(b, isFav(e)));
    updateFavCount();
    if (state.range === "fav") renderList();
  }
  function setFavBtn(b, on) {
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "お気に入りから外す" : "お気に入りに追加");
    b.title = on ? "お気に入りから外す" : "お気に入りに追加";
    b.textContent = on ? "♥" : "♡";
  }
  const favBtn = (e, cls = "") => `<button class="fav-btn ${cls}" data-fav="${esc(e.id)}" aria-pressed="${isFav(e)}" aria-label="${isFav(e) ? "お気に入りから外す" : "お気に入りに追加"}" title="${isFav(e) ? "お気に入りから外す" : "お気に入りに追加"}">${isFav(e) ? "♥" : "♡"}</button>`;
  function updateFavCount() {
    const n = EVENTS.filter(isFav).length;
    const c = $("#favCount"); if (c) { c.textContent = n ? String(n) : ""; c.hidden = !n; }
  }

  // ---------- 表示用フォーマット ----------
  const md = (d) => `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]})`;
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
  function visible(e) {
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
      if (d.getDay() === 0) cls.push("sun");
      if (d.getDay() === 6) cls.push("sat");
      if (state.selected === k) cls.push("selected");
      const shown = list.slice(0, 3);
      html += `<div class="${cls.join(" ")}" data-day="${k}" role="gridcell" aria-label="${md(d)} ${list.length}件">
        <span class="num">${d.getDate()}</span>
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
    const items = EVENTS.filter(isFav);
    const next = (e) => nextRange(e)?.start || "9999";
    const ended = (e) => e.dates.length && e.dates[e.dates.length - 1].end < todayIso;
    items.sort((a, b) => ended(a) - ended(b) || next(a).localeCompare(next(b)));
    $("#listView").innerHTML = `<div><h2>♥ お気に入りのイベント（${items.length}件）</h2>` +
      (items.length
        ? `<div class="card-list">${items.map((e) => card(e, { upcoming: true })).join("")}</div>
           <p class="muted fav-note">お気に入りは、この端末のブラウザの中だけに保存しています（ほかの端末やブラウザには引き継がれません）。</p>`
        : `<div class="empty">まだお気に入りはありません。<br>イベントの ♡ を押すと、ここに表示されます。</div>`) + `</div>`;
  }

  function renderRange() {
    if (state.range === "fav") { renderFavs(); return; }
    const end = new Date(today); end.setDate(end.getDate() + (state.range === "week" ? 6 : 0));
    const endIso = iso(end);
    const hit = (r) => !r.approx && r.start <= endIso && r.end >= todayIso;
    const items = EVENTS.filter((e) => visible(e) && e.dates.some(hit));
    const first = (e) => (e.dates.find(hit).start < todayIso ? todayIso : e.dates.find(hit).start);
    items.sort((a, b) => (a.dates[0].recurring - b.dates[0].recurring) || first(a).localeCompare(first(b)) || (a.time || "").localeCompare(b.time || ""));
    const label = state.range === "week" ? `今週 ${md(today)}〜${md(end)} のイベント` : `今日 ${md(today)} のイベント`;
    $("#listView").innerHTML = `<div><h2>${label}（${items.length}件）</h2>` +
      (items.length
        ? `<div class="card-list">${items.map((e) => card(e, { upcoming: true })).join("")}</div>`
        : `<div class="empty">${state.range === "week" ? "この7日間" : "今日"}開催のイベントは見つかりませんでした。</div>`) + `</div>`;
  }

  function renderList() {
    if (state.range !== "month") { renderRange(); return; }
    const inMonth = { y: state.y, m: state.m };
    const items = EVENTS.filter((e) => visible(e) && e.dates.some((r) => overlapsMonth(r, state.y, state.m)));
    const firstIn = (e) => e.dates.find((r) => overlapsMonth(r, state.y, state.m)).start;
    items.sort((a, b) => (a.dates[0].recurring - b.dates[0].recurring) || firstIn(a).localeCompare(firstIn(b)));
    $("#listView").innerHTML = items.length
      ? `<div><h2>${state.y}年${state.m + 1}月のイベント（${items.length}件）</h2><div class="card-list">${items.map((e) => card(e, { inMonth })).join("")}</div></div>`
      : `<div class="empty">この月に該当するイベントはまだ登録されていません。<br>前後の月もご覧ください。</div>`;
  }

  function renderExtra() {
    const items = EVENTS.filter((e) => visible(e) && !e.dates.length);
    $("#extraSection").hidden = !items.length;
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
      ${e.dates.length > 1 && !e.dates[0].recurring ? `<p class="muted" style="font-size:13px">開催日一覧：${esc(e.dates.map(rangeText).join("、"))}</p>` : ""}
      ${e.dateText && !e.dates.length ? `<p class="muted" style="font-size:13px">出典元の表記：${esc(e.dateText)}</p>` : ""}
      <div class="dlg-actions">
        ${favBtn(e, "fav-wide")}
        ${e.links.map((l) => `<a class="btn primary" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join("")}
        ${gc ? `<a class="btn" href="${esc(gc)}" target="_blank" rel="noopener">Googleカレンダーに追加</a>` : ""}
      </div>
      <p class="src">出典：${e.source?.url ? `<a href="${esc(e.source.url)}" target="_blank" rel="noopener">${esc(e.source.name)}</a>` : esc(e.source?.name || "")}${e.source?.url ? `（「${esc(e.title)}」で検索すると詳細をご覧いただけます）` : ""}<br>
      中止・変更の場合があります。お出かけ前に必ず主催者・出典元の最新情報をご確認ください。</p>`;
    $("#eventDialog").showModal();
  }

  // ---------- 本日の新着 ----------
  const NEW_LIMIT = window.matchMedia("(max-width: 720px)").matches ? 3 : 6; // スマホでは3件まで
  let newExpanded = false;
  function renderNew() {
    const items = EVENTS.filter((e) => e.addedAt === todayIso && (!e.dates.length || e.dates[e.dates.length - 1].end >= todayIso))
      .sort((a, b) => (nextRange(a)?.start || "9").localeCompare(nextRange(b)?.start || "9"));
    const label = `本日（${today.getMonth() + 1}/${today.getDate()}）の新着`;
    $("#newSection").hidden = false;
    $("#newTitleText").textContent = items.length ? `${label}（${items.length}件）` : label;
    if (!items.length) {
      $("#newList").innerHTML = `<p class="muted new-empty">本日の新着イベントはまだありません。情報は毎朝6時ごろに更新します。</p>`;
      $("#newMore").hidden = true;
      return;
    }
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
      String(b.dataset.range === state.range && (state.range !== "month" || isThisMonth))));
    if (state.view === "calendar") renderCalendar(); else renderList();
    renderExtra();
  }

  function buildFilters() {
    const used = new Set(EVENTS.flatMap((e) => e.categories));
    $("#catChips").innerHTML = CATS.filter((c) => used.has(c))
      .map((c) => `<button class="chip" data-cat="${esc(c)}" aria-pressed="false">${esc(c)}</button>`).join("");
    const areas = [...new Set(EVENTS.map((e) => e.area).filter(Boolean))].sort();
    $("#areaSelect").insertAdjacentHTML("beforeend", areas.map((a) => `<option>${esc(a)}</option>`).join(""));
  }

  function bind() {
    const move = (n) => { state.range = "month"; const d = new Date(state.y, state.m + n, 1); state.y = d.getFullYear(); state.m = d.getMonth(); state.selected = null; render(); };
    $("#prevMonth").onclick = () => move(-1);
    $("#nextMonth").onclick = () => move(1);
    // 今月・今週・今日：今週と今日はリストで、その期間に開催するイベントだけを表示する
    document.querySelectorAll(".range-btn").forEach((b) => (b.onclick = () => {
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
    $("#areaSelect").onchange = (ev) => { state.area = ev.target.value; render(); };
    $("#showRecurring").onchange = (ev) => { state.showRecurring = ev.target.checked; render(); };

    document.addEventListener("click", (ev) => {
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
    buildFilters();
    updateFavCount();
    renderNew();
    if (window.matchMedia("(max-width: 720px)").matches) state.selected = todayIso;
    render();
    // ?e=イベントID で開いたときは、そのイベントの詳細を表示する（スプシの「サイトで見る」リンク・今週のページから）
    const linked = new URLSearchParams(location.search).get("e");
    if (linked && EVENTS.some((e) => e.id === linked)) openEvent(linked);
  }

  init();
})();
