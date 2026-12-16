'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../core');
const now = '2026-12-16T01:00:00.000Z';
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const prepare = rows => core.prepare(rows || core.samples(now), { now, digest });

function harness(post = () => ({ code: 200, id: '100000000000000001' })) {
  const state = new Map(); const calls = [];
  return { state, calls, adapter: {
    read: id => state.get(id), write: (id, value) => state.set(id, value), now: () => now,
    post: payload => { calls.push(payload); return post(payload); }
  } };
}

test('期限と本文に基づく分類・優先度を返す', () => {
  const entries = prepare();
  assert.equal(entries[0].detail.category, '料金・契約');
  assert.equal(entries[1].detail.category, '利用トラブル');
  assert.equal(entries[1].detail.priority, '高');
  assert.equal(entries[2].detail.category, '導入相談');
  assert.match(entries[1].detail.summary, /ログイン/);
});

test('すべてのID・必須値・日時を検証してから配送へ渡す', () => {
  const rows = core.samples(now);
  assert.throws(() => prepare([rows[0], rows[0]]), /同じID/);
  assert.throws(() => prepare([{ ...rows[0], dueAt: 'tomorrow' }]), /タイムゾーン/);
  assert.throws(() => prepare([{ ...rows[0], body: '' }]), /本文/);
  assert.throws(() => prepare([{ ...rows[0], status: '勝手な状態' }]), /対応状況/);
});

test('同じ内容の再実行では追加通知しない。本文変更は新しい内容として扱う', () => {
  const h = harness();
  assert.equal(core.deliver(prepare(), h.adapter).filter(r => r.status === 'sent').length, 3);
  assert.ok(core.deliver(prepare(), h.adapter).every(r => r.status === 'duplicate'));
  const changed = core.samples(now); changed[0].body += ' 人数は確定しました。';
  assert.equal(core.deliver(prepare(changed), h.adapter)[0].status, 'sent');
  assert.equal(h.calls.length, 4);
});

test('結果不明・処理中は内容が変わっても再送しない', () => {
  const h = harness(() => { throw Error('timeout'); });
  assert.equal(core.deliver(prepare().slice(0, 1), h.adapter)[0].status, 'unknown');
  const changed = core.samples(now); changed[0].body += ' 更新しました。';
  assert.equal(core.deliver(prepare(changed).slice(0, 1), h.adapter)[0].status, 'blocked');
  h.state.set('DEMO-002', { status: 'sending' });
  assert.equal(core.deliver(prepare().slice(1, 2), h.adapter)[0].status, 'blocked');
  assert.equal(h.calls.length, 1);
});

test('5xxと受付IDのない2xxは結果不明。4xxは拒否として区別する', () => {
  for (const response of [{ code: 500 }, { code: 204 }, { code: 200, id: '<invalid>' }]) {
    const h = harness(() => response);
    assert.equal(core.deliver(prepare().slice(0, 1), h.adapter)[0].status, 'unknown');
  }
  const h = harness(() => ({ code: 429 }));
  assert.equal(core.deliver(prepare().slice(0, 1), h.adapter)[0].status, 'rejected');
  assert.equal(h.calls.length, 1); // no internal retry loop
});

test('完了済みは対象外。送信前に処理中の記録を書き込む', () => {
  const rows = core.samples(now); rows[0].status = '完了';
  const h = harness(payload => {
    const id = payload.embeds[0].title.split('｜')[1];
    assert.equal(h.state.get(id).status, 'sending');
    return { code: 200, id: '100000000000000001' };
  });
  assert.equal(core.deliver(prepare(rows), h.adapter)[0].status, 'completed');
  assert.equal(h.calls.length, 2);
});

test('通知でメンションを無効化し、よくある連絡先表記を省略する', () => {
  const rows = core.samples(now);
  rows[0].body = '連絡先 demo@example.com 090-0000-0000 https://example.com/private @everyone <@123456789012345678>。確認をお願いします。';
  const payload = core.payload(prepare(rows)[0], 'https://evil.example/path');
  const visible = JSON.stringify(payload);
  assert.ok(!visible.includes('demo@example.com'));
  assert.ok(!visible.includes('090-0000-0000'));
  assert.ok(!visible.includes('https://example.com/private'));
  assert.ok(!visible.includes('@everyone'));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.embeds[0].url, undefined);
});

test('通知記録が保存できなければ外部への送信を開始しない', () => {
  const h = harness(); h.adapter.write = () => { throw Error('storage unavailable'); };
  assert.throws(() => core.deliver(prepare(), h.adapter), /storage/);
  assert.equal(h.calls.length, 0);
});

test('Apps Scriptは実送信オフ・不正URLの場合にネットワークへ接続しない', () => {
  let externalCalls = 0;
  const props = new Map();
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => props.get(key) }) },
    UrlFetchApp: { fetch: () => { externalCalls++; throw Error('unexpected network'); } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Code.gs'), 'utf8'), context);
  assert.throws(() => context.webhookConfig_(), /オフ/);
  props.set('LIVE_ENABLED', 'true'); props.set('DISCORD_WEBHOOK_URL', 'https://discord.com.evil.example/api/webhooks/anything');
  assert.throws(() => context.webhookConfig_(), /通知先設定/);
  assert.equal(externalCalls, 0);
  assert.equal(context.demoCell_('=IMPORTXML("example", "x")')[0], "'");
});

test('送信確認の対象には内容に加えて対応状況・シート・選択位置を含める', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../Code.gs'), 'utf8'), context);
  context.sha256_ = digest;
  const selection = {
    ss: { getId: () => 'fictional-sheet' }, sheet: { getSheetId: () => 0 }, start: 2,
    entries: prepare()
  };
  const before = context.selectionDigest_(selection);
  selection.entries[0].row.status = '完了';
  assert.notEqual(context.selectionDigest_(selection), before);
  selection.entries[0].row.status = '未確認'; selection.start = 3;
  assert.notEqual(context.selectionDigest_(selection), before);
});
