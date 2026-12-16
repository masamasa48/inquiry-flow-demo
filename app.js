(function () {
  'use strict';
  var rows, states, messages, activity, selectedId, lastEntries, busy = false;
  var base = '2026-12-16T01:00:00.000Z';
  var $ = function (id) { return document.getElementById(id); };
  var labels = { sent: '通知済み（模擬）', unknown: '結果不明', sending: '処理中', rejected: '受付拒否' };
  var outcomeText = { sent: '通知プレビューを生成しました', duplicate: '同じ内容は処理済みのため追加しません', completed: '対応完了のため通知対象から外しました', blocked: '前回の結果確認が必要なため再送を停止しました', unknown: '結果不明として記録し、再送を停止しました', rejected: '受付拒否として記録しました' };

  function el(tag, text, className) {
    var node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function addActivity(text) {
    activity.unshift({ time: new Date().toLocaleTimeString('ja-JP', { hour12: false }), text: text });
    activity = activity.slice(0, 6);
  }
  function notify(text) {
    $('notice').textContent = text;
    $('notice').hidden = false;
    clearTimeout(notify.timer);
    notify.timer = setTimeout(function () { $('notice').hidden = true; }, 4200);
  }
  async function prepare() {
    var hashes = Object.create(null);
    for (var i = 0; i < rows.length; i++) {
      var r = InquiryCore.normalize(rows[i]);
      var text = JSON.stringify([r.id, r.subject, r.body, r.dueAt]);
      var bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      hashes[text] = Array.from(new Uint8Array(bytes)).map(function (v) { return v.toString(16).padStart(2, '0'); }).join('');
    }
    lastEntries = InquiryCore.prepare(rows, { now: base, digest: function (text) { return hashes[text]; } });
    return lastEntries;
  }
  function formatDeadline(value) {
    return new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function renderMessage() {
    var area = $('message-area');
    var message = messages[selectedId];
    if (!message) {
      area.replaceChildren();
      var empty = el('div', null, 'empty-state');
      empty.append(el('span', '↗'), el('strong', '確認しやすい通知へ'), el('p', '「整理して通知をプレビュー」を押すと、要点・優先度・次の対応が表示されます。'));
      area.append(empty);
      return;
    }
    var e = message.embeds[0];
    var card = el('div', null, 'message-card' + (e.color === 14769482 ? ' urgent' : ''));
    card.append(el('h3', e.title));
    var description = e.description.split('\n');
    card.append(el('p', description[0].replace(/^\*\*|\*\*$/g, ''), 'message-subject'), el('p', description.slice(1).join('\n'), 'message-summary'));
    var fields = el('div', null, 'message-fields');
    e.fields.forEach(function (f) {
      var cell = el('div', null, f.inline ? '' : 'wide');
      cell.append(el('span', f.name), el('strong', f.name === '期限' ? formatDeadline(rows.find(function (r) { return r.id === selectedId; }).dueAt) : f.value));
      fields.append(cell);
    });
    card.append(fields, el('p', '架空データ / ルール分類 / 外部送信なし', 'message-footer'));
    area.replaceChildren(card);
  }
  function render() {
    var tbody = $('inquiry-rows');
    tbody.replaceChildren();
    rows.forEach(function (row) {
      var entry = lastEntries.find(function (e) { return e.row.id === row.id; });
      var detail = entry.detail;
      var tr = el('tr', null, selectedId === row.id ? 'selected-row' : '');
      var title = el('td');
      title.append(el('span', row.id, 'inquiry-id'));
      var selectMessage = el('button', row.subject, 'subject-link');
      selectMessage.type = 'button';
      selectMessage.addEventListener('click', function () { selectedId = row.id; render(); });
      title.append(selectMessage, el('span', '期限 ' + formatDeadline(row.dueAt), 'due-line'));
      var category = el('td');
      category.append(el('span', detail.category, 'category'), el('span', '優先度 ' + detail.priority, 'tag' + (detail.priority === '高' ? ' high' : '')));
      var statusCell = el('td');
      var status = el('select');
      status.setAttribute('aria-label', row.id + 'の対応状況');
      ['未確認', '対応中', '完了'].forEach(function (value) {
        var option = el('option', value); option.value = value; option.selected = row.status === value; status.append(option);
      });
      status.addEventListener('change', function () {
        row.status = status.value;
        addActivity(row.id + '：対応状況を「' + row.status + '」に更新');
        render();
      });
      statusCell.append(status);
      var delivery = el('td');
      var s = states[row.id];
      delivery.append(el('span', s ? labels[s.status] : '未通知', 'tag' + (!s ? ' muted' : s.status === 'sent' ? ' good' : ' warning')));
      tr.append(title, category, statusCell, delivery); tbody.append(tr);
    });
    $('unread-count').replaceChildren(document.createTextNode(String(rows.filter(function (r) { return r.status === '未確認'; }).length)), el('small', '件'));
    $('due-count').replaceChildren(document.createTextNode(String(rows.filter(function (r) { return r.status !== '完了' && Date.parse(r.dueAt) - Date.parse(base) <= 24 * 3600000; }).length)), el('small', '件'));
    $('sent-count').replaceChildren(document.createTextNode(String(Object.values(states).filter(function (s) { return s.status === 'sent'; }).length)), el('small', '件'));
    $('unknown-count').replaceChildren(document.createTextNode(String(Object.values(states).filter(function (s) { return ['sending', 'unknown'].includes(s.status); }).length)), el('small', '件'));
    var list = $('activity-list'); list.replaceChildren();
    if (!activity.length) list.append(el('li', '操作すると、ここに記録が表示されます。', 'activity-empty'));
    activity.forEach(function (item) { var li = el('li'); li.append(el('time', item.time), el('span', item.text)); list.append(li); });
    renderMessage();
    document.querySelectorAll('button, select').forEach(function (node) { node.disabled = busy; });
  }
  async function initialize(logText) {
    clearTimeout(notify.timer);
    $('notice').hidden = true;
    rows = InquiryCore.samples(base); states = Object.create(null); messages = Object.create(null); activity = []; selectedId = 'DEMO-002';
    await prepare();
    if (logText) addActivity(logText);
    $('run').replaceChildren(document.createTextNode('整理して通知をプレビュー '), el('span', '→'));
    $('run-hint').textContent = 'まずは3件をまとめて整理';
    render();
  }
  async function run(uncertain) {
    if (busy) return;
    busy = true;
    try {
      if (uncertain) await initialize('結果不明の例を開始しました（模擬状態へリセット）');
      render();
      var entries = await prepare();
      if (uncertain) entries = entries.filter(function (e) { return e.row.id === 'DEMO-002'; });
      var count = Object.keys(messages).length;
      var outcomes = InquiryCore.deliver(entries, {
        read: function (id) { return states[id]; },
        write: function (id, value) { states[id] = value; },
        now: function () { return new Date().toISOString(); },
        post: function (payload) {
          if (uncertain) throw new Error('simulated uncertain outcome');
          var id = payload.embeds[0].title.split('｜')[1];
          messages[id] = payload;
          return { code: 200, id: String(100000000000000000n + BigInt(++count)) };
        }
      });
      outcomes.forEach(function (outcome) { addActivity(outcome.id + '：' + outcomeText[outcome.status]); });
      $('run').replaceChildren(document.createTextNode('同じ内容でもう一度 '), el('span', '→'));
      $('run-hint').textContent = '同じ内容の重複処理を確認できます';
      var added = outcomes.filter(function (o) { return o.status === 'sent'; }).length;
      var title = uncertain ? '結果不明を記録しました。もう一度押しても、この問い合わせの再送は停止します。' : added === 0 ? '通知の追加はありません。処理の記録をご確認ください。' : added + '件の問い合わせから通知プレビューを作成しました。';
      notify(title);
    } catch (_) { notify('デモを実行できませんでした。HTTPSの公開ページ、またはローカルサーバーから開いてください。'); }
    finally { busy = false; render(); }
  }
  $('run').addEventListener('click', function () { run(false); });
  $('uncertain').addEventListener('click', function () { run(true); });
  $('reset').addEventListener('click', function () {
    if (busy) return;
    busy = true; render();
    initialize('デモを最初の状態に戻しました')
      .catch(function () { notify('デモを初期化できませんでした。ページを再読み込みしてください。'); })
      .finally(function () { busy = false; if (lastEntries) render(); });
  });
  busy = true;
  initialize().catch(function () { notify('HTTPSの公開ページ、またはローカルサーバーから開いてください。'); })
    .finally(function () { busy = false; if (lastEntries) render(); });
})();
