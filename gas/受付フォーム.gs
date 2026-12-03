/**
 * 伊東イベントカレンダー 受付フォーム 連携スクリプト（Google Apps Script）
 *
 * 1つのフォームで次の3種類の依頼を受け付けます。
 *   ・新しいイベントの掲載依頼
 *   ・掲載内容の修正依頼
 *   ・掲載停止の依頼
 *
 * できること
 *  1. 「初期設定（setup）」を1回実行すると、フォームを自動で作成し、このスプレッドシートに回答が集まるようにする
 *  2. 依頼が届くと、種類ごとにメールで通知し、「承認」列を「未確認」にする
 *  3. 掲載依頼の行で「OK」を選ぶと、数分でサイトに自動掲載される
 *     （掲載に必要な項目だけを GitHub に送る。担当者名・メール・電話は送らない）
 *  4. 掲載停止の行で「非表示にする」を選ぶと、そのイベントがサイトから消える
 *     （観光協会やSNSから自動で集めたイベントも含む。イベント名で照合）
 *  5. 修正依頼は、内容を見て元の行を直す（承認済みの掲載依頼なら自動で反映）か、Claude に依頼する
 *
 * 使い方は 公開手順書.md の「受付フォーム」の章を参照してください。
 */

// ===== 設定（ここだけ書き換えてください） =====
const CONFIG = {
  GITHUB_OWNER: '',            // GitHubのユーザー名（例：planet-gyosei）
  GITHUB_REPO: 'ito-event',
  GITHUB_BRANCH: 'main',
  GITHUB_PATH: 'data/form_events.json',
  SITE_URL: 'https://ito-event.planet-law.com/',
  NOTIFY_EMAIL: '',            // 通知先。空欄ならこのスクリプトを設定した人のメールアドレス
};
// GitHubの鍵（トークン）は、コードに書かずに
// 「プロジェクトの設定 → スクリプト プロパティ」に GITHUB_TOKEN という名前で登録してください。

// ===== フォームの質問（見出し名で列を探すので、作成後に質問名を変えないでください） =====
const Q = {
  kind: 'ご依頼の種類',
  // 掲載依頼
  title: 'イベント名',
  start: '開催日（初日）',
  end: '最終日（複数日にわたる場合）',
  other: 'そのほかの開催日',
  time: '開催時間',
  venue: '会場名',
  address: '会場の住所',
  cats: 'カテゴリ',
  summary: '紹介文（100字以内）',
  url: '公式サイト・SNSのURL',
  fee: '料金',
  organizer: '主催者名（団体名・店名）',
  consent: '掲載への同意',
  // 修正・停止
  target: '対象のイベント名',
  targetDate: '対象のイベントの開催日',
  detail: 'ご依頼の内容',
  relation: 'イベントとのご関係',
  // 連絡先（共通）
  person: 'お名前',
  email: 'メールアドレス',
  tel: '電話番号',
  news: 'プラネット行政書士事務所からのお知らせ',
};
const KIND = { NEW: '新しいイベントの掲載依頼', FIX: '掲載内容の修正依頼', STOP: '掲載停止の依頼' };
const STATUS_HEADER = '承認';
const STATUS = {
  NEW: '未確認',
  OK: 'OK',            // 掲載依頼：サイトに掲載する
  NG: '掲載しない',     // 掲載依頼：掲載を見送る／掲載をやめる
  HIDE: '非表示にする', // 停止依頼：対象のイベントをサイトから消す
  DONE: '対応済み',     // 修正依頼など：対応が終わった
};
const CATS = ['花火', '祭り', '市・マルシェ', 'グルメ・出店', 'ライトアップ', '花・自然', 'スポーツ', '体験',
  '文化・クラフト', '講座・交流', '音楽・ナイト', 'その他'];

// ===== メニュー =====
function onOpen() {
  SpreadsheetApp.getUi().createMenu('イベントカレンダー')
    .addItem('いますぐサイトに反映', 'syncToGitHub')
    .addSeparator()
    .addItem('初期設定（最初に1回だけ）', 'setup')
    .addToUi();
}

// ===== 初期設定 =====
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();

  let form;
  const formId = props.getProperty('FORM_ID');
  if (formId) {
    form = FormApp.openById(formId);
  } else {
    form = FormApp.create('伊東イベントカレンダー 受付フォーム（掲載依頼・修正・掲載停止）');
    buildForm_(form);
    form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
    props.setProperty('FORM_ID', form.getId());
    SpreadsheetApp.flush();
    Utilities.sleep(3000);
  }

  const sheet = responseSheet_();
  sheet.setName('受付');
  addStatusColumn_(sheet);

  ScriptApp.getProjectTriggers().forEach((t) => {
    if (['onFormSubmitHandler', 'onEditHandler'].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onFormSubmitHandler').forSpreadsheet(ss).onFormSubmit().create();
  ScriptApp.newTrigger('onEditHandler').forSpreadsheet(ss).onEdit().create();

  const msg =
    '初期設定が完了しました。\n\n' +
    '■ 主催者に案内するフォームのURL\n' + form.getPublishedUrl() + '\n\n' +
    '■ フォームの編集画面\n' + form.getEditUrl() + '\n\n' +
    'フォームのURLを Claude に伝えるか、site/config.js の submitUrl に貼り付けてください。\n' +
    (props.getProperty('GITHUB_TOKEN') ? '' : '\n※ まだ GITHUB_TOKEN が登録されていません。手順書に沿って登録してください。');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* エディタから実行した場合 */ }
}

function buildForm_(form) {
  form.setDescription(
    '非公式のイベントカレンダー「伊東イベントカレンダー」（' + CONFIG.SITE_URL + '　運営：プラネット行政書士事務所）の受付フォームです。\n' +
    '・伊東市内で開催されるイベントの掲載依頼（無料）\n' +
    '・掲載内容の修正のご依頼\n' +
    '・掲載停止のご依頼\n' +
    'を受け付けています。内容を確認のうえ、速やかに対応いたします。');
  form.setConfirmationMessage('ご依頼ありがとうございました。内容を確認のうえ対応いたします。');
  form.setAllowResponseEdits(false);
  form.setLimitOneResponsePerUser(false);

  // 1ページ目：依頼の種類
  const kindItem = form.addMultipleChoiceItem().setTitle(Q.kind).setRequired(true);

  // 2ページ目：掲載依頼
  const pNew = form.addPageBreakItem().setTitle('イベントの情報（サイトに掲載します）');
  form.addTextItem().setTitle(Q.title).setRequired(true);
  form.addDateItem().setTitle(Q.start).setRequired(true);
  form.addDateItem().setTitle(Q.end).setHelpText('1日だけの場合は空欄のままにしてください');
  form.addParagraphTextItem().setTitle(Q.other)
    .setHelpText('開催日がとびとびの場合に記入してください。例：1月17日、1月24日、1月31日');
  form.addTextItem().setTitle(Q.time).setHelpText('例：10:00〜15:00');
  form.addTextItem().setTitle(Q.venue).setRequired(true);
  form.addTextItem().setTitle(Q.address).setHelpText('例：静岡県伊東市湯川1-16-1（エリア分けに使います）');
  form.addCheckboxItem().setTitle(Q.cats).setChoiceValues(CATS);
  form.addParagraphTextItem().setTitle(Q.summary)
    .setHelpText('ご自身の言葉でお書きください（ほかのサイトの文章の転載はご遠慮ください）')
    .setValidation(FormApp.createParagraphTextValidation().requireTextLengthLessThanOrEqualTo(100).build());
  form.addTextItem().setTitle(Q.url)
    .setValidation(FormApp.createTextValidation().requireTextIsUrl().build());
  form.addTextItem().setTitle(Q.fee).setHelpText('例：無料、500円（小学生以下無料）');
  form.addTextItem().setTitle(Q.organizer).setRequired(true);
  form.addCheckboxItem().setTitle(Q.consent).setRequired(true)
    .setChoiceValues(['入力内容を伊東イベントカレンダーに掲載することに同意します（次のページのご連絡先は掲載しません）。表記を整えるため、内容を一部編集する場合があります。']);

  // 3ページ目：修正・停止
  const pFix = form.addPageBreakItem().setTitle('修正・掲載停止のご依頼')
    .setHelpText('対象のイベントと、ご依頼の内容をお知らせください。');
  form.addTextItem().setTitle(Q.target).setRequired(true)
    .setHelpText('サイトに表示されているイベント名をそのままご記入ください');
  form.addTextItem().setTitle(Q.targetDate).setHelpText('例：12月19日');
  form.addParagraphTextItem().setTitle(Q.detail).setRequired(true)
    .setHelpText('修正の場合は、正しい内容をご記入ください。掲載停止の場合は、差し支えなければ理由をお知らせください。');
  form.addMultipleChoiceItem().setTitle(Q.relation).setRequired(true)
    .setChoiceValues(['主催者', '出店者・出演者', '会場の関係者', 'その他']);

  // 4ページ目：連絡先（共通）
  const pContact = form.addPageBreakItem().setTitle('ご連絡先（サイトには掲載しません）')
    .setHelpText('内容の確認のためにご連絡することがあります。');
  form.addTextItem().setTitle(Q.person).setRequired(true);
  form.addTextItem().setTitle(Q.email).setRequired(true)
    .setValidation(FormApp.createTextValidation().requireTextIsEmail().build());
  form.addTextItem().setTitle(Q.tel);
  form.addCheckboxItem().setTitle(Q.news)
    .setChoiceValues(['補助金・許認可など、事業者向けのお知らせをメールで受け取る（任意）']);

  // 分岐：種類に応じて2ページ目か3ページ目へ。2ページ目のあとは連絡先へ飛ぶ
  kindItem.setChoices([
    kindItem.createChoice(KIND.NEW, pNew),
    kindItem.createChoice(KIND.FIX, pFix),
    kindItem.createChoice(KIND.STOP, pFix),
  ]);
  pFix.setGoToPage(pContact); // 「掲載依頼」ページを終えたら、修正ページを飛ばして連絡先へ
}

function responseSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const formId = PropertiesService.getScriptProperties().getProperty('FORM_ID');
  const sheet = ss.getSheets().find((s) => {
    const u = s.getFormUrl();
    return u && formId && FormApp.openByUrl(u).getId() === formId;
  });
  if (!sheet) throw new Error('フォームの回答シートが見つかりません。もう一度「初期設定」を実行してください。');
  return sheet;
}

function addStatusColumn_(sheet) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  let col = headers.indexOf(STATUS_HEADER) + 1;
  if (!col) {
    col = sheet.getLastColumn() + 1;
    sheet.getRange(1, col).setValue(STATUS_HEADER).setFontWeight('bold').setBackground('#fff3bf');
  }
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList([STATUS.NEW, STATUS.OK, STATUS.NG, STATUS.HIDE, STATUS.DONE], true).build();
  sheet.getRange(2, col, sheet.getMaxRows() - 1, 1).setDataValidation(rule);
  sheet.setFrozenRows(1);
  return col;
}

// ===== 依頼が届いたとき =====
function onFormSubmitHandler(e) {
  const sheet = e.range.getSheet();
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const col = headers.indexOf(STATUS_HEADER) + 1;
  if (col) sheet.getRange(e.range.getRow(), col).setValue(STATUS.NEW);

  const v = (k) => ((e.namedValues[Q[k]] || [''])[0] || '').toString();
  const kind = v('kind') || KIND.NEW;
  const contact = [
    '依頼者：' + v('person') + '（' + v('email') + (v('tel') ? ' / ' + v('tel') : '') + '）',
    'お知らせ希望：' + (v('news') ? 'あり' : 'なし'),
  ];
  let subject, lines;
  if (kind === KIND.NEW) {
    subject = '【伊東イベントカレンダー】掲載依頼：' + v('title');
    lines = [
      '新しいイベントの掲載依頼が届きました。', '',
      'イベント名：' + v('title'),
      '開催日：' + v('start') + (v('end') ? ' 〜 ' + v('end') : '') + (v('other') ? '（ほか ' + v('other') + '）' : ''),
      '時間：' + v('time'),
      '会場：' + v('venue'),
      '主催：' + v('organizer'),
      '紹介文：' + v('summary'),
      'URL：' + v('url'), '',
    ].concat(contact, ['',
      '→ 内容を確認し、スプレッドシートの「承認」列で「OK」を選ぶと、数分でサイトに掲載されます。']);
  } else {
    const isStop = kind === KIND.STOP;
    subject = '【伊東イベントカレンダー】' + (isStop ? '掲載停止の依頼' : '修正依頼') + '：' + v('target');
    lines = [
      kind + 'が届きました。', '',
      '対象のイベント：' + v('target') + (v('targetDate') ? '（' + v('targetDate') + '）' : ''),
      'ご関係：' + v('relation'),
      'ご依頼の内容：', v('detail'), '',
    ].concat(contact, ['',
      isStop
        ? '→ 依頼者がイベントの関係者であることを確認したら、「承認」列で「非表示にする」を選んでください。数分でサイトから消えます。'
        : '→ フォームから掲載したイベントなら、元の行を直すと自動で反映されます。自動で集めたイベントの修正は、Claude に依頼してください。対応後は「対応済み」を選んでください。']);
  }
  lines.push(SpreadsheetApp.getActiveSpreadsheet().getUrl());
  MailApp.sendEmail(CONFIG.NOTIFY_EMAIL || Session.getEffectiveUser().getEmail(), subject, lines.join('\n'));
}

// ===== 承認列などが変更されたとき =====
function onEditHandler(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  let respSheet;
  try { respSheet = responseSheet_(); } catch (err) { return; }
  if (sheet.getSheetId() !== respSheet.getSheetId() || e.range.getRow() < 2) return;

  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const statusCol = headers.indexOf(STATUS_HEADER) + 1;
  const c1 = e.range.getColumn(), c2 = c1 + e.range.getNumColumns() - 1;
  const touchesStatus = statusCol >= c1 && statusCol <= c2;
  const rowsLive = sheet.getRange(e.range.getRow(), statusCol, e.range.getNumRows(), 1).getValues()
    .some((r) => r[0] === STATUS.OK || r[0] === STATUS.HIDE);
  if (touchesStatus || rowsLive) syncToGitHub();
}

// ===== 承認済みの掲載依頼と、非表示にするイベントをサイトに送る =====
function syncToGitHub() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const sheet = responseSheet_();
    const values = sheet.getDataRange().getValues();
    const headers = values.shift();
    const get = (row, k) => {
      const i = headers.indexOf(Q[k]);
      return i < 0 ? '' : row[i];
    };
    const statusIdx = headers.indexOf(STATUS_HEADER);
    const kindOf = (row) => str_(get(row, 'kind')) || KIND.NEW;

    const events = values
      .filter((row) => kindOf(row) === KIND.NEW && row[statusIdx] === STATUS.OK)
      .map((row) => ({
        id: 'form-' + fmt_(row[0], 'yyyyMMddHHmmss'),
        title: str_(get(row, 'title')),
        start: fmt_(get(row, 'start'), 'yyyy-MM-dd'),
        end: fmt_(get(row, 'end'), 'yyyy-MM-dd'),
        otherDates: str_(get(row, 'other')),
        time: str_(get(row, 'time')),
        venue: str_(get(row, 'venue')),
        address: str_(get(row, 'address')),
        categories: str_(get(row, 'cats')).split(/\s*,\s*/).filter(Boolean),
        summary: str_(get(row, 'summary')).slice(0, 120),
        url: str_(get(row, 'url')),
        fee: str_(get(row, 'fee')),
        organizer: str_(get(row, 'organizer')),
      }))
      .filter((ev) => ev.title && ev.start);

    const hidden = values
      .filter((row) => kindOf(row) !== KIND.NEW && row[statusIdx] === STATUS.HIDE)
      .map((row) => str_(get(row, 'target')))
      .filter(Boolean);

    const json = JSON.stringify({ events: events, hiddenTitles: hidden }, null, 1);
    const props = PropertiesService.getScriptProperties();
    const digest = Utilities.base64Encode(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, json, Utilities.Charset.UTF_8));
    if (props.getProperty('LAST_DIGEST') === digest) {
      toast_('サイトの内容はすでに最新です。');
      return;
    }
    putFile_(json, '受付フォームの内容を反映（掲載' + events.length + '件・非表示' + hidden.length + '件）');
    props.setProperty('LAST_DIGEST', digest);
    toast_('サイトに反映しました（掲載' + events.length + '件・非表示' + hidden.length + '件）。数分後に表示が更新されます。');
  } catch (err) {
    toast_('反映に失敗しました：' + err.message);
    throw err;
  } finally {
    lock.releaseLock();
  }
}

function putFile_(content, message) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('GITHUB_TOKEN が登録されていません');
  if (!CONFIG.GITHUB_OWNER) throw new Error('CONFIG.GITHUB_OWNER（GitHubユーザー名）が未設定です');
  const api = 'https://api.github.com/repos/' + CONFIG.GITHUB_OWNER + '/' + CONFIG.GITHUB_REPO +
    '/contents/' + CONFIG.GITHUB_PATH;
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  let sha = null;
  const cur = UrlFetchApp.fetch(api + '?ref=' + CONFIG.GITHUB_BRANCH, { headers: headers, muteHttpExceptions: true });
  if (cur.getResponseCode() === 200) sha = JSON.parse(cur.getContentText()).sha;

  const body = {
    message: message,
    content: Utilities.base64Encode(content, Utilities.Charset.UTF_8),
    branch: CONFIG.GITHUB_BRANCH,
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

// ===== 小さな道具 =====
function fmt_(v, pattern) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', pattern);
  return v ? String(v).trim() : '';
}
function str_(v) { return v == null ? '' : String(v).trim(); }
function toast_(msg) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'イベントカレンダー', 8); } catch (e) { Logger.log(msg); }
}
