// ===== イベントの写真（Google ドライブのフォルダ → サイトのトップのスライダー） =====
// 受付フォームと同じ Apps Script プロジェクトの「写真」ファイルに貼り付ける。
// 初回（と、この設定を変えたとき）だけ setupPhotos を実行する（ドライブを読む許可を求められたら「許可」）。
// 以後は1時間ごとにフォルダを確かめ、写真の一覧（data/photos.json）が変わったら GitHub に保存する。
// GitHub 側（crawler/photos.py）が写真を取り込み、人の顔をぼかしてからサイトに載せる。
// ぼかす前の写真は GitHub に置かない。
//
// ・フォルダ：0.伊東市写真（下の PHOTOS.FOLDER_ID）。「リンクを知っている全員が閲覧可」のままにしておく（GitHub が取り込むため）
// ・新しい順に最大 PHOTOS.MAX 枚をサイトに出す
// ・写真の下に出す説明：ドライブの「説明」欄に書いたもの。なければファイル名（IMG_1234 のようなカメラの名前は出さない）

const PHOTOS = {
  FOLDER_ID: '1t6B3QNLXgewosXHzqQwFLm5U2v7gyPPE',
  MAX: 30,
  JSON_PATH: 'data/photos.json',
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
    const list = [];
    const it = DriveApp.getFolderById(PHOTOS.FOLDER_ID).getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (!/^image\//.test(f.getMimeType())) continue;
      list.push({
        id: f.getId(),
        created: f.getDateCreated().getTime(),
        ver: f.getLastUpdated().getTime().toString(36),
        caption: photoCaption_(f),
      });
    }
    list.sort((a, b) => b.created - a.created);
    const top = list.slice(0, PHOTOS.MAX).map((p) => ({ id: p.id, ver: p.ver, caption: p.caption }));
    const json = JSON.stringify({ photos: top }, null, 1);
    const props = PropertiesService.getScriptProperties();
    const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8));
    if (props.getProperty('PHOTOS_LIST_DIGEST') !== digest) {
      photoPut_(PHOTOS.JSON_PATH, Utilities.base64Encode(json, Utilities.Charset.UTF_8), '写真の一覧を更新（Apps Script から）');
      props.setProperty('PHOTOS_LIST_DIGEST', digest);
      Logger.log('写真：一覧を更新しました（' + top.length + ' 枚）。数分後に顔をぼかしてサイトに載ります');
    } else {
      Logger.log('写真：変更はありません（' + top.length + ' 枚）');
    }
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
