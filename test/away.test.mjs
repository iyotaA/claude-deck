/**
 * 離れてる間の変化（`public/js/away.js`）と、その配線の字面。
 *
 * `away.js` は層0 の純関数（DOM・`localStorage`・`Date.now()` に触らない）なので Node から呼べる
 * （`wait-line.test.mjs` と同じ形）。見るのは次のこと。
 *
 * - 5分（`AWAY_MS`）以上離れて戻ると、そのあいだに止まった行・終わった行に点が付く。5分未満は見ていた扱い
 * - 離れる前から「あなたの番」・終わっていた行には付かない。新しく現れた行は今の形で数える
 * - 見ているあいだに変わった行には付かない
 * - 点は 開く・確認した・その状態から動いた・一覧から消えた で消え、同じ状態に戻っても復活しない
 * - 一覧の上の1行（`bannerOf`）は残っている点から数え、0 になれば消える。変化なしの1行。記録が無ければ何も出さない
 * - 長さの言い方（分・時間分・日をまたぐ）
 * - 保存して読み直すと同じ状態に戻る。壊れた保存・未知の版・大きすぎる保存で落ちず、初めからになる
 * - 「あなたの番」と「終わった」の状態の集合が `groups.js` から来ていること（書き写していない）
 *
 * 配線（`away-watch.js` / `stream.js` / `session.js` / `list.js`）は DOM と `localStorage` を触るので
 * import できない。**ブラウザで開くまで気づけないのに字面で分かること**だけを、コメントを落としてから読む。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AWAY_MS, AWAY_VERSION, AWAY_MAX_IDS, AWAY_ID_MAX, AWAY_MAX_CHARS, DOT_TEXT, AWAY_ACK, REQUIRE_BY_STATUS,
  emptyAwayState, observe, leave, arrive, touch, openRow, acknowledge,
  dotOf, bannerOf, foldDotText, awaySpanText, parseAwayState, serializeAwayState, shouldWrite,
} from '../public/js/away.js';
import { YOURS_GROUPS, STATE_GROUPS, YOURS_STATES, DONE_STATES } from '../public/js/groups.js';
import { dayText } from '../public/js/day-text.js';
import { NOTIFY_RULES } from '../src/notify/watch.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const JS_DIR = path.join(REPO, 'public', 'js');
const CSS_DIR = path.join(REPO, 'public', 'css');

const MIN = 60 * 1000;
/** 地方時で組む（どのタイムゾーンで走らせても、言い方のテストが同じ日付を見る） */
const T0 = new Date(2026, 11, 17, 9, 0).getTime();

const row = (id, state, over = {}) => ({ sessionId: id, state, ...over });

/**
 * 点の判断に関係しない行（動いている）。「行が1本も無い」は away.js が「分からない」として扱うので、
 * 比べる相手の無い始まりを作るときはこれを1本置く
 */
const BASE = [row('base', 'running')];

/**
 * 承認待ちを「止まっている」と言える行の印。登録簿（または画面から起こした実行の台帳）が待ちと証言している
 * （`byStatus: true`）。承認待ちはこれが無いと「あなたの番」に数えない（下の byStatus のテスト）
 */
const SURE = { byStatus: true };

/** 初めて開いて、行が届いて見ている形 */
function seeing(rows, at = T0) {
  return observe(arrive(emptyAwayState(), at), rows, at);
}

/** 離れて、戻って、行が届くまで */
function awayAndBack(state, leftAt, backAt, rows) {
  return observe(arrive(leave(state, leftAt), backAt), rows, backAt);
}

/** 行ごとの点の種類（無ければ null）。並びは行のまま */
const dots = (state, rows) => rows.map((r) => dotOf(state, r)?.kind ?? null);

/** コメント（行頭の `//` と `*`、行末の `//`）を落とした本文 */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => (/^\s*(\/\/|\/?\*)/.test(line) ? '' : line.replace(/\s\/\/.*$/, '')))
    .join('\n');
}

/** 関数の本体（`function name(` から、括弧の数が釣り合うところまで） */
function body(src, name) {
  const at = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(at >= 0, `${name} が見つからない`);
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error(`${name} の終わりが見つからない`);
}

const BEFORE = [
  row('run', 'running'),
  row('run2', 'running'),
  row('reply', 'awaiting-reply'),
  row('old', 'ended'),
];

/* ── 点が付くか ─────────────────────────────────────────── */

test('AWAY_MS は 5 分', () => {
  assert.equal(AWAY_MS, 5 * MIN);
});

test('5分以上離れて戻ると、離れてる間に止まった行・終わった行に点が付く', () => {
  const after = [
    row('run', 'needs-approval', SURE),
    row('run2', 'ended'),
    row('reply', 'awaiting-reply'),
    row('old', 'ended'),
  ];
  const s = awayAndBack(seeing(BEFORE), T0 + MIN, T0 + 31 * MIN, after);
  assert.deepEqual(dots(s, after), ['stop', 'end', null, null]);
  assert.deepEqual(dotOf(s, after[0]), { kind: 'stop', text: '離れてる間に止まった' });
  assert.deepEqual(dotOf(s, after[1]), { kind: 'end', text: '離れてる間に終わった' });
  assert.deepEqual(DOT_TEXT, { stop: '離れてる間に止まった', end: '離れてる間に終わった' });
});

test('5分未満で戻ったときは点を付けない（見ていた扱い）。ちょうど5分なら付ける', () => {
  const after = [row('run', 'needs-approval', SURE), row('run2', 'ended'), row('reply', 'awaiting-reply'), row('old', 'ended')];
  const short = awayAndBack(seeing(BEFORE), T0 + MIN, T0 + MIN + AWAY_MS - 1, after);
  assert.deepEqual(dots(short, after), [null, null, null, null]);
  assert.equal(bannerOf(short, after), null, '5分未満は1行も出さない');
  // 見ていた扱いなので「前に見た形」も上書きされる。次に長く離れても、この変化には点が付かない
  const later = awayAndBack(short, T0 + 10 * MIN, T0 + 60 * MIN, after);
  assert.deepEqual(dots(later, after), [null, null, null, null]);

  const exact = awayAndBack(seeing(BEFORE), T0 + MIN, T0 + MIN + AWAY_MS, after);
  assert.deepEqual(dots(exact, after), ['stop', 'end', null, null]);
});

test('離れる前から「あなたの番」だった行・終わっていた行には付かない（「あなたの番」の中で状態が替わっても）', () => {
  const before = [row('a', 'needs-approval', SURE), row('b', 'awaiting-reply'), row('e', 'ended')];
  const after = [row('a', 'needs-approval', SURE), row('b', 'needs-answer'), row('e', 'ended')];
  const s = awayAndBack(seeing(before), T0 + MIN, T0 + 40 * MIN, after);
  assert.deepEqual(dots(s, after), [null, null, null]);
});

test('離れてる間に新しく現れた行は、いま「あなたの番」なら止まった、終わっていれば終わった', () => {
  const after = [
    ...BEFORE,
    row('newAsk', 'needs-answer'),
    row('newReply', 'awaiting-reply', { question: 'どちらにしますか？' }),
    row('newEnd', 'ended'),
    row('newRun', 'running'),
    row('newUnknown', 'unknown'),
  ];
  const s = awayAndBack(seeing(BEFORE), T0 + MIN, T0 + 20 * MIN, after);
  assert.deepEqual(dots(s, after.slice(4)), ['stop', 'stop', 'end', null, null]);
});

test('見ているあいだに変わった行には付かない', () => {
  let s = seeing(BEFORE);
  const changed = [row('run', 'needs-approval', SURE), row('run2', 'ended'), row('reply', 'running'), row('old', 'ended')];
  s = observe(s, changed, T0 + 2 * MIN);
  s = awayAndBack(s, T0 + 3 * MIN, T0 + 50 * MIN, changed);
  assert.deepEqual(dots(s, changed), [null, null, null, null]);
  assert.equal(bannerOf(s, changed).text, '離れてる間（47分）に変わったものはありません');
});

test('離れているあいだに届いた行は「前に見た形」を上書きしない', () => {
  let s = leave(seeing(BEFORE), T0 + MIN);
  const mid = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  s = observe(s, mid, T0 + 10 * MIN);
  s = observe(s, mid, T0 + 20 * MIN);
  s = observe(arrive(s, T0 + 30 * MIN), mid, T0 + 30 * MIN);
  assert.equal(dotOf(s, mid[0])?.kind, 'stop');
});

test('戻ってから行が届くまでは比べない。行が届く前にまた離れたら、前に離れた時刻のまま', () => {
  const after = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  let s = leave(seeing(BEFORE), T0 + MIN);
  s = arrive(s, T0 + 30 * MIN);
  // 戻っただけ（行がまだ届いていない）。点も1行もまだ無い
  assert.equal(dotOf(s, after[0]), null);
  assert.equal(bannerOf(s, after), null);
  // 行が届く前にまた離れた。見ていないので「前に見た」は 9:01 のまま
  s = leave(s, T0 + 31 * MIN);
  s = observe(arrive(s, T0 + 90 * MIN), after, T0 + 90 * MIN);
  assert.equal(dotOf(s, after[0])?.kind, 'stop');
  assert.equal(bannerOf(s, after).text, '離れてる間（1時間29分）に：止まった 1・終わった 0');
});

test('見ているはずの時刻が5分以上空いたら（眠っていた）、離れていた扱いにする', () => {
  const after = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  // 窓は出たまま・触ったままでも、20分ぶん行も時計も届かなかった
  const s = observe(seeing(BEFORE), after, T0 + 20 * MIN);
  assert.equal(dotOf(s, after[0])?.kind, 'stop');
  assert.equal(bannerOf(s, after).text, '離れてる間（20分）に：止まった 1・終わった 0');

  // 時計（touch）が空きを見つけたときは、戻った扱いにして次の行を待つ
  const gap = touch(seeing(BEFORE), T0 + 20 * MIN);
  assert.equal(gap.present, false);
  assert.equal(gap.returning, T0 + 20 * MIN);
  const back = observe(gap, after, T0 + 20 * MIN + 500);
  assert.equal(dotOf(back, after[0])?.kind, 'stop');
  // 空いていなければ「見ていた時刻」を進めるだけ
  const near = touch(seeing(BEFORE), T0 + 4 * MIN);
  assert.equal(near.present, true);
  assert.equal(near.seenAt, T0 + 4 * MIN);
  // 見ていないときの時計は何もしない
  const absent = leave(seeing(BEFORE), T0 + MIN);
  assert.equal(touch(absent, T0 + 60 * MIN), absent);
  // 眠りから覚めてすぐ（時計も行も届く前に）ほかの窓へ移ったときも、最後に見ていた時刻から比べる
  const slept = leave(seeing(BEFORE), T0 + 20 * MIN);
  assert.equal(slept.seenAt, T0);
  const woke = observe(arrive(slept, T0 + 21 * MIN), after, T0 + 21 * MIN);
  assert.equal(bannerOf(woke, after).text, '離れてる間（21分）に：止まった 1・終わった 0');
});

/* ── 点が消える ─────────────────────────────────────────── */

const AFTER = [
  row('run', 'needs-approval', SURE),
  row('run2', 'ended'),
  row('reply', 'awaiting-reply'),
  row('old', 'ended'),
  row('new', 'needs-answer'),
];

/** 点が3つ（run・run2・new）付いた形 */
const withDots = () => awayAndBack(seeing(BEFORE), T0 + MIN, T0 + 31 * MIN, AFTER);

test('点は、その行を開くと消える（ほかの点は残る）', () => {
  const s = openRow(withDots(), 'run');
  assert.deepEqual(dots(s, AFTER), [null, 'end', null, null, 'stop']);
  // 点の無い行を開いても状態は変わらない（同じものを返す）
  const t = withDots();
  assert.equal(openRow(t, 'reply'), t);
  assert.equal(openRow(t, 'nope'), t);
});

test('「確認した」は全部の点と1行を消す', () => {
  const s = acknowledge(withDots());
  assert.deepEqual(dots(s, AFTER), [null, null, null, null, null]);
  assert.equal(bannerOf(s, AFTER), null);
  // 何も無いときは同じものを返す
  assert.equal(acknowledge(s), s);
});

test('点は、その行がその状態から動いたら消え、同じ状態に戻っても復活しない', () => {
  let s = withDots();
  // 止まった行が動き出した（ターミナルで答えた）
  const moved = AFTER.map((r) => (r.sessionId === 'run' ? row('run', 'running') : r));
  s = observe(s, moved, T0 + 32 * MIN);
  assert.equal(dotOf(s, moved[0]), null);
  // また止まっても、見ているあいだのことなので点は戻らない
  s = observe(s, AFTER, T0 + 33 * MIN);
  assert.equal(dotOf(s, AFTER[0]), null);

  // 「あなたの番」の中で別の状態へ移った（許可に答えて、返信待ちになった）も動いた扱い
  let t = withDots();
  const answered = AFTER.map((r) => (r.sessionId === 'new' ? row('new', 'awaiting-reply') : r));
  t = observe(t, answered, T0 + 32 * MIN);
  assert.equal(dotOf(t, answered[4]), null);

  // 終わった行が続きを起こされた
  let u = withDots();
  const resumed = AFTER.map((r) => (r.sessionId === 'run2' ? row('run2', 'running') : r));
  u = observe(u, resumed, T0 + 32 * MIN);
  assert.equal(dotOf(u, resumed[1]), null);
});

test('点は、離れているあいだでも動いたら消える（見ていないことは「動いた」を止めない）', () => {
  let s = leave(withDots(), T0 + 32 * MIN);
  const moved = AFTER.map((r) => (r.sessionId === 'run' ? row('run', 'running') : r));
  s = observe(s, moved, T0 + 33 * MIN);
  assert.equal(dotOf(s, moved[0]), null);
});

test('点は、一覧からその行が消えたら消え、戻ってきても復活しない', () => {
  let s = withDots();
  const gone = AFTER.filter((r) => r.sessionId !== 'new');
  s = observe(s, gone, T0 + 32 * MIN);
  s = observe(s, AFTER, T0 + 33 * MIN);
  assert.equal(dotOf(s, AFTER[4]), null);
});

test('次にまた5分以上離れて戻っても、前の点は開くか確認するまで残る', () => {
  let s = withDots();
  s = awayAndBack(s, T0 + 34 * MIN, T0 + 80 * MIN, AFTER);
  assert.deepEqual(dots(s, AFTER), ['stop', 'end', null, null, 'stop']);
  // 1行は新しい離れていた区間を言い、数は残っている点から数える
  assert.equal(bannerOf(s, AFTER).text, '離れてる間（46分）に：止まった 2・終わった 1');
});

test('dotOf は行の今の状態と付いたときの状態が違えば出さない（一覧が先に描かれても古い点を出さない）', () => {
  const s = withDots();
  assert.equal(dotOf(s, row('run', 'running')), null);
  assert.equal(dotOf(s, null), null);
  assert.equal(dotOf(s, {}), null);
});

/* ── 一覧の上の1行 ──────────────────────────────────────── */

test('1行は残っている点から数え、開いて減れば数も減り、0 になれば消える', () => {
  let s = withDots();
  assert.deepEqual(bannerOf(s, AFTER), {
    text: '離れてる間（30分）に：止まった 2・終わった 1',
    stop: 2,
    end: 1,
    hidden: 0,
    note: null,
    tip: '12/17（木）09:01 から 09:31 まで離れていました',
  });
  s = openRow(s, 'run');
  assert.equal(bannerOf(s, AFTER).text, '離れてる間（30分）に：止まった 1・終わった 1');
  s = openRow(s, 'run2');
  assert.equal(bannerOf(s, AFTER).text, '離れてる間（30分）に：止まった 1・終わった 0', '0 も本当の 0 なので出す');
  s = openRow(s, 'new');
  assert.equal(bannerOf(s, AFTER), null, '点が無くなったら1行ごと消える');
  // 消えた1行は、見ているあいだに行が届いても戻らない
  s = observe(s, AFTER, T0 + 35 * MIN);
  assert.equal(bannerOf(s, AFTER), null);
});

test('変化が無ければ「変わったものはありません」。次に離れて戻るまで、または確認するまで出しておく', () => {
  let s = awayAndBack(seeing(BEFORE), T0 + MIN, T0 + 36 * MIN, BEFORE);
  const quiet = bannerOf(s, BEFORE);
  assert.equal(quiet.text, '離れてる間（35分）に変わったものはありません');
  assert.equal(quiet.stop + quiet.end, 0, '点の見本を付けない（数が 0・0）');
  assert.equal(quiet.note, null);
  // 見ているあいだは出したまま
  s = observe(s, BEFORE, T0 + 39 * MIN);
  s = touch(s, T0 + 42 * MIN);
  assert.equal(bannerOf(s, BEFORE).text, '離れてる間（35分）に変わったものはありません');
  // 5分未満で戻っても替えない
  s = awayAndBack(s, T0 + 43 * MIN, T0 + 45 * MIN, BEFORE);
  assert.equal(bannerOf(s, BEFORE).text, '離れてる間（35分）に変わったものはありません');
  // 次に5分以上離れて戻ったら、その区間の1行に替わる
  s = awayAndBack(s, T0 + 48 * MIN, T0 + 58 * MIN, BEFORE);
  assert.equal(bannerOf(s, BEFORE).text, '離れてる間（10分）に変わったものはありません');
  // 確認したら消える
  assert.equal(bannerOf(acknowledge(s), BEFORE), null);
});

test('離れた記録が1度も無いとき（初めて開いた・記録が壊れていた）は何も出さない', () => {
  const after = [row('ask', 'needs-answer'), row('e', 'ended')];
  // 初めて開いた。「あなたの番」の行があっても、比べる相手が無いので点を付けない
  const first = seeing(after);
  assert.deepEqual(dots(first, after), [null, null]);
  assert.equal(bannerOf(first, after), null, '「変化なし」とも言わない（0 と不明を分ける）');
  // 記録が壊れていた
  const broken = observe(arrive(parseAwayState('{oops', T0), T0), after, T0);
  assert.equal(bannerOf(broken, after), null);
  assert.deepEqual(dots(broken, after), [null, null]);
});

test('「稼働中」だけの表示で一覧に出ていない行も、1行の数には入れる（出ていない件数を添える）', () => {
  const s = withDots();
  const shown = AFTER.filter((r) => r.state !== 'ended');
  const b = bannerOf(s, AFTER, shown);
  assert.equal(b.text, '離れてる間（30分）に：止まった 2・終わった 1');
  assert.equal(b.hidden, 1);
  assert.equal(b.note, 'うち 1 件は「すべて」で見えます');
});

/* ── 長さの言い方 ───────────────────────────────────────── */

test('長さは 1日未満なら「35分」「2時間10分」、ちょうどの時間は「2時間」', () => {
  assert.equal(awaySpanText(T0, T0 + 5 * MIN), '5分');
  assert.equal(awaySpanText(T0, T0 + 35 * MIN), '35分');
  assert.equal(awaySpanText(T0, T0 + 59 * MIN + 59 * 1000), '59分');
  assert.equal(awaySpanText(T0, T0 + 60 * MIN), '1時間');
  assert.equal(awaySpanText(T0, T0 + 130 * MIN), '2時間10分');
  assert.equal(awaySpanText(T0, T0 + 120 * MIN), '2時間');
});

test('日をまたいだら・1日以上なら「M/D（曜）HH:MM から」（日付の言い方は day-text.js の dayText）', () => {
  const late = new Date(2026, 11, 17, 23, 50).getTime();
  assert.equal(awaySpanText(late, late + 30 * MIN), '12/17（木）23:50 から');
  const evening = new Date(2026, 11, 17, 18, 30).getTime();
  assert.equal(awaySpanText(evening, evening + 25 * 60 * MIN), '12/17（木）18:30 から');
  assert.equal(awaySpanText(evening, evening + 25 * 60 * MIN), `${dayText(new Date(evening))}18:30 から`);
  const morning = new Date(2026, 11, 17, 9, 5).getTime();
  assert.equal(awaySpanText(morning, morning + 26 * 60 * MIN), '12/17（木）09:05 から', '時は2桁にそろえる');

  // 1行もこの言い方を挟む
  const before = [row('a', 'running')];
  const after = [row('a', 'needs-approval', SURE)];
  const s = awayAndBack(seeing(before, evening), evening, evening + 15 * 60 * MIN, after);
  assert.equal(bannerOf(s, after).text, '離れてる間（12/17（木）18:30 から）に：止まった 1・終わった 0');
  const q = awayAndBack(seeing(before, evening), evening, evening + 15 * 60 * MIN, before);
  assert.equal(bannerOf(q, before).text, '離れてる間（12/17（木）18:30 から）に変わったものはありません');
  assert.equal(bannerOf(q, before).tip, '12/17（木）18:30 から 12/18（金）09:30 まで離れていました');
});

/* ── 保存 ─────────────────────────────────────────────── */

test('保存して読み直すと同じ状態に戻る（見ているかどうかは持ち越さない）', () => {
  const s = withDots();
  const back = parseAwayState(serializeAwayState(s), T0 + 40 * MIN);
  assert.deepEqual(back, { ...s, present: false, returning: null });
  assert.equal(JSON.parse(serializeAwayState(s)).v, AWAY_VERSION);
});

test('窓を閉じたまま翌日に開いても、最後に見ていた時刻から比べる', () => {
  // 見ているあいだに保存したもの（窓が閉じる合図を取りこぼしても、最後に書いた時点から比べられる）
  const s = observe(seeing(BEFORE), BEFORE, T0 + 4 * MIN);
  const saved = serializeAwayState(s);
  const nextDay = T0 + 24 * 60 * MIN;
  const after = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  const opened = observe(arrive(parseAwayState(saved, nextDay), nextDay), after, nextDay);
  assert.equal(dotOf(opened, after[0])?.kind, 'stop');
  assert.equal(bannerOf(opened, after).text, '離れてる間（12/17（木）09:04 から）に：止まった 1・終わった 0');
});

test('壊れた保存・形の違う保存・未知の版は捨てて初めからにする（落ちない）', () => {
  const fresh = emptyAwayState();
  const good = JSON.parse(serializeAwayState(withDots()));
  const BAD = [
    undefined, null, 3, '', '{oops', 'null', '[]', '"x"', '{}',
    JSON.stringify({ ...good, v: 2 }),
    JSON.stringify({ ...good, v: '1' }),
    JSON.stringify({ ...good, seenAt: 'yesterday' }),
    JSON.stringify({ ...good, seenAt: -1 }),
    JSON.stringify({ ...good, yours: 'a' }),
    JSON.stringify({ ...good, ended: [1, 2] }),
    JSON.stringify({ ...good, yours: [''] }),
    JSON.stringify({ ...good, dots: { a: 'needs-approval' } }),
    JSON.stringify({ ...good, dots: [['a']] }),
    JSON.stringify({ ...good, dots: [[3, 'ended']] }),
    JSON.stringify({ ...good, banner: { from: 10, to: 5, changed: true } }),
    JSON.stringify({ ...good, banner: { from: 'a', to: 5, changed: true } }),
    JSON.stringify({ ...good, banner: { from: 1, to: 5, changed: 'yes' } }),
    JSON.stringify({ ...good, banner: [] }),
  ];
  for (const raw of BAD) {
    assert.deepEqual(parseAwayState(raw, T0), fresh, `初めからにならない: ${String(raw).slice(0, 80)}`);
  }
});

test('知らない状態の点は捨てる（ほかは読む）。知らないキーは無視する', () => {
  const good = JSON.parse(serializeAwayState(withDots()));
  const raw = JSON.stringify({ ...good, dots: [...good.dots, ['zzz', 'flying']], extra: { a: 1 } });
  const s = parseAwayState(raw, T0 + 40 * MIN);
  assert.equal(s.dots.has('zzz'), false);
  assert.equal(s.dots.size, good.dots.length);
  assert.equal(s.seenAt, good.seenAt);
});

test('大きすぎる保存は捨てて初めからにする。書くときも上限を超えない', () => {
  const fresh = emptyAwayState();
  // 字数の上限を超える
  assert.deepEqual(parseAwayState(`{"v":1,"pad":"${'x'.repeat(AWAY_MAX_CHARS)}"}`, T0), fresh);
  // 数の上限を超える
  const many = Array.from({ length: AWAY_MAX_IDS + 1 }, (_, i) => `s${i}`);
  assert.deepEqual(parseAwayState(JSON.stringify({ v: 1, seenAt: T0, yours: many, ended: [], dots: [], banner: null }), T0), fresh);

  // 行が何百あっても膨らみ続けない。いちばん長い id（AWAY_ID_MAX 字）でも字数の上限に収まり、読み直せる
  const id = (i) => `${'x'.repeat(AWAY_ID_MAX - 8)}${String(i).padStart(8, '0')}`;
  const huge = [
    ...Array.from({ length: 800 }, (_, i) => row(id(i), 'needs-plan-approval')),
    ...Array.from({ length: 800 }, (_, i) => row(id(1000 + i), 'ended')),
  ];
  const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, huge);
  const text = serializeAwayState(s);
  assert.ok(text.length <= AWAY_MAX_CHARS, `書いた大きさが上限を超えた: ${text.length}`);
  const back = parseAwayState(text, T0 + 30 * MIN);
  assert.ok(back.yours.size <= AWAY_MAX_IDS && back.ended.size <= AWAY_MAX_IDS && back.dots.size <= AWAY_MAX_IDS);
  assert.notDeepEqual(back, fresh, '上限で切ったものは読み直せる');
  // 上限より長い id の行は覚えない（点も付けない）。セッションの id は 36 字
  const long = [row('y'.repeat(AWAY_ID_MAX + 1), 'needs-answer')];
  const t = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, long);
  assert.equal(dotOf(t, long[0]), null);
});

test('一覧に無い行のぶんは「前に見た形」に残さない', () => {
  let s = seeing([...BEFORE, row('gone', 'ended'), row('gone2', 'awaiting-reply')]);
  s = observe(s, BEFORE, T0 + MIN);
  const saved = JSON.parse(serializeAwayState(s));
  assert.ok(!saved.ended.includes('gone'));
  assert.ok(!saved.yours.includes('gone2'));
});

test('ほかの窓がもっと新しく書いた記録を、古い記録で上書きしない（shouldWrite）', () => {
  const mine = leave(seeing(BEFORE), T0 + MIN);
  const newer = { ...emptyAwayState(), seenAt: T0 + 10 * MIN };
  const older = { ...emptyAwayState(), seenAt: T0 };
  assert.equal(shouldWrite(mine, newer), false);
  assert.equal(shouldWrite(mine, older), true);
  assert.equal(shouldWrite(mine, emptyAwayState()), true, '記録が無ければ書く');
  assert.equal(shouldWrite(emptyAwayState(), newer), false, 'こちらが何も知らなければ書かない');
});

/* ── 形のきまり ─────────────────────────────────────────── */

test('出来事は入ってきた状態と行を書き換えない', () => {
  const s = withDots();
  const snapshot = structuredClone(s);
  const rows = structuredClone(AFTER);
  observe(s, rows, T0 + 40 * MIN);
  leave(s, T0 + 40 * MIN);
  arrive(leave(s, T0 + 40 * MIN), T0 + 50 * MIN);
  touch(s, T0 + 40 * MIN);
  openRow(s, 'run');
  acknowledge(s);
  bannerOf(s, rows);
  serializeAwayState(s);
  assert.deepEqual(s, snapshot);
  assert.deepEqual(rows, AFTER);
});

test('何も変わらない出来事は同じ状態を返す（書き込みを間引く手がかり）', () => {
  const absent = leave(seeing(BEFORE), T0 + MIN);
  assert.equal(leave(absent, T0 + 2 * MIN), absent, '離れているのにまた離れた');
  const present = seeing(BEFORE);
  assert.equal(arrive(present, T0 + MIN), present, '見ているのにまた戻った');
  const returning = arrive(absent, T0 + 30 * MIN);
  assert.equal(arrive(returning, T0 + 31 * MIN), returning, '戻りかけでまた戻った（戻った時刻を動かさない）');
});

test('壊れた行（sessionId が無い・文字でない）は飛ばす', () => {
  const rows = [null, {}, { sessionId: 3, state: 'ended' }, row('ok', 'needs-approval', SURE)];
  const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, rows);
  assert.equal(dotOf(s, rows[3])?.kind, 'stop');
  assert.equal(bannerOf(s, rows).text, '離れてる間（29分）に：止まった 1・終わった 0');
});

/* ── 空の一覧は「分からない」 ─────────────────────────────── */

test('戻りかけに空の一覧が届いても比べない（サーバーの起動直後など）。次に届いた行で比べる', () => {
  const after = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  let s = arrive(leave(seeing(BEFORE), T0 + MIN), T0 + 30 * MIN);
  for (const empty of [[], undefined, null, [null, {}]]) {
    const t = observe(s, empty, T0 + 30 * MIN);
    assert.equal(t, s, `空の一覧（${JSON.stringify(empty)}）で状態が動いた`);
  }
  s = observe(s, after, T0 + 31 * MIN);
  assert.equal(dotOf(s, after[0])?.kind, 'stop');
  assert.equal(bannerOf(s, after).text, '離れてる間（29分）に：止まった 1・終わった 0');
});

test('見ているあいだに空の一覧が届いても「前に見た形」を空で上書きしない（偽の点を作らない）', () => {
  let s = seeing(BEFORE);
  s = observe(s, [], T0 + MIN);
  assert.equal(s.present, true);
  assert.equal(s.seenAt, T0 + MIN, '見ていた時刻は進める');
  // 前に見た形が残っているので、戻っても前から「あなたの番」・終わっていた行には付かない
  s = awayAndBack(s, T0 + 2 * MIN, T0 + 40 * MIN, BEFORE);
  assert.deepEqual(dots(s, BEFORE), [null, null, null, null]);
  assert.equal(bannerOf(s, BEFORE).text, '離れてる間（38分）に変わったものはありません');
});

test('空の一覧では点を消さない（一覧から消えたとは言えない）', () => {
  let s = withDots();
  s = observe(s, [], T0 + 32 * MIN);
  assert.deepEqual(dots(s, AFTER), ['stop', 'end', null, null, 'stop']);
});

test('眠っていたあとに空の一覧が届いたら、戻りかけにして次の行を待つ', () => {
  const after = [row('run', 'needs-approval', SURE), ...BEFORE.slice(1)];
  let s = observe(seeing(BEFORE), [], T0 + 20 * MIN);
  assert.equal(s.present, false);
  assert.equal(s.returning, T0 + 20 * MIN);
  s = observe(s, after, T0 + 20 * MIN + 500);
  assert.equal(bannerOf(s, after).text, '離れてる間（20分）に：止まった 1・終わった 0');
});

/* ── 承認待ちは通知と同じく、登録簿の証言があるものだけ ────────── */

test('承認待ちのうち、無音のしきい値だけが根拠の行（byStatus が立っていない）は止まったと数えない', () => {
  // 長く走る Bash を 60 秒の無音で仮に承認待ちと見た行。戻ったときに長いビルドの最中だと偽の点になる
  for (const guess of [{}, { byStatus: false }, { byStatus: 'true' }]) {
    const after = [row('build', 'needs-approval', guess)];
    const s = awayAndBack(seeing([row('build', 'running')]), T0 + MIN, T0 + 30 * MIN, after);
    assert.equal(dotOf(s, after[0]), null, JSON.stringify(guess));
    assert.equal(bannerOf(s, after).text, '離れてる間（29分）に変わったものはありません');
  }
  // 登録簿が待ちと言っていれば止まった
  const sure = [row('build', 'needs-approval', SURE)];
  const s = awayAndBack(seeing([row('build', 'running')]), T0 + MIN, T0 + 30 * MIN, sure);
  assert.equal(dotOf(s, sure[0])?.kind, 'stop');
});

test('仮の承認待ちは「前に見た形」でも「あなたの番」に数えない（そのあと本当に止まったら点が付く）', () => {
  const before = [row('build', 'needs-approval')];
  const after = [row('build', 'awaiting-reply')];
  const s = awayAndBack(seeing(before), T0 + MIN, T0 + 30 * MIN, after);
  assert.equal(dotOf(s, after[0])?.kind, 'stop');
});

test('承認待ちの点は、登録簿の証言が消えたら（仮の判定に落ちたら）消える', () => {
  let s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, [row('a', 'needs-approval', SURE)]);
  s = observe(s, [row('a', 'needs-approval')], T0 + 31 * MIN);
  assert.equal(dotOf(s, row('a', 'needs-approval', SURE)), null);
});

test('ほかの状態には広げない：質問のダイアログ（確信なし・登録簿の証言あり）と確信の無い返信待ちは今までどおり数える', () => {
  const after = [
    // 段1 の「質問のダイアログを開いている」。登録簿が waiting で、待っている操作がまだログに無い
    row('dialog', 'needs-answer', { stateConfident: false, byStatus: true }),
    // 確信の無い返信待ち（追記が止まっているだけが根拠）も「あなたの番」
    row('reply', 'awaiting-reply', { stateConfident: false }),
    // 証言の無い質問待ち・プラン承認待ちも、承認待ちのように落とさない
    row('ask', 'needs-answer'),
    row('plan', 'needs-plan-approval'),
  ];
  const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, after);
  assert.deepEqual(dots(s, after), ['stop', 'stop', 'stop', 'stop']);
});

test('画面から起こした実行の許可待ちは台帳が証言する（byStatus が立つ）ので止まったと数える', () => {
  // src/run/merge.mjs の overlay / synthRow が、台帳の needs-permission で byStatus を立てる形
  const after = [row('deck', 'needs-approval', { origin: 'deck', byStatus: true, run: { state: 'needs-permission' } })];
  const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, after);
  assert.equal(dotOf(s, after[0])?.kind, 'stop');
});

/* ── 時計を戻したとき ─────────────────────────────────────── */

test('保存の時刻が未来（時計を戻した）なら、読むときに今へ丸める（点も1行も止まらない）', () => {
  const future = T0 + 60 * MIN;
  const raw = JSON.stringify({ v: 1, seenAt: future, yours: [], ended: [], dots: [], banner: { from: future - MIN, to: future, changed: false } });
  const s = parseAwayState(raw, T0);
  assert.equal(s.seenAt, T0);
  assert.deepEqual(s.banner, { from: T0, to: T0, changed: false });
  // 丸めたので、この窓の記録で上書きできる（未来の記録に弾かれ続けない）
  assert.equal(shouldWrite(observe(arrive(s, T0 + MIN), BEFORE, T0 + MIN), s), true);
  // 過去の時刻はそのまま
  const past = parseAwayState(JSON.stringify({ v: 1, seenAt: T0 - MIN, yours: [], ended: [], dots: [], banner: null }), T0);
  assert.equal(past.seenAt, T0 - MIN);
  // 丸めたあとも、5分以上離れて戻れば比べられる
  const back = observe(arrive(s, T0 + 30 * MIN), [row('x', 'needs-answer')], T0 + 30 * MIN);
  assert.equal(dotOf(back, row('x', 'needs-answer'))?.kind, 'stop');
});

/* ── 言い回し ────────────────────────────────────────────── */

test('たたんだ見出しの点と「確認した」の言い回しは away.js が持つ', () => {
  assert.equal(foldDotText(3), 'たたんだ中に、離れてる間に変わった行が 3 件あります');
  assert.equal(foldDotText(0), null, '0 件なら点を出さない');
  assert.deepEqual(AWAY_ACK, { label: '確認した', tip: '点と、この1行を消します' });
  // 描く側は文面を書かない（呼ぶだけ）
  const list = code(path.join(JS_DIR, 'list.js'));
  for (const w of ['たたんだ中に', '点と、この1行を消します', "'確認した'"]) {
    assert.ok(!list.includes(w), `list.js に文面「${w}」が直書きされている`);
  }
});

/* ── 状態の集合は groups.js から ───────────────────────────── */

test('「あなたの番」の状態は YOURS_GROUPS の和集合で、どれに入っても止まったと数える', () => {
  assert.deepEqual([...YOURS_STATES].sort(), [...new Set(YOURS_GROUPS.flatMap((g) => g.states))].sort());
  for (const state of YOURS_STATES) {
    // 登録簿の証言（byStatus）が要る状態にも付けて、集合の全部で数えることを見る
    const after = [row('x', state, SURE)];
    const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, after);
    assert.equal(dotOf(s, after[0])?.kind, 'stop', state);
  }
});

test('終わった状態は STATE_GROUPS の done の states で、どれに入っても終わったと数える', () => {
  assert.deepEqual([...DONE_STATES].sort(), [...STATE_GROUPS.find((g) => g.id === 'done').states].sort());
  for (const state of DONE_STATES) {
    const after = [row('x', state)];
    const s = awayAndBack(seeing(BASE), T0 + MIN, T0 + 30 * MIN, after);
    assert.equal(dotOf(s, after[0])?.kind, 'end', state);
  }
});

test('away.js は状態の名前を書き写さず、集合を groups.js から import する（例外は REQUIRE_BY_STATUS の1行だけ）', () => {
  const src = code(path.join(JS_DIR, 'away.js'));
  assert.match(src, /import\s*\{[^}]*\bYOURS_STATES\b[^}]*\}\s*from\s*'\.\/groups\.js'/, 'YOURS_STATES を groups.js から借りていない');
  assert.match(src, /import\s*\{[^}]*\bDONE_STATES\b[^}]*\}\s*from\s*'\.\/groups\.js'/, 'DONE_STATES を groups.js から借りていない');
  // 登録簿の証言が要る状態の表は、通知（src/notify/watch.mjs）の写し。画面は src/ を import できないので、
  // その1行だけは名前を持つ（下のテストが NOTIFY_RULES と突き合わせる）。ほかに名前を書いていないこと
  const rest = src.split('\n').filter((l) => !/export const REQUIRE_BY_STATUS\b/.test(l)).join('\n');
  assert.doesNotMatch(rest, /'(needs-[a-z-]+|awaiting-reply|ended|running|unknown)'/, '状態の名前を書き写している');
});

test('REQUIRE_BY_STATUS は通知の NOTIFY_RULES の requireByStatus と同じ顔ぶれ（見分け方を通知と揃える）', () => {
  const notify = Object.entries(NOTIFY_RULES).filter(([, r]) => r.requireByStatus).map(([k]) => k).sort();
  assert.deepEqual([...REQUIRE_BY_STATUS].sort(), notify);
  for (const s of REQUIRE_BY_STATUS) assert.ok(YOURS_STATES.has(s), `${s} は「あなたの番」の状態ではない`);
});

test('away.js は DOM・localStorage・Date.now() に触らない（時刻は引数の now）', () => {
  const src = code(path.join(JS_DIR, 'away.js'));
  for (const [re, label] of [
    [/\bdocument\b/, 'document'],
    [/\bwindow\b/, 'window'],
    [/\blocalStorage\b/, 'localStorage'],
    [/Date\.now\(/, 'Date.now()'],
    [/new Date\(\s*\)/, '引数なしの new Date()'],
  ]) {
    assert.doesNotMatch(src, re, `away.js が ${label} に触っている`);
  }
  // import してよいのは層0 の3枚だけ
  const from = [...src.matchAll(/from\s*'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(from, ['./day-text.js', './groups.js', './today-md.js']);
});

test('away.js は時刻の HH:MM を自前で組まず、today-md.js の hm を借りる（2桁そろえの部品を増やさない）', () => {
  const src = code(path.join(JS_DIR, 'away.js'));
  assert.match(src, /import\s*\{[^}]*\bhm\b[^}]*\}\s*from\s*'\.\/today-md\.js'/, 'hm を today-md.js から借りていない');
  assert.doesNotMatch(src, /\bpad2\b|padStart\(2|getHours\(\)/, '時刻の組み方を書き写している');
  // 名前を today-md.js の spanText（その日の始まりと終わり）とぶつけない
  assert.doesNotMatch(src, /export function spanText\b/);
});

/* ── 配線の字面 ─────────────────────────────────────────── */

test('away-watch.js が窓の4つの合図で離れた／戻ったを決め、鍵は store.js の LS から引く', () => {
  const src = code(path.join(JS_DIR, 'away-watch.js'));
  for (const ev of ['visibilitychange', 'focus', 'blur', 'pagehide']) {
    assert.match(src, new RegExp(`addEventListener\\('${ev}'`), `${ev} を見ていない`);
  }
  assert.match(src, /visibilityState\s*===\s*'visible'/, '窓が隠れているかを見ていない');
  assert.match(src, /hasFocus\(\)/, 'ほかの窓を触っているかを見ていない');
  assert.match(src, /LS\.away\b/, '鍵を LS から引いていない');
  assert.doesNotMatch(src, /'claude-deck\.away'/, '鍵を直書きしている（LS に置く）');
  const store = fs.readFileSync(path.join(JS_DIR, 'store.js'), 'utf8');
  assert.match(store, /away:\s*'claude-deck\.away'/, 'store.js の LS に away の鍵が無い');
});

test('away-watch.js は pagehide と離れたときにすぐ書き、見ているあいだは間引いて書く', () => {
  const src = code(path.join(JS_DIR, 'away-watch.js'));
  const hide = src.slice(src.indexOf("addEventListener('pagehide'"));
  assert.match(hide.slice(0, 200), /save\(\)/, 'pagehide ですぐ書いていない');
  assert.match(src, /setTimeout\(save,\s*SAVE_EVERY_MS\)/, '見ているあいだの書き込みを間引いていない');
});

test('行を開く口（session.js の select）が、早い return より前に点を消す', () => {
  const src = code(path.join(JS_DIR, 'session.js'));
  const fn = body(src, 'select');
  const at = fn.indexOf('openAway(');
  assert.ok(at >= 0, 'select が点を消していない');
  assert.ok(at < fn.indexOf('if (store.selected === sessionId)'), '選んでいる行を押し直したときに点が消えない');
});

test('行が届く口（stream.js の apply）が、作業台でないときの早い return より前に行を渡す', () => {
  const src = code(path.join(JS_DIR, 'stream.js'));
  const fn = body(src, 'apply');
  const at = fn.indexOf('noteRows(');
  assert.ok(at >= 0, 'apply が行を渡していない');
  assert.ok(at < fn.indexOf("store.mode !== 'work'"), '書庫・数値のあいだに届いた行を見落とす');
  // 行の無い応答（rows が無い）を空の一覧として渡さない。戻りかけが解けて、離れてる間の変化が黙って消える
  assert.match(fn, /if\s*\(\s*Array\.isArray\(payload\.rows\)\s*\)\s*noteRows\(payload\.rows\)/, '行の無い応答まで渡している');
});

test('list.js は点と1行を組み直さずに塗る（一覧の鍵に混ぜない。焦点と上下キーを壊さない）', () => {
  const src = code(path.join(JS_DIR, 'list.js'));
  assert.doesNotMatch(body(src, 'listKey'), /away|dotOf|bannerOf/i, '一覧の鍵に点を混ぜると、行を開くたびに組み直して焦点が落ちる');
  const render = body(src, 'renderList');
  assert.ok((render.match(/paintAway\(\)/g) ?? []).length >= 2, '組み直さない回と組み直した回の両方で点を塗っていない');
  assert.doesNotMatch(src, /innerHTML/, 'innerHTML を使っている');
});

test('点と1行の見た目は今ある色だけで、動きを付けない', () => {
  const css = fs.readFileSync(path.join(CSS_DIR, 'list.css'), 'utf8');
  const rules = [...css.matchAll(/([^{}]*\baway-[a-z-]+[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length > 0, 'list.css に点と1行の規則が無い');
  for (const [, sel, decl] of rules) {
    assert.doesNotMatch(decl, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/, `${sel.trim()} が色を直に書いている（tokens.css の変数を使う）`);
    assert.doesNotMatch(decl, /animation|transition/, `${sel.trim()} に動きがある`);
  }
  assert.match(css, /\.away-dot\s*\{[^}]*var\(--accent\)/, '点の色がトークンから来ていない');
});

test('index.html に一覧の上の1行の器と、説明の「一覧の行に足されるもの」に点の見本がある', () => {
  const html = fs.readFileSync(path.join(REPO, 'public', 'index.html'), 'utf8');
  const pane = html.slice(html.indexOf('<section class="list-pane"'), html.indexOf('</section>', html.indexOf('<section class="list-pane"')));
  const line = pane.match(/<div\b[^>]*\bid="away-line"[^>]*>/);
  assert.ok(line, '#away-line が一覧の中に無い');
  assert.match(line[0], /role="status"/, '1行が読み上げに乗らない');
  assert.match(line[0], /\shidden\b/, '1行が初めから出ている（記録が無いときは何も出さない）');
  assert.ok(pane.indexOf('id="away-line"') < pane.indexOf('<ul class="list"'), '1行が一覧の上に無い');
  const marks = html.slice(html.indexOf('一覧の行に足されるもの'));
  assert.match(marks.slice(0, marks.indexOf('</ul>')), /away-dot[\s\S]*離れてる間/, '説明に点の見本が無い');
});
