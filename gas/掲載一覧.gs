// ===== サイト掲載一覧（伊東市イベント情報スプシの「サイト掲載一覧」「サイト状況」タブ） =====
// 受付フォームと同じ Apps Script プロジェクトの「掲載一覧」ファイルに貼り付ける。
// 初回（と、この設定を変えたとき）だけ setupListing を実行する。
// 毎日 3時ごろにサイトの更新を起こし（GitHub の定時実行は数時間遅れることがあるため、こちらから起こす）、
// 4時ごろに一覧を書き出す（Muse の朝の報告 5:00 の前）。1時間ごとにも ✕ を確認する。
//
// 「サイト掲載一覧」タブ
// ・サイトに載っている全イベント（Muse・伊東市サイト・伊東温泉観光協会・フォーム）を一覧にする
// ・「非表示」列に ✕ → 1時間以内に data/hidden.json に書き出し、数分後にサイトから消える（✕ を消せば戻る）
// ・「分類の手直し」列で分類を選ぶ → 同じように data/category_overrides.json に書き出し、サイトの分類が変わる
//   （複数にするときは「祭り、花火」のように「、」で区切る。空欄に戻せば自動の分類に戻る）
// ・「重複の疑い」列：名前が似ていて開催日が重なる別のイベントがあれば、その名前を表示する
// ・「サイトで見る」列：サイト上のそのイベントの詳細を開くリンク
// ・「初掲載日」が今日の行が、その日の新着（Muse の朝の報告に使う）
//
// 「サイト状況」タブ
// ・サイトの最終更新日時と、更新が止まっていないか、昨日の訪問者数などをまとめる（Muse の朝の報告に使う）

const LISTING = {
  SHEET_ID: '1-Ibg2cT3s1v6e_P0p-VV5Ah6B1RaRDjOzdSypcp7MD0', // 伊東市イベント情報
  TAB: 'サイト掲載一覧',
  STATUS_TAB: 'サイト状況',
  SITE_URL: 'https://ito-event.planet-law.com/',
  COUNTER_URL: 'https://ito-event.goatcounter.com/counter/TOTAL.json',
  HIDDEN_PATH: 'data/hidden.json',
  CATEGORY_PATH: 'data/category_overrides.json',
  GITHUB_OWNER: 'totti777totti',
  GITHUB_REPO: 'ito-event',
  GITHUB_BRANCH: 'main',
  STALE_HOURS: 26, // これより長く更新がなければ「止まっている」とみなす
  HEADERS: ['非表示', '初掲載日', '状態', '重複の疑い', '分類', '分類の手直し', '情報源', 'タイトル', '日程', '時間', '会場',
    'サイトで見る', '元のリンク', 'ID'],
  CATEGORIES: ['花火', '祭り', '市・マルシェ', 'ライトアップ', 'スポーツ', '体験', '花・自然', '文化・クラフト', '講座・交流',
    'グルメ・出店', '音楽・ナイト', 'その他'],
};
const LISTING_MARKS = ['✕', '×', 'x', 'X', '✖'];

function setupListing() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    const fn = t.getHandlerFunction();
    if (fn === 'syncListing' || fn === 'kickSiteUpdate') ScriptApp.deleteTrigger(t);
  });
  // 毎日のサイト更新：3時ごろ（Muse の収集 2:00 のあと）。更新は数分で終わる
  ScriptApp.newTrigger('kickSiteUpdate').timeBased().everyDays(1).atHour(3).nearMinute(5).inTimezone('Asia/Tokyo').create();
  // 毎日の書き出し：4時ごろ（サイトの更新のあと、Muse の朝の報告 5:00 の前）
  ScriptApp.newTrigger('syncListing').timeBased().everyDays(1).atHour(4).nearMinute(0).inTimezone('Asia/Tokyo').create();
  // ✕・分類の手直しを早くサイトに反映するため、1時間ごとにも確認する
  ScriptApp.newTrigger('syncListing').timeBased().everyHours(1).create();
  syncListing();
  Logger.log('自動更新を設定しました（3時ごろサイトを更新・4時ごろ一覧を書き出し・1時間ごとに ✕ を確認）');
}

// サイトの更新を起こす：GitHub に小さなファイル（data/update_request.json）を保存すると、サイトの作り直しが始まる
function kickSiteUpdate() {
  const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ssXXX");
  putFileAt_(UPDATE_REQUEST_PATH, JSON.stringify({ requestedAt: now }, null, 1), 'サイトの毎日の更新を開始（Apps Script から）');
  PropertiesService.getScriptProperties().setProperty('LISTING_KICKED_DATE', now.slice(0, 10));
  Logger.log('サイトの更新を開始しました：' + now);
}
const UPDATE_REQUEST_PATH = 'data/update_request.json';

// 4時を過ぎてもサイトが今日の更新になっていなければ、1日1回だけ更新を起こし直す（念のため）
function ensureUpdatedToday_(data) {
  const now = new Date();
  const today = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
  const hour = Number(Utilities.formatDate(now, 'Asia/Tokyo', 'H'));
  if (hour < 4 || String(data.updatedAt || '').slice(0, 10) === today) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('LISTING_RETRY_DATE') === today) return;
  props.setProperty('LISTING_RETRY_DATE', today);
  kickSiteUpdate();
}

function syncListing() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const res = UrlFetchApp.fetch(LISTING.SITE_URL + 'events.json?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('events.json の取得に失敗（' + res.getResponseCode() + '）');
    const data = JSON.parse(res.getContentText());
    const events = data.events || [];
    try { ensureUpdatedToday_(data); } catch (e) { Logger.log('更新の起こし直しに失敗：' + e); }

    const ss = SpreadsheetApp.openById(LISTING.SHEET_ID);
    let sh = ss.getSheetByName(LISTING.TAB);
    if (!sh) sh = ss.insertSheet(LISTING.TAB);
    const H = LISTING.HEADERS;
    const C = {};
    H.forEach((h, i) => (C[h] = i));

    // いまの ✕ と「分類の手直し」を読み取る（列の並びが変わっても見出し名で探す）
    const kept = {}; // id -> { hide, fix, row }
    if (sh.getLastRow() > 1) {
      const all = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
      const oh = all[0].map(String);
      const at = (r, name) => (oh.indexOf(name) >= 0 ? r[oh.indexOf(name)] : '');
      all.slice(1).forEach((r) => {
        const id = String(at(r, 'ID'));
        if (!id) return;
        const hide = LISTING_MARKS.includes(String(at(r, '非表示')).trim());
        const fix = String(at(r, '分類の手直し')).trim();
        if (hide || fix) kept[id] = { hide: hide, fix: fix, row: H.map((h) => at(r, h)) };
      });
    }

    const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    const rows = events.map((e) => {
      const k = kept[e.id] || {};
      const last = (e.dates || []).slice(-1)[0];
      const ended = last && last.end < today;
      const r = new Array(H.length).fill('');
      r[C['非表示']] = k.hide ? '✕' : '';
      r[C['初掲載日']] = e.addedAt || '';
      r[C['状態']] = k.hide ? '非表示' : ended ? '終了' : '掲載中';
      r[C['分類']] = (e.categories || []).join('、');
      r[C['分類の手直し']] = k.fix || '';
      r[C['情報源']] = (e.source && e.source.name) || '';
      r[C['タイトル']] = e.title;
      r[C['日程']] = listingWhen_(e);
      r[C['時間']] = e.time || '';
      r[C['会場']] = e.venue || '';
      r[C['サイトで見る']] = LISTING.SITE_URL + '?e=' + encodeURIComponent(e.id);
      r[C['元のリンク']] = (e.links && e.links[0] && e.links[0].url) || '';
      r[C['ID']] = e.id;
      return r;
    });
    markDuplicates_(rows, events, C);

    // ✕ を付けてサイトから消えたものも、✕ を外せるよう一覧に残す
    const present = new Set(events.map((e) => e.id));
    Object.keys(kept).forEach((id) => {
      if (present.has(id) || !kept[id].hide) return;
      const r = kept[id].row.slice();
      r[C['非表示']] = '✕';
      r[C['状態']] = '非表示';
      r[C['重複の疑い']] = '';
      rows.push(r);
    });
    // 新しく載ったものが上。同じ日なら開催日の早い順
    rows.sort((a, b) => String(b[C['初掲載日']]).localeCompare(String(a[C['初掲載日']])) ||
      String(a[C['日程']]).localeCompare(String(b[C['日程']])));

    sh.clearContents();
    sh.getRange(1, 1, 1, H.length).setValues([H]).setFontWeight('bold').setBackground('#e7f5ff');
    if (rows.length) sh.getRange(2, 1, rows.length, H.length).setNumberFormat('@').setValues(rows);
    sh.setFrozenRows(1);
    const n = Math.max(sh.getMaxRows() - 1, 1);
    sh.getRange(2, C['非表示'] + 1, n, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['✕'], true).setAllowInvalid(true).build());
    sh.getRange(2, C['分類の手直し'] + 1, n, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(LISTING.CATEGORIES, true).setAllowInvalid(true).build());
    sh.getRange(1, C['分類の手直し'] + 1).setNote('分類を直したいときだけ選ぶ。複数なら「祭り、花火」のように「、」で区切る。空欄なら自動の分類');
    sh.getRange(1, C['非表示'] + 1).setNote('✕ を付けるとサイトに載せない（1時間以内に反映）');

    // ✕ と分類の手直しを GitHub に保存（変わったときだけ）→ サイトの更新が自動で走る
    const hidden = rows.filter((r) => r[C['非表示']] === '✕');
    saveIfChanged_(LISTING.HIDDEN_PATH, {
      ids: hidden.map((r) => r[C['ID']]).sort(),
      titles: hidden.map((r) => r[C['タイトル']]).sort(),
    }, 'サイト掲載一覧の非表示を反映（' + hidden.length + '件）');
    const fixes = rows.filter((r) => r[C['分類の手直し']]).map((r) => ({
      id: r[C['ID']],
      title: r[C['タイトル']],
      categories: String(r[C['分類の手直し']]).split(/[、,，\n]/).map((s) => s.trim()).filter((s) => LISTING.CATEGORIES.includes(s)),
    })).filter((x) => x.categories.length).sort((a, b) => a.id.localeCompare(b.id));
    saveIfChanged_(LISTING.CATEGORY_PATH, { items: fixes }, '分類の手直しを反映（' + fixes.length + '件）');

    writeStatus_(ss, data, rows, C, today);
    Logger.log('サイト掲載一覧：' + rows.length + '件（非表示' + hidden.length + '件・分類の手直し' + fixes.length + '件）');
  } finally {
    lock.releaseLock();
  }
}

// ---- 重複の疑い：名前が似ていて、開催日が重なる「掲載中」のイベント ----
function markDuplicates_(rows, events, C) {
  const live = events.map((e, i) => ({ e: e, i: i, key: listingKey_(e.title) }))
    .filter((x) => rows[x.i][C['状態']] === '掲載中' && x.key);
  for (let a = 0; a < live.length; a++) {
    for (let b = a + 1; b < live.length; b++) {
      const x = live[a], y = live[b];
      if (!similarKey_(x.key, y.key) || !datesOverlap_(x.e, y.e)) continue;
      addNote_(rows[x.i], C['重複の疑い'], y.e.title);
      addNote_(rows[y.i], C['重複の疑い'], x.e.title);
    }
  }
}

function addNote_(row, col, title) {
  row[col] = row[col] ? row[col] + '／' + title : title;
}

function listingKey_(title) {
  let s = String(title || '').normalize('NFKC').toLowerCase();
  s = s.replace(/第\s*\d+\s*回|令和\s*\d+\s*年度?|20\d\d\s*年?度?/g, '');
  s = s.replace(/開催(のご案内|のお知らせ|について)?|のご案内|のお知らせ|について/g, '');
  s = s.replace(/\d{1,2}\s*[月/]\s*(\d{1,2}\s*日?)?|\d{1,2}\s*日|[月火水木金土日]曜日?/g, '');
  return s.replace(/[^\p{L}\p{N}]/gu, '');
}

function similarKey_(a, b) {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 4 && l.indexOf(s) >= 0) return true;
  const grams = (t) => { const m = {}; for (let i = 0; i < t.length - 1; i++) m[t.substr(i, 2)] = (m[t.substr(i, 2)] || 0) + 1; return m; };
  const ga = grams(a), gb = grams(b);
  let common = 0, total = 0;
  Object.keys(ga).forEach((g) => { common += Math.min(ga[g], gb[g] || 0); total += ga[g]; });
  Object.keys(gb).forEach((g) => { total += gb[g]; });
  return total > 0 && (2 * common) / total >= 0.6;
}

function datesOverlap_(a, b) {
  const ra = (a.dates || []).filter((d) => !d.recurring), rb = (b.dates || []).filter((d) => !d.recurring);
  return ra.some((x) => rb.some((y) => x.start <= y.end && y.start <= x.end));
}

// ---- 「サイト状況」タブ ----
function writeStatus_(ss, data, rows, C, today) {
  let st = ss.getSheetByName(LISTING.STATUS_TAB);
  if (!st) st = ss.insertSheet(LISTING.STATUS_TAB);
  const fmt = (d) => Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');

  let updated = '不明', health = '⚠ サイトの更新日時が読み取れません';
  if (data.updatedAt) {
    const u = new Date(data.updatedAt);
    const hours = Math.floor((Date.now() - u.getTime()) / 3600000);
    updated = fmt(u);
    health = hours > LISTING.STALE_HOURS
      ? '⚠ サイトの更新が止まっています（' + hours + '時間更新なし）。GitHub の Actions を確認してください'
      : '正常';
  }

  const y = new Date(Date.now() - 86400000);
  const yIso = Utilities.formatDate(y, 'Asia/Tokyo', 'yyyy-MM-dd');
  let visitors = '取得できませんでした';
  try {
    // GoatCounter の公開カウンター。日の区切りは世界標準時（日本時間の朝9時）なので目安
    const r = UrlFetchApp.fetch(LISTING.COUNTER_URL + '?start=' + yIso + '&end=' + today, { muteHttpExceptions: true });
    if (r.getResponseCode() === 200) visitors = JSON.parse(r.getContentText()).count_unique + '人';
  } catch (e) { /* 取得できなくても一覧の更新は続ける */ }

  const live = rows.filter((r) => r[C['状態']] === '掲載中');
  const values = [
    ['項目', '内容'],
    ['確認日時', fmt(new Date())],
    ['サイトの最終更新', updated],
    ['更新の状態', health],
    ['昨日（' + yIso.slice(5).replace('-', '/') + '）の訪問者数（目安）', visitors],
    ['今日の新着', live.filter((r) => r[C['初掲載日']] === today).length + '件'],
    ['掲載中のイベント', live.length + '件'],
    ['重複の疑い', live.filter((r) => r[C['重複の疑い']]).length + '件（「サイト掲載一覧」の「重複の疑い」列）'],
    ['今週のイベントのページ', LISTING.SITE_URL + 'week.html'],
  ];
  st.clearContents();
  st.getRange(1, 1, values.length, 2).setNumberFormat('@').setValues(values);
  st.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#e7f5ff');
  st.getRange(4, 2).setFontColor(health === '正常' ? '#2b8a3e' : '#c92a2a').setFontWeight('bold');
  st.setColumnWidth(1, 220);
  st.setColumnWidth(2, 520);
}

function listingWhen_(e) {
  const ds = (e.dates || []).filter((d) => !d.recurring);
  if (!ds.length) return e.dateText || '';
  const f = (iso) => iso.slice(5).replace('-', '/');
  const one = (d) => (d.start === d.end ? f(d.start) : f(d.start) + '〜' + (d.openEnded ? '' : f(d.end)));
  return ds.slice(0, 3).map(one).join('、') + (ds.length > 3 ? ' ほか' : '');
}

function saveIfChanged_(path, obj, message) {
  const json = JSON.stringify(obj, null, 1);
  const props = PropertiesService.getScriptProperties();
  const key = 'LISTING_DIGEST_' + path;
  const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8));
  if (props.getProperty(key) === digest) return;
  putFileAt_(path, json, message);
  props.setProperty(key, digest);
}

// GitHub にファイルを保存する（受付フォームのスクリプトとは別でも動くよう、設定は LISTING に持つ）
function putFileAt_(path, content, message) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('GITHUB_TOKEN が登録されていません（プロジェクトの設定 → スクリプト プロパティ）');
  const api = 'https://api.github.com/repos/' + LISTING.GITHUB_OWNER + '/' + LISTING.GITHUB_REPO + '/contents/' + path;
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  let sha = null;
  const cur = UrlFetchApp.fetch(api + '?ref=' + LISTING.GITHUB_BRANCH, { headers: headers, muteHttpExceptions: true });
  if (cur.getResponseCode() === 200) sha = JSON.parse(cur.getContentText()).sha;
  const body = {
    message: message,
    content: Utilities.base64Encode(content, Utilities.Charset.UTF_8),
    branch: LISTING.GITHUB_BRANCH,
  };
  if (sha) body.sha = sha;
  const res = UrlFetchApp.fetch(api, {
    method: 'put', headers: headers, contentType: 'application/json',
    payload: JSON.stringify(body), muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('GitHubへの保存に失敗（' + res.getResponseCode() + '）' + res.getContentText().slice(0, 200));
  }
}
