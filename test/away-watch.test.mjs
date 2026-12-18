/**
 * 離れてる間の変化の殻（`public/js/away-watch.js`）を Node で動かす。
 *
 * 判断は `away.js`（`away.test.mjs`）が持つが、**どの合図で・何回・いつ書くか**はこの殻にしか無い。
 * 字面では「合図を見ているか」までしか分からないので、`document` / `window` / `localStorage` / 時計を
 * 差し替えて実際に合図を撃つ。見るのは次のこと。
 *
 * - 離れる合図が重なっても（blur のあと visibilitychange）、離れた時刻は最初の1回で、書くのも1回
 * - 戻る合図が重なっても（visibilitychange・focus・pageshow）、引き直しを頼むのは1回
 * - 戻りかけのまま行が届かなければ、時計のたびに引き直しを頼む（届いたら頼まない）
 * - 開いた時点で見ていれば、起動の取得を待つ（自分では引き直さない）。隠れて開いたら、見えたときに頼む
 * - `pagehide` ですぐ書く。見ているあいだは間引き、中身が同じなら書かない
 * - ほかの窓の新しい記録に弾かれたら書いたことにしない（あとで書ける）
 * - 読んだ保存の未来の時刻を今へ丸める（`parseAwayState` に今を渡している）
 * - 点を消したときだけ描き直しを頼む
 *
 * **1件ずつ新しいモジュールを読む**（`?boot=N`）。殻は状態をモジュールの中に持つので、使い回すと前の件の状態が残る。
 * 差し替えた時計（`setTimeout` / `setInterval`）は件が終わったら戻す。本物の `setInterval` が残ると、
 * テストの子プロセスが終わらない。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serializeAwayState, emptyAwayState, bannerOf, dotOf } from '../public/js/away.js';

const KEY = 'claude-deck.away';
const MIN = 60 * 1000;
const T0 = new Date(2026, 11, 17, 9, 0).getTime();

const row = (id, state, over = {}) => ({ sessionId: id, state, ...over });
const ROWS = [row('run', 'running'), row('reply', 'awaiting-reply'), row('old', 'ended')];
const MOVED = [row('run', 'needs-answer'), row('reply', 'awaiting-reply'), row('old', 'ended')];

const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  now: Date.now,
};

let seq = 0;

/**
 * 差し替えた窓で殻を1つ立てる。
 *
 * @param {import('node:test').TestContext} t
 * @param {object} [opts]
 * @param {boolean} [opts.visible] 窓が出ているか
 * @param {boolean} [opts.focused] 窓を触っているか
 * @param {?string} [opts.stored] 立てる前に保存されている値
 */
async function boot(t, { visible = true, focused = true, stored = null } = {}) {
  const env = {
    now: T0,
    visible,
    focused,
    store: new Map(),
    writes: [],
    returns: 0,
    changes: 0,
    timeouts: new Map(),
    intervals: [],
    listeners: { document: {}, window: {} },
  };
  if (stored !== null) env.store.set(KEY, stored);
  const on = (bag) => (type, fn) => {
    (bag[type] ??= []).push(fn);
  };
  globalThis.document = {
    get visibilityState() {
      return env.visible ? 'visible' : 'hidden';
    },
    hasFocus: () => env.focused,
    addEventListener: on(env.listeners.document),
  };
  globalThis.window = { addEventListener: on(env.listeners.window) };
  globalThis.localStorage = {
    getItem: (k) => env.store.get(k) ?? null,
    setItem: (k, v) => {
      env.store.set(k, String(v));
      if (k === KEY) env.writes.push(String(v));
    },
    removeItem: (k) => env.store.delete(k),
  };
  // store.js（鍵 LS の出どころ）が読み込むときに触るもの
  globalThis.location = { search: '' };
  globalThis.matchMedia = () => ({ matches: false });
  let tid = 0;
  globalThis.setTimeout = (fn) => {
    tid += 1;
    env.timeouts.set(tid, fn);
    return tid;
  };
  globalThis.clearTimeout = (id) => env.timeouts.delete(id);
  globalThis.setInterval = (fn) => {
    env.intervals.push(fn);
    return 0;
  };
  Date.now = () => env.now;
  t.after(() => {
    globalThis.setTimeout = real.setTimeout;
    globalThis.clearTimeout = real.clearTimeout;
    globalThis.setInterval = real.setInterval;
    Date.now = real.now;
  });

  seq += 1;
  const mod = await import(`../public/js/away-watch.js?boot=${seq}`);
  mod.initAway({
    onChange: () => {
      env.changes += 1;
    },
    onReturn: () => {
      env.returns += 1;
    },
  });
  return {
    env,
    mod,
    /** その合図を撃つ（窓の様子は先に env で変えておく） */
    fire(target, type) {
      for (const fn of env.listeners[target][type] ?? []) fn();
    },
    /** 見ているあいだの時計を1回進める */
    tick() {
      for (const fn of env.intervals) fn();
    },
    /** 間引いて書く段取り（setTimeout）を今すぐ走らせる */
    flush() {
      for (const [id, fn] of [...env.timeouts]) {
        env.timeouts.delete(id);
        fn();
      }
    },
    /** いま保存されている値（JSON を開いたもの） */
    saved() {
      const raw = env.store.get(KEY);
      return raw ? JSON.parse(raw) : null;
    },
  };
}

/** 30分前に見ていた記録（前に見た形は空）。立てて行が届くと、いまの「あなたの番」の行に点が付く */
const OLD = serializeAwayState({ ...emptyAwayState(), seenAt: T0 - 30 * MIN });

test('開いた時点で見ていれば、起動の取得を待つ（自分では引き直さない）。届いた行で見ている状態になる', async (t) => {
  const w = await boot(t);
  assert.equal(w.env.returns, 0, '起動のときは main.js の fetchOnce が引くので、頼まない');
  w.mod.noteRows(ROWS);
  assert.equal(w.mod.awayState().present, true);
});

test('隠れて開いたら、見えて触ったときに引き直しを頼む', async (t) => {
  const w = await boot(t, { visible: false, focused: false });
  w.mod.noteRows(ROWS);
  assert.equal(w.mod.awayState().present, false);
  w.env.now += MIN;
  w.env.visible = true;
  w.env.focused = true;
  w.fire('document', 'visibilitychange');
  assert.equal(w.env.returns, 1);
});

test('離れる合図が重なっても（blur のあと visibilitychange）、離れた時刻は最初の1回で、すぐ書くのも1回', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.env.now = T0 + MIN;
  w.env.focused = false;
  w.fire('window', 'blur');
  assert.equal(w.env.writes.length, 1, '離れたらすぐ書く');
  assert.equal(w.saved().seenAt, T0 + MIN);
  w.env.now = T0 + 2 * MIN;
  w.env.visible = false;
  w.fire('document', 'visibilitychange');
  assert.equal(w.env.writes.length, 1, '2つ目の合図では書かない');
  assert.equal(w.saved().seenAt, T0 + MIN, '離れた時刻は最初の合図のまま');
});

test('戻る合図が重なっても（visibilitychange・focus・pageshow）、引き直しを頼むのは1回。届いた行で比べる', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.env.now = T0 + MIN;
  w.env.focused = false;
  w.env.visible = false;
  w.fire('window', 'blur');
  w.fire('document', 'visibilitychange');

  w.env.now = T0 + 12 * MIN;
  // 窓は出たが、まだ触っていない（離れたまま）
  w.env.visible = true;
  w.fire('document', 'visibilitychange');
  assert.equal(w.env.returns, 0);
  w.env.focused = true;
  w.fire('window', 'focus');
  w.fire('window', 'pageshow');
  w.fire('document', 'visibilitychange');
  assert.equal(w.env.returns, 1, '戻りかけのあいだの合図では頼み直さない');

  w.mod.noteRows(MOVED);
  const s = w.mod.awayState();
  assert.equal(dotOf(s, MOVED[0])?.kind, 'stop');
  assert.equal(bannerOf(s, MOVED).text, '離れてる間（11分）に：止まった 1・終わった 0');
});

test('戻りかけのまま行が届かなければ、時計のたびに引き直しを頼む（届いたら頼まない）', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.env.focused = false;
  w.fire('window', 'blur');
  w.env.now = T0 + 10 * MIN;
  w.env.focused = true;
  w.fire('window', 'focus');
  assert.equal(w.env.returns, 1);
  w.tick();
  w.tick();
  assert.equal(w.env.returns, 3, 'サーバーが止まっていて取れなかったぶんを頼み直す');
  w.mod.noteRows(ROWS);
  w.tick();
  assert.equal(w.env.returns, 3, '見ている状態になったら頼まない');
});

test('時計は取りこぼした離れる合図も拾い、すぐ書く', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.env.now = T0 + MIN;
  // blur が来なかった
  w.env.focused = false;
  w.tick();
  assert.equal(w.mod.awayState().present, false);
  assert.equal(w.env.writes.length, 1);
});

test('pagehide ですぐ書く（見ているあいだの間引きを待たない）', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.env.now = T0 + 20 * 1000;
  w.mod.noteRows(ROWS);
  assert.equal(w.env.writes.length, 0, '見ているあいだは間引く');
  w.fire('window', 'pagehide');
  assert.equal(w.env.writes.length, 1);
  assert.equal(w.saved().seenAt, T0 + 20 * 1000, '閉じた時刻まで見ていた');
  // 間引いていた段取りがあとで走っても、同じ中身は書かない
  w.flush();
  assert.equal(w.env.writes.length, 1);
});

test('見ているあいだは間引いて書き、中身が前に書いたものと同じなら書かない', async (t) => {
  const w = await boot(t);
  w.mod.noteRows(ROWS);
  w.flush();
  assert.equal(w.env.writes.length, 1);
  w.mod.noteRows(ROWS);
  w.flush();
  assert.equal(w.env.writes.length, 1, '同じ時刻・同じ行なら書かない');
  w.env.now += 15 * 1000;
  w.tick();
  w.flush();
  assert.equal(w.env.writes.length, 2, '見ていた時刻が進めば書く');
});

test('ほかの窓の新しい記録に弾かれたら書いたことにしない（あとで書ける）', async (t) => {
  const w = await boot(t, { stored: OLD });
  const rows = [row('ask', 'needs-answer'), ...ROWS];
  w.mod.noteRows(rows);
  assert.equal(dotOf(w.mod.awayState(), rows[0])?.kind, 'stop');
  w.env.now = T0 + MIN;
  w.env.focused = false;
  w.fire('window', 'blur');
  assert.equal(w.env.writes.length, 1);

  // ほかの窓が、もっと新しく見ていた記録を書いた
  const theirs = serializeAwayState({ ...emptyAwayState(), seenAt: T0 + 3 * MIN });
  w.env.store.set(KEY, theirs);
  w.env.now = T0 + 4 * MIN;
  // 離れているあいだに行が動いて点が消えた（状態は変わったが、記録はあちらのほうが新しい）
  w.mod.noteRows([row('ask', 'running'), ...ROWS]);
  w.flush();
  assert.equal(w.env.writes.length, 1, '新しい記録を古い記録で上書きしない');
  assert.equal(w.env.store.get(KEY), theirs);

  // あちらの記録が無くなったら、同じ中身でも書ける（弾かれた中身を「書いた」と覚えていない）
  w.env.store.delete(KEY);
  w.fire('window', 'pagehide');
  assert.equal(w.env.writes.length, 2);
  assert.ok(!w.saved().dots.some(([id]) => id === 'ask'), '動いて消えた点まで書けている');
});

test('読んだ保存の未来の時刻を今へ丸める（時計を戻しても、時計が追いつくまで止まらない）', async (t) => {
  const future = serializeAwayState({ ...emptyAwayState(), seenAt: T0 + 60 * MIN });
  const w = await boot(t, { stored: future });
  assert.equal(w.mod.awayState().seenAt, T0);
});

test('点を消したときだけ描き直しを頼む（開いた・確認した）', async (t) => {
  const w = await boot(t, { stored: OLD });
  const rows = [row('ask', 'needs-answer'), row('end', 'ended'), ...ROWS.slice(0, 1)];
  w.mod.noteRows(rows);
  w.mod.openAway('run');
  assert.equal(w.env.changes, 0, '点の無い行を開いても頼まない');
  w.mod.openAway('ask');
  assert.equal(w.env.changes, 1);
  w.mod.ackAway();
  assert.equal(w.env.changes, 2);
  w.mod.ackAway();
  assert.equal(w.env.changes, 2, '消すものが無ければ頼まない');
});
