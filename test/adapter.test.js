'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const core = require('../core');
const source = fs.readFileSync(path.join(__dirname, '../Code.gs'), 'utf8');
const now = '2026-12-16T01:00:00.000Z';
const headers = ['ID', '件名', '問い合わせ本文', '期限', '対応状況', '分類', '優先度', '要点', '通知状態', '通知日時', '通知ID'];
const channel = '100000000000000001';
const stateKey = id => 'inquiry-demo:fictional-sheet:' + id;

// All transport and Google services are local fakes; these tests never connect.
function harness(options = {}) {
  const events = [], logs = [], requests = [], props = new Map();
  const rows = core.samples(now).map(r => [r.id, r.subject, r.body, r.dueAt, r.status, '', '', '', '', '', '']);
  let locked = false, flushed = false;
  const webhook = 'https://discord.com/api/webhooks/' + channel + '/' + 'x'.repeat(40);
  props.set('LIVE_ENABLED', 'true'); props.set('DISCORD_WEBHOOK_URL', webhook); props.set('DISCORD_CHANNEL_ID', channel);
  const selected = { start: options.start || 2, end: options.end || 4 };
  const ui = {
    Button: { OK: 'ok', CANCEL: 'cancel' }, ButtonSet: { OK_CANCEL: 'ok_cancel' },
    alert(...args) {
      if (args.length === 3) {
        events.push('confirm'); assert.equal(locked, false);
        if (options.confirmMutation) options.confirmMutation(rows);
        return options.cancel ? 'cancel' : 'ok';
      }
      events.push('result-alert');
      if (options.expectSendResult) { assert.equal(locked, false); assert.equal(flushed, true); }
      return 'ok';
    }
  };
  const sheet = {
    getName: () => '問い合わせデモ', getSheetId: () => 0, getLastRow: () => rows.length + 1,
    getActiveRange: () => ({ getRow: () => selected.start, getLastRow: () => selected.end }),
    getRange(row, column, height, width) {
      return {
        getValues() {
          if (row === 1) return [headers.slice()];
          return rows.slice(row - 2, row - 2 + height).map(r => r.slice(column - 1, column - 1 + width));
        },
        setValues(values) {
          events.push('sheet-write'); flushed = false;
          values.forEach((valuesRow, index) => valuesRow.forEach((value, offset) => { rows[row - 2 + index][column - 1 + offset] = value; }));
        }
      };
    }
  };
  const response = (code, body) => ({ getResponseCode: () => code, getContentText: () => typeof body === 'string' ? body : JSON.stringify(body) });
  const context = vm.createContext({
    InquiryCore: core,
    SpreadsheetApp: {
      getUi: () => ui,
      getActiveSpreadsheet: () => ({ getActiveSheet: () => sheet, getId: () => 'fictional-sheet', getUrl: () => 'https://docs.google.com/spreadsheets/d/fictional-sheet/edit' }),
      flush: () => { events.push('flush'); flushed = true; }
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => props.get(key) || null,
      setProperty(key, value) {
        if (options.diagnosticWriteFails && key === 'LAST_DELIVERY_DIAGNOSTIC') throw Error('diagnostic storage unavailable');
        props.set(key, value);
      }
    }) },
    LockService: { getScriptLock: () => ({ waitLock: () => { locked = true; events.push('lock'); }, releaseLock: () => { locked = false; events.push('unlock'); } }) },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, computeDigest: (_, text) => Array.from(crypto.createHash('sha256').update(text).digest()) },
    UrlFetchApp: { fetch(url, request = {}) {
      const method = request.method || 'get'; requests.push({ method }); events.push(method);
      assert.equal(locked, true);
      if (method === 'get') {
        if (options.preflightMutation) options.preflightMutation(rows);
        return response(options.getCode || 200, options.getBody === undefined ? { channel_id: channel } : options.getBody);
      }
      const payload = JSON.parse(request.payload), id = payload.embeds[0].title.split('｜')[1];
      assert.equal(JSON.parse(props.get(stateKey(id))).status, 'sending');
      if (options.postThrows) throw Error('private transport detail ' + webhook);
      return response(options.postCode || 200, options.postBody === undefined ? { id: '10000000000000000' + requests.length } : options.postBody);
    } },
    console: { log: text => logs.push(text) }
  });
  vm.runInContext(source, context);
  return { context, rows, props, events, logs, requests, webhook, selected };
}

test('実アダプターの確認→通知記録→台帳確定→ロック解除→結果表示の順序', () => {
  const h = harness({ expectSendResult: true }); h.context.sendSelectedToDiscord();
  assert.equal(h.requests.filter(r => r.method === 'post').length, 3);
  assert.ok(h.rows.every(r => r[8] === '通知済み' && /^\d+$/.test(r[10])));
  assert.ok(h.events.lastIndexOf('flush') < h.events.lastIndexOf('unlock'));
  assert.ok(h.events.lastIndexOf('unlock') < h.events.lastIndexOf('result-alert'));
  h.context.sendSelectedToDiscord();
  assert.equal(h.requests.filter(r => r.method === 'post').length, 3);
  assert.ok(h.rows.every(r => r[8] === '同じ内容は通知済み'));
});

test('確認をキャンセルした場合、通信も台帳変更も行わない', () => {
  const h = harness({ cancel: true }); h.context.sendSelectedToDiscord();
  assert.equal(h.requests.length, 0); assert.deepEqual(h.events, ['confirm']);
  assert.ok(h.rows.every(r => r[8] === ''));
});

test('確認ダイアログ中に内容が変わった場合は通信を開始しない', () => {
  const h = harness({ confirmMutation: rows => { rows[0][2] += ' changed'; } });
  assert.throws(() => h.context.sendSelectedToDiscord(), /内容が変わりました/);
  assert.equal(h.requests.length, 0); assert.equal(h.events.at(-1), 'unlock');
});

test('通知先の確認通信中に内容が変わってもPOSTしない', () => {
  const h = harness({ preflightMutation: rows => { rows[0][4] = '完了'; } });
  assert.throws(() => h.context.sendSelectedToDiscord(), /内容が変わりました/);
  assert.deepEqual(h.requests, [{ method: 'get' }]);
});

test('通知先の不一致と不正なメタデータは送信前に止める', () => {
  for (const getBody of [{ channel_id: '999999999999999999' }, 'null', 'not json']) {
    const h = harness({ getBody });
    assert.throws(() => h.context.sendSelectedToDiscord(), /通知先/);
    assert.equal(h.requests.filter(r => r.method === 'post').length, 0);
  }
});

test('後ろの壊れた保存記録を検出してバッチ全体のPOSTを止める', () => {
  for (const raw of ['broken json', 'null', '[]']) {
    const h = harness(); h.props.set(stateKey('DEMO-003'), raw);
    assert.throws(() => h.context.sendSelectedToDiscord(), /通知記録が不正/);
    assert.equal(h.requests.filter(r => r.method === 'post').length, 0);
  }
});

test('拒否を記録し、次回もPOSTを繰り返さない。診断失敗でも成功判定を壊さない', () => {
  const h = harness({ start: 2, end: 2, postCode: 429, postBody: { code: 20028, retry_after: 3 } });
  h.context.sendSelectedToDiscord(); assert.equal(h.rows[0][8], '受付拒否');
  h.context.checkLastDemoDelivery();
  assert.ok(h.logs[0].includes('429') && h.logs[0].includes('20028'));
  assert.ok(!h.logs[0].includes(h.webhook));
  h.context.sendSelectedToDiscord(); assert.equal(h.rows[0][8], '結果確認が必要');
  assert.equal(h.requests.filter(r => r.method === 'post').length, 1);
  const success = harness({ start: 2, end: 2, diagnosticWriteFails: true });
  success.context.sendSelectedToDiscord(); assert.equal(success.rows[0][8], '通知済み');
});

test('通信例外と受付IDがない応答は結果不明として保存し、再送しない', () => {
  for (const options of [{ postThrows: true }, { postCode: 200, postBody: 'null' }, { postCode: 503, postBody: 'upstream unavailable' }]) {
    const h = harness({ start: 2, end: 2, ...options }); h.context.sendSelectedToDiscord();
    assert.equal(h.rows[0][8], '結果不明・再送停止');
    h.context.sendSelectedToDiscord(); assert.equal(h.rows[0][8], '結果確認が必要');
    assert.equal(h.requests.filter(r => r.method === 'post').length, 1);
    assert.ok(!h.logs.join('').includes(h.webhook));
  }
});

test('プレビューは台帳を確定してから表示し、外部へ通信しない', () => {
  const h = harness(); h.context.previewSelected();
  assert.equal(h.requests.length, 0); assert.equal(h.rows[1][5], '利用トラブル');
  assert.ok(h.events.indexOf('flush') < h.events.indexOf('result-alert'));
});

test('診断は秘密値や非数値の応答内容をログへ出さない', () => {
  const h = harness();
  h.props.set('LAST_DELIVERY_DIAGNOSTIC', JSON.stringify({ httpStatus: 403, discordErrorCode: h.webhook, retryAfter: h.webhook, private: h.webhook }));
  h.context.checkLastDemoDelivery();
  const safe = JSON.parse(h.logs[0].split('：')[1]);
  assert.deepEqual(safe, { httpStatus: 403, discordErrorCode: null, retryAfter: null });
  assert.equal(h.requests.length, 0);
});
