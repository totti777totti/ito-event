// ===== サイト掲載一覧（伊東市イベント情報スプシの「サイト掲載一覧」タブ） =====
// 受付フォームと同じ Apps Script プロジェクトに「ファイルを追加」して貼り付ける。
// 初回だけ setupListing を実行する（1時間ごとに自動で一覧を更新するようになる）。
//
// ・サイトに載っている全イベント（Muse・伊東市サイト・伊東温泉観光協会・フォーム）を一覧にする
// ・「非表示」列に ✕ を付けると、次の更新（1時間以内）で data/hidden.json に書き出し、
//   数分後にサイトから消える。✕ を消せば元に戻る
// ・「初掲載日」が今日の行が、その日の新着（Muse の朝の報告に使う）

const LISTING = {
  SHEET_ID: '1-Ibg2cT3s1v6e_P0p-VV5Ah6B1RaRDjOzdSypcp7MD0', // 伊東市イベント情報
  TAB: 'サイト掲載一覧',
  EVENTS_URL: 'https://ito-event.planet-law.com/events.json',
  HIDDEN_PATH: 'data/hidden.json',
  GITHUB_OWNER: 'totti777totti',
  GITHUB_REPO: 'ito-event',
  GITHUB_BRANCH: 'main',
  HEADERS: ['非表示', '初掲載日', '状態', '情報源', 'タイトル', '日程', '時間', '会場', 'リンク', 'ID'],
};
const LISTING_MARKS = ['✕', '×', 'x', 'X', '✖'];

function setupListing() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (t.getHandlerFunction() === 'syncListing') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncListing').timeBased().everyHours(1).create();
  syncListing();
  Logger.log('サイト掲載一覧の自動更新を設定しました（1時間ごと）');
}

function syncListing() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const res = UrlFetchApp.fetch(LISTING.EVENTS_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('events.json の取得に失敗（' + res.getResponseCode() + '）');
    const events = JSON.parse(res.getContentText()).events || [];

    const ss = SpreadsheetApp.openById(LISTING.SHEET_ID);
    let sh = ss.getSheetByName(LISTING.TAB);
    if (!sh) sh = ss.insertSheet(LISTING.TAB);
    const H = LISTING.HEADERS;
    const col = (name) => H.indexOf(name);

    // いまの ✕ を読み取る（ID と、念のためタイトルでも覚える）
    const marked = {}; // id -> 行
    const old = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, H.length).getValues() : [];
    old.forEach((r) => {
      if (LISTING_MARKS.includes(String(r[col('非表示')]).trim()) && r[col('ID')]) marked[r[col('ID')]] = r;
    });

    const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    const rows = events.map((e) => {
      const last = (e.dates || []).slice(-1)[0];
      const ended = last && last.end < today;
      const link = (e.links && e.links[0] && e.links[0].url) || '';
      return [
        marked[e.id] ? '✕' : '',
        e.addedAt || '',
        marked[e.id] ? '非表示' : ended ? '終了' : '掲載中',
        (e.source && e.source.name) || '',
        e.title,
        listingWhen_(e),
        e.time || '',
        e.venue || '',
        link,
        e.id,
      ];
    });
    // ✕ を付けてサイトから消えたものも、✕ を外せるよう一覧に残す
    const present = new Set(events.map((e) => e.id));
    Object.keys(marked).forEach((id) => {
      if (present.has(id)) return;
      const r = marked[id].slice();
      r[col('非表示')] = '✕';
      r[col('状態')] = '非表示';
      rows.push(r);
    });
    // 新しく載ったものが上。同じ日なら開催日の早い順
    rows.sort((a, b) => String(b[1]).localeCompare(String(a[1])) || String(a[5]).localeCompare(String(b[5])));

    sh.clearContents();
    sh.getRange(1, 1, 1, H.length).setValues([H]).setFontWeight('bold').setBackground('#e7f5ff');
    if (rows.length) {
      sh.getRange(2, 1, rows.length, H.length).setNumberFormat('@').setValues(rows);
    }
    sh.setFrozenRows(1);
    const rule = SpreadsheetApp.newDataValidation().requireValueInList(['✕'], true).setAllowInvalid(true).build();
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(rule);

    // ✕ の一覧を GitHub に保存（変わったときだけ）→ サイトの更新が自動で走る
    const hidden = rows.filter((r) => r[col('非表示')] === '✕');
    const json = JSON.stringify({
      ids: hidden.map((r) => r[col('ID')]).sort(),
      titles: hidden.map((r) => r[col('タイトル')]).sort(),
    }, null, 1);
    const props = PropertiesService.getScriptProperties();
    const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8));
    if (props.getProperty('LISTING_HIDDEN_DIGEST') !== digest) {
      putFileAt_(LISTING.HIDDEN_PATH, json, 'サイト掲載一覧の非表示を反映（' + hidden.length + '件）');
      props.setProperty('LISTING_HIDDEN_DIGEST', digest);
    }
    Logger.log('サイト掲載一覧：' + rows.length + '件（非表示' + hidden.length + '件）');
  } finally {
    lock.releaseLock();
  }
}

function listingWhen_(e) {
  const ds = (e.dates || []).filter((d) => !d.recurring);
  if (!ds.length) return e.dateText || '';
  const f = (iso) => iso.slice(5).replace('-', '/');
  const one = (d) => (d.start === d.end ? f(d.start) : f(d.start) + '〜' + (d.openEnded ? '' : f(d.end)));
  return ds.slice(0, 3).map(one).join('、') + (ds.length > 3 ? ' ほか' : '');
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
