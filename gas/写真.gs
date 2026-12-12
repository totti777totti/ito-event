// ===== イベントの写真（Google ドライブのフォルダ → サイトのトップのスライダー） =====
// 受付フォームと同じ Apps Script プロジェクトに、新しいファイル「写真」を作って貼り付ける。
// 初回（と、この設定を変えたとき）だけ setupPhotos を実行する（ドライブを読む許可を求められたら「許可」）。
// 以後は1時間ごとにフォルダを確かめ、増えた写真をサイトに載せ、消した写真をサイトからも消す。
//
// ・フォルダ：0.伊東市写真（下の PHOTOS.FOLDER_ID）
// ・新しい順に最大 PHOTOS.MAX 枚をサイトに出す
// ・サイトに載せるのは横 1600px に縮めた写真。撮影場所（GPS）などの情報は付かない
// ・写真の下に出す説明：ドライブの「説明」欄に書いたもの。なければファイル名（IMG_1234 のようなカメラの名前は出さない）

const PHOTOS = {
  FOLDER_ID: '1t6B3QNLXgewosXHzqQwFLm5U2v7gyPPE',
  MAX: 30,
  SIZE: 1600,
  PER_RUN: 8, // 1回に送る枚数（Apps Script の時間制限のため。残りは次の回に送る）
  DIR: 'site/photos/',
  JSON_PATH: 'site/photos.json',
  GITHUB_OWNER: 'totti777totti',
  GITHUB_REPO: 'ito-event',
  GITHUB_BRANCH: 'main',
};

function setupPhotos() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (t.getHandlerFunction() === 'syncPhotos') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncPhotos').timeBased().everyHours(1).create();
  syncPhotos();
  Logger.log('写真の自動更新を設定しました（1時間ごとにフォルダを確認）');
}

function syncPhotos() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const published = JSON.parse(props.getProperty('PHOTOS_PUBLISHED') || '[]'); // [{id, file, caption}]
    const byId = {};
    published.forEach((p) => { byId[p.id] = p; });

    // フォルダの写真を新しい順に
    const wanted = [];
    const it = DriveApp.getFolderById(PHOTOS.FOLDER_ID).getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (!/^image\//.test(f.getMimeType())) continue;
      wanted.push({
        id: f.getId(),
        created: f.getDateCreated().getTime(),
        ver: f.getLastUpdated().getTime().toString(36),
        caption: photoCaption_(f),
      });
    }
    wanted.sort((a, b) => b.created - a.created);
    const top = wanted.slice(0, PHOTOS.MAX);

    // 新しい写真・差し替えた写真を送る
    let sent = 0;
    const next = [];
    for (const w of top) {
      const file = PHOTOS.DIR + w.id + '-' + w.ver + '.jpg';
      const old = byId[w.id];
      if (old && old.file === file) { next.push({ id: w.id, file: file, caption: w.caption }); continue; }
      if (sent >= PHOTOS.PER_RUN) { if (old) next.push({ id: w.id, file: old.file, caption: w.caption }); continue; }
      const bytes = photoBytes_(w.id);
      if (!bytes) { if (old) next.push(old); continue; }
      photoPut_(file, Utilities.base64Encode(bytes), '写真を追加（Apps Script から）');
      sent++;
      next.push({ id: w.id, file: file, caption: w.caption });
    }

    // フォルダから消した写真・差し替え前の写真を、サイトからも消す
    const keep = {};
    next.forEach((p) => { keep[p.file] = true; });
    let removed = 0;
    published.forEach((p) => {
      if (keep[p.file]) return;
      try { photoDelete_(p.file, '写真を削除（Apps Script から）'); removed++; } catch (e) { Logger.log('削除に失敗：' + p.file + ' ' + e); }
    });

    // 一覧（photos.json）は、中身が変わったときだけ保存する。これでサイトが作り直される
    const json = JSON.stringify({
      photos: next.map((p) => ({ src: p.file.replace(/^site\//, ''), caption: p.caption })),
    }, null, 1);
    const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8));
    if (props.getProperty('PHOTOS_DIGEST') !== digest) {
      photoPut_(PHOTOS.JSON_PATH, Utilities.base64Encode(json, Utilities.Charset.UTF_8), '写真の一覧を更新（Apps Script から）');
      props.setProperty('PHOTOS_DIGEST', digest);
    }
    props.setProperty('PHOTOS_PUBLISHED', JSON.stringify(next));
    Logger.log('写真：サイトに ' + next.length + ' 枚（今回 追加 ' + sent + '・削除 ' + removed + '）'
      + (top.length > next.length ? '。残り ' + (top.length - next.length) + ' 枚は次の回に送ります' : ''));
  } finally {
    lock.releaseLock();
  }
}

// 写真の下に出す説明
function photoCaption_(f) {
  const desc = String(f.getDescription() || '').trim();
  if (desc) return desc.slice(0, 80);
  const name = f.getName().replace(/\.[^.]+$/, '').trim();
  if (/^(IMG|DSC|DSCN|PXL|P|DJI|GOPR|MVIMG|PANO)?[_\- ]?\d[\d_\- ]*$/i.test(name) || /^(IMG|DSC|PXL)[_\-]/i.test(name)) return '';
  return name.slice(0, 80);
}

// ドライブが作る縮小版（JPEG・向きを直したもの・撮影情報なし）を取り出す
function photoBytes_(id) {
  const token = ScriptApp.getOAuthToken();
  const meta = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '?fields=thumbnailLink&supportsAllDrives=true', {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true,
  });
  if (meta.getResponseCode() !== 200) { Logger.log('写真の情報を取得できません：' + id); return null; }
  const link = JSON.parse(meta.getContentText()).thumbnailLink;
  if (!link) { Logger.log('縮小版がまだできていません（次の回にやり直します）：' + id); return null; }
  const url = link.replace(/=s\d+(-[a-z0-9-]+)?$/i, '') + '=s' + PHOTOS.SIZE;
  const img = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  if (img.getResponseCode() !== 200) { Logger.log('写真を取得できません：' + id + '（' + img.getResponseCode() + '）'); return null; }
  return img.getBlob().getBytes();
}

function photoApi_(path) {
  return 'https://api.github.com/repos/' + PHOTOS.GITHUB_OWNER + '/' + PHOTOS.GITHUB_REPO + '/contents/' + encodeURI(path);
}

function photoHeaders_() {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('GITHUB_TOKEN が登録されていません（プロジェクトの設定 → スクリプト プロパティ）');
  return { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
}

function photoSha_(path, headers) {
  const cur = UrlFetchApp.fetch(photoApi_(path) + '?ref=' + PHOTOS.GITHUB_BRANCH, { headers: headers, muteHttpExceptions: true });
  return cur.getResponseCode() === 200 ? JSON.parse(cur.getContentText()).sha : null;
}

// GitHub にファイルを保存する（content は base64 の文字列）
function photoPut_(path, base64, message) {
  const headers = photoHeaders_();
  const body = { message: message, content: base64, branch: PHOTOS.GITHUB_BRANCH };
  const sha = photoSha_(path, headers);
  if (sha) body.sha = sha;
  const res = UrlFetchApp.fetch(photoApi_(path), {
    method: 'put', headers: headers, contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('GitHubへの保存に失敗（' + res.getResponseCode() + '）' + res.getContentText().slice(0, 200));
}

function photoDelete_(path, message) {
  const headers = photoHeaders_();
  const sha = photoSha_(path, headers);
  if (!sha) return;
  const res = UrlFetchApp.fetch(photoApi_(path), {
    method: 'delete', headers: headers, contentType: 'application/json',
    payload: JSON.stringify({ message: message, sha: sha, branch: PHOTOS.GITHUB_BRANCH }), muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('GitHubからの削除に失敗（' + res.getResponseCode() + '）');
}
