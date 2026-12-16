/** @OnlyCurrentDoc */
/* Bound Apps Script adapter. Paste core.js into a second script file named Core. */
var DEMO_SHEET = '問い合わせデモ';
var DEMO_HEADERS = ['ID', '件名', '問い合わせ本文', '期限', '対応状況', '分類', '優先度', '要点', '通知状態', '通知日時', '通知ID'];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('問い合わせデモ')
    .addItem('架空データを準備', 'setupDemoSheet')
    .addItem('選択行を整理・プレビュー', 'previewSelected')
    .addItem('選択行をDiscordへ通知', 'sendSelectedToDiscord').addToUi();
}

function demoCell_(value) {
  var text = String(value == null ? '' : value);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function setupDemoSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss.getSheetByName(DEMO_SHEET)) throw new Error('デモ用シートは作成済みです。既存の内容は上書きしません。');
  var sheet = ss.insertSheet(DEMO_SHEET);
  sheet.getRange(1, 1, 1, DEMO_HEADERS.length).setValues([DEMO_HEADERS]);
  var rows = InquiryCore.samples(new Date()).map(function (r) {
    return [r.id, r.subject, r.body, r.dueAt, r.status, '', '', '', '未通知', '', ''].map(demoCell_);
  });
  sheet.getRange(2, 1, rows.length, DEMO_HEADERS.length).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, DEMO_HEADERS.length).setBackground('#173b55').setFontColor('#ffffff');
  sheet.getRange(2, 5, rows.length, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['未確認', '対応中', '完了'], true).setAllowInvalid(false).build());
  sheet.setColumnWidths(2, 2, 320);
  sheet.setColumnWidth(4, 210);
  sheet.getRange(1, 1, 4, DEMO_HEADERS.length).setWrap(true);
  ss.setActiveSheet(sheet);
}

function sha256_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function selectedEntries_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getActiveSheet();
  if (sheet.getName() !== DEMO_SHEET) throw new Error('デモ用シートを選択してください。');
  var headers = sheet.getRange(1, 1, 1, DEMO_HEADERS.length).getValues()[0];
  if (JSON.stringify(headers) !== JSON.stringify(DEMO_HEADERS)) throw new Error('列名・順序が異なります。処理を止めました。');
  var range = sheet.getActiveRange();
  var start = Math.max(2, range.getRow());
  var end = Math.min(sheet.getLastRow(), range.getLastRow());
  if (end < start || end - start >= 20) throw new Error('データ行を1〜20行選択してください。');
  var allRows = sheet.getRange(2, 1, Math.max(1, sheet.getLastRow() - 1), DEMO_HEADERS.length).getValues();
  var seen = Object.create(null);
  allRows.forEach(function (r) {
    if (!r[0]) return;
    var id = String(r[0]).trim();
    if (seen[id]) throw new Error('台帳に同じIDが複数あります。通知せず確認してください。');
    seen[id] = true;
  });
  var source = sheet.getRange(start, 1, end - start + 1, DEMO_HEADERS.length).getValues();
  var rows = source.map(function (r) { return { id: r[0], subject: r[1], body: r[2], dueAt: r[3], status: r[4] }; });
  var entries = InquiryCore.prepare(rows, { now: new Date(), digest: sha256_ });
  return { ss: ss, sheet: sheet, start: start, entries: entries };
}

function writeClassification_(selection) {
  var values = selection.entries.map(function (e) { return [e.detail.category, e.detail.priority, e.detail.summary].map(demoCell_); });
  selection.sheet.getRange(selection.start, 6, values.length, 3).setValues(values);
}

function previewSelected() {
  var selection = selectedEntries_();
  writeClassification_(selection);
  SpreadsheetApp.flush();
  SpreadsheetApp.getUi().alert('整理しました。分類はルール判定です。Discordへの送信は行っていません。');
}

function selectionDigest_(selection) {
  return sha256_(JSON.stringify([
    selection.ss.getId(), selection.sheet.getSheetId(), selection.start,
    selection.entries.map(function (e) { return [e.fingerprint, e.row.status]; })
  ]));
}

function webhookConfig_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('LIVE_ENABLED') !== 'true') throw new Error('実送信はオフです。プレビューは利用できます。');
  var url = props.getProperty('DISCORD_WEBHOOK_URL') || '';
  var channel = props.getProperty('DISCORD_CHANNEL_ID') || '';
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d{10,25}\/[A-Za-z0-9_-]{30,}$/.test(url) || !/^\d{10,25}$/.test(channel)) {
    throw new Error('デモ専用の通知先設定を確認してください。設定値はログに表示しません。');
  }
  return { url: url, channel: channel, props: props };
}

function webhookObject_(response) {
  try {
    var value = JSON.parse(response.getContentText());
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (_) { return {}; }
}

/* Manual diagnosis only. Never prints the secret URL or the response body. */
function checkDemoConnection() {
  var config = webhookConfig_();
  var response;
  try { response = UrlFetchApp.fetch(config.url, { muteHttpExceptions: true, followRedirects: false }); }
  catch (_) { console.log('接続確認：通信を開始できませんでした。秘密の設定値は表示しません。'); return; }
  var code = response.getResponseCode();
  var body = webhookObject_(response);
  console.log('接続確認：' + JSON.stringify({ httpStatus: code, channelMatches: code === 200 && String(body.channel_id) === config.channel, discordErrorCode: typeof body.code === 'number' ? body.code : null }));
}

/* Read only the safe diagnostic fields, never the webhook URL or raw response. */
function checkLastDemoDelivery() {
  var raw = PropertiesService.getScriptProperties().getProperty('LAST_DELIVERY_DIAGNOSTIC');
  if (!raw) { console.log('通知の診断記録はまだありません。'); return; }
  var value;
  try { value = JSON.parse(raw); } catch (_) { console.log('通知の診断記録を読み取れません。'); return; }
  console.log('通知受付：' + JSON.stringify({
    httpStatus: typeof value.httpStatus === 'number' ? value.httpStatus : null,
    discordErrorCode: typeof value.discordErrorCode === 'number' ? value.discordErrorCode : null,
    retryAfter: typeof value.retryAfter === 'number' ? value.retryAfter : null
  }));
}

function sendSelectedToDiscord() {
  var ui = SpreadsheetApp.getUi();
  var before = selectedEntries_();
  var config = webhookConfig_();
  var ids = before.entries.map(function (e) { return e.row.id; }).join(', ');
  var digest = selectionDigest_(before);
  if (ui.alert('Discordへ送信', '選択した ' + before.entries.length + '件（' + ids + '）の件名・要点・期限を、設定したデモ用チャンネル ' + config.channel + ' へ送ります。氏名などは本文から自動で完全除去できないため、架空データのみを使用してください。続けますか？', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  var resultMessage;
  try {
    var selection = selectedEntries_();
    var current = selectionDigest_(selection);
    if (current !== digest) throw new Error('確認中に内容が変わりました。もう一度プレビューしてください。');
    var latestConfig = webhookConfig_();
    if (latestConfig.url !== config.url || latestConfig.channel !== config.channel) throw new Error('確認中に通知先が変わりました。送信せず確認してください。');
    var check;
    try { check = UrlFetchApp.fetch(config.url, { muteHttpExceptions: true, followRedirects: false }); }
    catch (_) { throw new Error('通知先に接続できません。送信していません。'); }
    if (check.getResponseCode() !== 200) throw new Error('通知先を確認できません。送信していません。');
    var meta = webhookObject_(check);
    if (String(meta.channel_id) !== config.channel) throw new Error('設定された通知先と一致しません。送信していません。');
    selection = selectedEntries_();
    if (selectionDigest_(selection) !== digest) throw new Error('通知先の確認中に内容が変わりました。送信せず確認してください。');
    var stateKey = 'inquiry-demo:' + selection.ss.getId() + ':';
    var adapter = {
      sheetUrl: selection.ss.getUrl() + '#gid=' + selection.sheet.getSheetId(),
      now: function () { return new Date().toISOString(); },
      read: function (id) {
        var value = config.props.getProperty(stateKey + id);
        if (!value) return null;
        try {
          var record = JSON.parse(value);
          if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('invalid record');
          return record;
        } catch (_) { throw new Error('通知記録が不正です。上書きせず確認してください。'); }
      },
      write: function (id, value) { config.props.setProperty(stateKey + id, JSON.stringify(value)); },
      post: function (body) {
        var response = UrlFetchApp.fetch(config.url + '?wait=true', {
          method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
          muteHttpExceptions: true, followRedirects: false
        });
        var receipt = webhookObject_(response);
        var code = response.getResponseCode();
        try {
          config.props.setProperty('LAST_DELIVERY_DIAGNOSTIC', JSON.stringify({
            httpStatus: code,
            discordErrorCode: typeof receipt.code === 'number' ? receipt.code : null,
            retryAfter: typeof receipt.retry_after === 'number' ? receipt.retry_after : null
          }));
        } catch (_) { /* Diagnostic storage must not change the delivery result. */ }
        return { code: code, id: receipt.id };
      }
    };
    writeClassification_(selection);
    var results = InquiryCore.deliver(selection.entries, adapter);
    var labels = { sent: '通知済み', duplicate: '同じ内容は通知済み', blocked: '結果確認が必要', unknown: '結果不明・再送停止', rejected: '受付拒否', completed: '完了のため対象外' };
    results.forEach(function (result, i) {
      var state = adapter.read(result.id) || {};
      selection.sheet.getRange(selection.start + i, 9, 1, 3).setValues([[
        labels[result.status], state.at || '', state.receipt || ''
      ].map(demoCell_)]);
    });
    resultMessage = results.map(function (r) { return r.id + '：' + labels[r.status]; }).join('\n');
  } finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
  ui.alert(resultMessage);
}
