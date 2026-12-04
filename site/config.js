// サイト設定（ここだけ書き換えれば反映されます）
window.SITE_CONFIG = {
  // 受付フォーム（掲載依頼・修正・掲載停止）のURL。Googleフォームを作成したら貼り付け
  // 空のままなら「このサイトについて」ページの受付欄へ移動します
  submitUrl: "https://docs.google.com/forms/d/e/1FAIpQLSdY0MfG_GZrweODZAZNkYvf03yNQmd9le9Ps6b6LKt3ft3lnQ/viewform",
  // GoatCounter のサイトコード（https://○○.goatcounter.com の ○○ の部分）。空のままなら計測しない
  goatcounter: "ito-event",
};

// アクセス解析 GoatCounter（Cookie を使わない。サイトコードがあるときだけ読み込む）
(function () {
  var code = window.SITE_CONFIG.goatcounter;
  if (!/^[a-z0-9-]+$/.test(code || "")) return;
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://gc.zgo.at/count.js";
  s.setAttribute("data-goatcounter", "https://" + code + ".goatcounter.com/count");
  document.head.appendChild(s);

  // 今日の訪問者数をヘッダーに表示（GoatCounter の設定で
  // 「Allow adding visitor counts on your website」をオンにしておく）
  function showToday() {
    var el = document.getElementById("visitCount");
    if (!el) return;
    var d = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 日本時間の今日
    fetch("https://" + code + ".goatcounter.com/counter/TOTAL.json?start=" + d)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.count != null) el.textContent = "今日の訪問者：" + j.count + "人"; })
      .catch(function () {});
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showToday);
  else showToday();
})();

// ホーム画面に追加して使えるようにする（電波がないときは前回の内容を表示）
if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
}
