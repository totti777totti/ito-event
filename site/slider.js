// イベントの写真のスライダー（photos.json は Apps Script「写真」がドライブのフォルダから作る）
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const INTERVAL = 5000; // 自動で次へ進む間隔（ミリ秒）

  async function init() {
    const box = $("#photoSlider");
    if (!box) return;
    let photos = [];
    try {
      const res = await fetch("photos.json", { cache: "no-cache" });
      if (res.ok) photos = (await res.json()).photos || [];
    } catch { /* 写真がなければ出さない */ }
    if (!photos.length) return;
    // 開くたびに順番を変える（どの写真も同じ確率で先頭に来る）
    for (let i = photos.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [photos[i], photos[j]] = [photos[j], photos[i]];
    }

    const track = $("#psTrack");
    track.innerHTML = photos.map((p, i) => `<li class="ps-slide" role="group" aria-roledescription="スライド" aria-label="${i + 1}枚目（全${photos.length}枚）">
        <img src="${esc(p.src)}" alt="${esc(p.caption || "伊東のイベントの写真")}" ${i ? 'loading="lazy"' : 'fetchpriority="high"'} decoding="async">
        ${p.caption ? `<p class="ps-caption">${esc(p.caption)}</p>` : ""}
      </li>`).join("");
    box.hidden = false;

    const n = photos.length;
    const single = n === 1;
    $("#psPrev").hidden = $("#psNext").hidden = $("#psPlay").hidden = single;
    let idx = 0;
    const count = () => { $("#psCount").textContent = single ? "" : `${idx + 1} / ${n}`; };
    const go = (i, smooth = true) => {
      const next = (i + n) % n;
      if (Math.abs(next - idx) > 1) smooth = false; // 端から端へは一気に移る（途中の写真を全部読み込まないように）
      idx = next;
      track.scrollTo({ left: idx * track.clientWidth, behavior: smooth ? "smooth" : "auto" });
      count();
    };
    count();
    $("#psPrev").onclick = () => { stopByUser(); go(idx - 1); };
    $("#psNext").onclick = () => { stopByUser(); go(idx + 1); };
    // 指でめくったときも、何枚目かを合わせる
    let t;
    track.addEventListener("scroll", () => {
      clearTimeout(t);
      t = setTimeout(() => { idx = Math.round(track.scrollLeft / track.clientWidth); count(); }, 80);
    }, { passive: true });
    window.addEventListener("resize", () => go(idx, false));

    // 自動で進む：一時停止ボタンで止められる。マウスを乗せている間・操作中・動きを減らす設定のときは止める
    if (single) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let userPaused = reduced, hover = false, timer = null;
    const play = $("#psPlay");
    const sync = () => {
      play.textContent = userPaused ? "▶ 自動で切り替える" : "❚❚ 一時停止";
      play.setAttribute("aria-label", userPaused ? "写真を自動で切り替える" : "写真の自動切り替えを一時停止");
      clearInterval(timer); timer = null;
      if (!userPaused && !hover && !document.hidden) timer = setInterval(() => go(idx + 1), INTERVAL);
    };
    function stopByUser() { userPaused = true; sync(); }
    play.onclick = () => { userPaused = !userPaused; sync(); };
    box.addEventListener("mouseenter", () => { hover = true; sync(); });
    box.addEventListener("mouseleave", () => { hover = false; sync(); });
    box.addEventListener("focusin", (e) => { if (e.target !== play) { hover = true; sync(); } });
    box.addEventListener("focusout", () => { hover = false; sync(); });
    track.addEventListener("touchstart", stopByUser, { passive: true });
    document.addEventListener("visibilitychange", sync);
    sync();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
