/**
 * 止まっている行の2行目と、操作の種類の札（`public/js/wait-line.js`）。
 *
 * import ゼロの純関数なので Node から呼べる（`groups.test.mjs` と同じ形）。
 * 見るのは4つ。
 * - 札の語彙を画面が持たないこと … 日本語と説明は `meta.riskLabels`（サーバーが配る）を引数で受ける。
 *   labels に無い語・無い値は null（札を出さない）
 * - 中身が無いときの一言（`noContentOf`）が1か所にあること。断定しない言い方
 * - `wantsOf` はツールの中身だけ。**`stateReason` へ落とさない**（画面から起こした実行の
 *   needs-approval は waitingFor が null で来て、許可と無関係な理由が2行目に出ていた）
 * - 一覧の鍵（`wantsKey`）が区切り文字で衝突しないこと
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { riskTagOf, noContentOf, wantsOf, wantsKey } from '../public/js/wait-line.js';

/** サーバーが `meta.riskLabels` で配る形（中身は仮。画面側が語を持たないことを見るため、わざと実物と変える） */
const LABELS = {
  irreversible: { text: 'T-irr', tip: 'tip-irr' },
  outward: { text: 'T-out', tip: 'tip-out' },
  readonly: { text: 'T-ro', tip: 'tip-ro' },
};

const row = (state, over = {}) => ({ sessionId: 'a', state, ...over });

test('riskTagOf: labels にある語だけ札にし、文言は labels のものをそのまま使う', () => {
  assert.deepEqual(riskTagOf('irreversible', LABELS), { key: 'irreversible', text: 'T-irr', tip: 'tip-irr' });
  assert.equal(riskTagOf('outward', LABELS).text, 'T-out');
  assert.equal(riskTagOf('readonly', LABELS).tip, 'tip-ro');
});

test('riskTagOf: 無い値・知らない語・labels が無い・形が違うときは null', () => {
  for (const v of [null, undefined, '', 'safe', 'toString', '__proto__', 3, {}]) assert.equal(riskTagOf(v, LABELS), null, String(v));
  for (const l of [undefined, null, {}, 'x', []]) assert.equal(riskTagOf('outward', l), null, String(l));
  // 文字でない text・空の text は札にしない（空の札を出さない）
  assert.equal(riskTagOf('outward', { outward: { text: '', tip: 't' } }), null);
  assert.equal(riskTagOf('outward', { outward: { text: 3, tip: 't' } }), null);
  assert.equal(riskTagOf('outward', { outward: null }), null);
});

test('riskTagOf: tip が無い labels でも落ちず、tip は空にする', () => {
  assert.deepEqual(riskTagOf('outward', { outward: { text: 'X' } }), { key: 'outward', text: 'X', tip: '' });
});

test('wait-line.js は札の日本語を持たない（語彙の出どころはサーバーの meta.riskLabels の1つ）', () => {
  const code = fs.readFileSync(fileURLToPath(new URL('../public/js/wait-line.js', import.meta.url)), 'utf8')
    .split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
  for (const w of ['取り返しがつかない', '外へ出す', '読むだけ', 'RISKS']) {
    assert.ok(!code.includes(w), `${w} を画面側に持っている（meta.riskLabels から引く）`);
  }
});

test('noContentOf: 質問待ちとプラン承認待ちは断定しない一言。ほかの状態は null', () => {
  assert.equal(noContentOf('needs-answer'), '質問か許可のダイアログを開いています（中身は答えるまでログに書かれません）');
  assert.equal(noContentOf('needs-plan-approval'), 'プランの承認か質問を開いています（中身はまだログに書かれません）');
  for (const s of ['needs-approval', 'awaiting-reply', 'running', 'ended', 'unknown', 'toString', undefined, null]) {
    assert.equal(noContentOf(s), null, String(s));
  }
  // 「プランの本文は詳細で読めます」は嘘になった（中身はログに無い）
  assert.doesNotMatch(noContentOf('needs-plan-approval'), /詳細で読めます/);
});

test('wantsOf: waitingFor があればツールと中身だけ。tool が無ければ ?', () => {
  assert.deepEqual(wantsOf(row('needs-approval', { waitingFor: { tool: 'Bash', detail: 'git push', risk: 'outward' } })),
    { tool: 'Bash', detail: 'git push' });
  assert.deepEqual(wantsOf(row('needs-approval', { waitingFor: {} })), { tool: '?', detail: null });
});

test('wantsOf: waitingFor が無ければ null。stateReason へ落とさない', () => {
  // 画面から起こした実行の needs-approval は waitingFor が null で来て、stateReason は
  // 「この画面から起こしたセッション…」のような許可と無関係な理由だった
  assert.equal(wantsOf(row('needs-approval', { waitingFor: null, stateReason: 'この画面から起こしたセッション' })), null);
  assert.equal(wantsOf(row('needs-answer', { waitingFor: null, stateReason: '根拠' })), null);
  assert.equal(wantsOf(undefined), null);
});

test('wantsKey: 求めているものか中身の無い一言が変われば変わり、無ければ空', () => {
  const a = row('needs-approval', { waitingFor: { tool: 'Bash', detail: 'ls', risk: 'readonly' } });
  const b = row('needs-approval', { waitingFor: { tool: 'Bash', detail: 'ls', risk: 'irreversible' } });
  assert.notEqual(wantsKey(a), wantsKey(b), '種類が変わったら一覧を組み直す');
  assert.equal(wantsKey(row('needs-approval')), '');
  assert.equal(wantsKey(row('needs-approval', { stateReason: 'この画面から起こしたセッション' })), '', '理由では鍵を揺らさない');
  assert.notEqual(wantsKey(row('needs-answer')), '', '中身の無い質問待ちも出すので鍵に入る');
  assert.notEqual(wantsKey(row('needs-answer')), wantsKey(row('needs-plan-approval')));
});

test('wantsKey: 区切り文字を含む中身でも別の組が衝突しない', () => {
  const k = (tool, detail) => wantsKey(row('needs-approval', { waitingFor: { tool, detail } }));
  assert.notEqual(k('a/b', 'c'), k('a', 'b/c'));
  assert.notEqual(k('a', '/'), k('a/', ''));
});
