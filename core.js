/* Shared by the local demonstration and the bound Google Apps Script. */
var InquiryCore = (function () {
  'use strict';
  var STATUSES = ['未確認', '対応中', '完了'];

  function clean(value, max) {
    return String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
  }

  function redact(value) {
    return clean(value, 1600)
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[メール省略]')
      .replace(/(?:\+81[- ]?|0)\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}/g, '[電話番号省略]')
      .replace(/https?:\/\/\S+/g, '[URL省略]')
      .replace(/@(everyone|here)/gi, '[メンション省略]')
      .replace(/<@[!&]?\d+>/g, '[メンション省略]');
  }

  function normalize(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('問い合わせの入力を確認してください。');
    var id = clean(row.id, 80);
    if (!/^[A-Z][A-Z0-9-]{2,39}$/.test(id)) throw new Error('IDは英大文字・数字・ハイフンの3〜40文字にしてください。');
    var subject = clean(row.subject, 180);
    var body = clean(row.body, 4000);
    if (!subject || !body) throw new Error(id + '：件名と問い合わせ本文が必要です。');
    var status = clean(row.status || '未確認', 20);
    if (STATUSES.indexOf(status) === -1) throw new Error(id + '：対応状況を確認してください。');
    var due = row.dueAt instanceof Date ? (Number.isFinite(row.dueAt.getTime()) ? row.dueAt.toISOString() : '') : clean(row.dueAt, 40);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(due) || !Number.isFinite(Date.parse(due))) {
      throw new Error(id + '：期限はタイムゾーン付き日時にしてください。');
    }
    var year = Number(due.slice(0, 4)), month = Number(due.slice(5, 7)), day = Number(due.slice(8, 10));
    var leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    var days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(due.slice(11, 13)) > 23) {
      throw new Error(id + '：期限に存在する日付・時刻を指定してください。');
    }
    return { id: id, subject: subject, body: body, dueAt: due, status: status };
  }

  function classify(row, now) {
    var text = row.subject + ' ' + row.body;
    var category = /エラー|ログイン|動か|停止|不具合/.test(text) ? '利用トラブル'
      : /見積|料金|請求|契約/.test(text) ? '料金・契約' : /導入|連携|研修/.test(text) ? '導入相談' : 'その他';
    var remaining = Date.parse(row.dueAt) - new Date(now).getTime();
    var priority = /業務が止|至急|緊急/.test(text) || remaining <= 4 * 3600000 ? '高' : '通常';
    var summary = redact(row.body).replace(/\s+/g, ' ').split(/[。\n]/)[0];
    if (summary.length > 100) summary = summary.slice(0, 100) + '…';
    return {
      category: category, priority: priority, summary: summary,
      deadline: remaining < 0 ? '期限超過' : remaining <= 24 * 3600000 ? '24時間以内' : '余裕あり',
      nextAction: category === '利用トラブル' ? '発生状況を確認し、担当へ引き継ぐ'
        : category === '料金・契約' ? '対象のプランと見積条件を確認する' : '希望内容と時期を確認する'
    };
  }

  function prepare(rows, options) {
    if (!options || typeof options.digest !== 'function' || !Number.isFinite(new Date(options.now).getTime())) {
      throw new Error('現在時刻と内容照合用の関数が必要です。');
    }
    var seen = Object.create(null);
    return rows.map(function (source) {
      var row = normalize(source);
      if (seen[row.id]) throw new Error('同じIDが複数あります：' + row.id);
      seen[row.id] = true;
      var detail = classify(row, options.now);
      var canonical = JSON.stringify([row.id, row.subject, row.body, row.dueAt]);
      return { row: row, detail: detail, fingerprint: options.digest(canonical) };
    });
  }

  function payload(entry, sheetUrl) {
    var d = entry.detail;
    var result = {
      allowed_mentions: { parse: [] },
      embeds: [{
        title: '確認が必要な問い合わせ｜' + entry.row.id,
        description: '**' + redact(entry.row.subject).replace(/[*_`~|\\]/g, '') + '**\n' + d.summary,
        color: d.priority === '高' ? 14769482 : 3767435,
        fields: [
          { name: '分類 / 優先度', value: d.category + ' / ' + d.priority, inline: true },
          { name: '期限', value: entry.row.dueAt + '（' + d.deadline + '）', inline: true },
          { name: '次に確認すること', value: d.nextAction }
        ],
        footer: { text: '架空データの制作デモ・ルール分類 / 対応状況は台帳で更新' }
      }]
    };
    if (sheetUrl && /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+\//.test(sheetUrl)) result.embeds[0].url = sheetUrl;
    return result;
  }

  /* Store and transport are injected. No network access or persistent state here. */
  function deliver(entries, adapter) {
    var outcomes = [];
    /* Read every record before posting anything, including a later corrupt record. */
    var seen = Object.create(null);
    var previousStates = entries.map(function (entry) {
      if (seen[entry.row.id]) throw new Error('同じIDが複数あります：' + entry.row.id);
      seen[entry.row.id] = true;
      return adapter.read(entry.row.id);
    });
    entries.forEach(function (entry, index) {
      var id = entry.row.id;
      var previous = previousStates[index];
      if (entry.row.status === '完了') { outcomes.push({ id: id, status: 'completed' }); return; }
      if (previous != null) {
        if (typeof previous !== 'object' || Array.isArray(previous) || previous.status !== 'sent' ||
            typeof previous.fingerprint !== 'string' || !previous.fingerprint ||
            typeof previous.receipt !== 'string' || !/^\d{10,25}$/.test(previous.receipt)) {
          outcomes.push({ id: id, status: 'blocked' }); return;
        }
        if (previous.fingerprint === entry.fingerprint) {
          outcomes.push({ id: id, status: 'duplicate' }); return;
        }
      }
      adapter.write(id, { status: 'sending', fingerprint: entry.fingerprint, at: adapter.now() });
      var response;
      try { response = adapter.post(payload(entry, adapter.sheetUrl)); }
      catch (_) {
        adapter.write(id, { status: 'unknown', fingerprint: entry.fingerprint, at: adapter.now() });
        outcomes.push({ id: id, status: 'unknown' }); return;
      }
      var code = response && Number.isInteger(response.code) ? response.code : 0;
      var status = code >= 200 && code < 300 && typeof response.id === 'string' && /^\d{10,25}$/.test(response.id) ? 'sent'
        : code >= 400 && code < 500 ? 'rejected' : 'unknown';
      var record = { status: status, fingerprint: entry.fingerprint, at: adapter.now() };
      if (status === 'sent') record.receipt = String(response.id);
      adapter.write(id, record);
      outcomes.push({ id: id, status: status });
    });
    return outcomes;
  }

  function samples(now) {
    var base = new Date(now).getTime();
    return [
      { id: 'DEMO-001', subject: '月額プランの見積もりについて', body: '5名で利用する場合の料金と、初期設定の見積もりを確認したいです。来週からの利用を検討しています。', dueAt: new Date(base + 48 * 3600000).toISOString(), status: '未確認' },
      { id: 'DEMO-002', subject: '管理画面にログインできません', body: '管理画面にログインできず、業務が止まっています。エラーが出る条件を確認していただけますか。', dueAt: new Date(base + 2 * 3600000).toISOString(), status: '未確認' },
      { id: 'DEMO-003', subject: 'スプレッドシートとの連携相談', body: '問い合わせの受付台帳と通知ツールを連携したいです。来月の導入に向けて対応範囲を相談したいです。', dueAt: new Date(base + 72 * 3600000).toISOString(), status: '未確認' }
    ];
  }

  return { normalize: normalize, redact: redact, classify: classify, prepare: prepare, payload: payload, deliver: deliver, samples: samples };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InquiryCore;
