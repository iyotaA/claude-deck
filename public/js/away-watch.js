/* 層2。離れてる間の変化の薄い殻 ―― 窓の合図を拾い、状態を持ち、`localStorage` に書く。
 *
 * **判断は持たない。** 何に点を付けるか・いつ「離れた」と言えるか・1行に何を出すかは
 * 層0 の `away.js`（純関数）が決める。ここは時刻（`Date.now()`）と窓の様子を渡して、返ってきた状態を持つだけ。
 *
 * 「離れている」＝窓が隠れている（`visibilityState !== 'visible'`）か、ほかの窓を触っている（`!hasFocus()`）。
 * 拾う合図は `visibilitychange`・`focus`・`blur`・`pagehide`（と、戻る `pageshow`）。
 * 合図を取りこぼしても、15 秒ごとの時計（`TOUCH_EVERY_MS`）が窓の様子を見直す。
 *
 * **戻っても、次の行が届くまで比べない**（`away.js` の `arrive`）。だから戻ったら `onReturn` を呼び、
 * 配線する側（main.js）に一覧を1回引き直させる。一覧の push は差分があるときしか来ないので、待っているだけだと
 * 何も変わらなかった日に比べる機会が来ない。
 *
 * 書くのは `localStorage` の1つの鍵（`LS.away`）だけ。`~/.claude` にもサーバーにも書かない。
 * - 離れたとき・`pagehide` … すぐ書く（窓を閉じたまま翌日に開いても、最後に見ていた時刻から比べるため）
 * - 見ているあいだ … 間引いて書く（`SAVE_EVERY_MS` に1回まで。中身が前に書いたものと同じなら書かない）
 *
 * import するのは store.js（鍵）と away.js（判断）だけ。描くのは list.js（層6）で、
 * 点を消したあとの描き直しは `initAway({ onChange })` で差してもらう（ここから list.js を import すると向きが逆になる）。
 */
import { LS } from './store.js';
import {
  emptyAwayState, parseAwayState, serializeAwayState, shouldWrite,
  observe, leave, arrive, touch, openRow, acknowledge,
} from './away.js';

/** 見ているあいだに書く間隔。窓が落ちても（pagehide が来なくても）、これより古い記録にはならない */
const SAVE_EVERY_MS = 30 * 1000;

/**
 * 見ているあいだの時計の間隔。見ていた時刻を進める（`touch`）のと、取りこぼした合図の見直し。
 * 5分（`AWAY_MS`）よりずっと短くしておく ―― この間隔が空くこと自体を「眠っていた」の証拠にしているため
 */
const TOUCH_EVERY_MS = 15 * 1000;

let state = load();
/** 前に書いた文字列。同じなら書かない */
let lastWritten = null;
let saveTimer = null;
let hooks = { onChange: () => {}, onReturn: () => {} };

/**
 * 保存を読む。読めない（壊れている・`localStorage` が使えない）ときは初めから。
 * @returns {object}
 */
function load() {
  try {
    return parseAwayState(localStorage.getItem(LS.away), Date.now());
  } catch {
    return emptyAwayState();
  }
}

/** @returns {boolean} いま窓を見ているか */
function presentNow() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

/**
 * いまの状態を書く。**ほかの窓がもっと新しく書いた記録は上書きしない**（判断は away.js の `shouldWrite`）。
 * **弾かれたら `lastWritten` を進めない** … 進めると、あちらの記録が消えたあとで同じ中身を書こうとしたときに
 * 「もう書いた」と読んで書かなくなる（`test/away-watch.test.mjs` が見ている）。
 * 読むときは今を渡す（未来の時刻を今へ丸める。時計を戻しても弾き続けない）。
 * 書けない（容量切れ・無効化）ときは黙って退く。覚えられないだけで、画面は動く。
 */
function save() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const text = serializeAwayState(state);
    if (text === lastWritten) return;
    if (!shouldWrite(state, parseAwayState(localStorage.getItem(LS.away), Date.now()))) return;
    localStorage.setItem(LS.away, text);
    lastWritten = text;
  } catch {
    /* 書けないだけ */
  }
}

/**
 * 状態を差し替える。変わったら、間引いて書く段取りをする。
 * @param {object} next
 * @returns {boolean} 変わったか
 */
function put(next) {
  if (next === state) return false;
  state = next;
  if (saveTimer === null) saveTimer = setTimeout(save, SAVE_EVERY_MS);
  return true;
}

/**
 * 窓の様子に合わせる。離れたらすぐ書く。戻ったら一覧を引き直してもらう。
 * @param {boolean} [retry] 時計から呼んだか。戻りかけのまま行が届いていなければ、もう一度引き直してもらう
 */
function sync(retry = false) {
  const now = Date.now();
  if (!presentNow()) {
    if (put(leave(state, now))) save();
    return;
  }
  const changed = put(state.present ? touch(state, now) : arrive(state, now));
  if (state.returning !== null && (changed || retry)) hooks.onReturn();
}

/**
 * 配線する。main.js が1回だけ呼ぶ。
 *
 * @param {object} [opts]
 * @param {() => void} [opts.onChange] 点を消したあと（開いた・確認した）に一覧の点と1行を塗り直す口
 * @param {() => void} [opts.onReturn] 戻ったときに一覧を1回引き直す口
 */
export function initAway({ onChange, onReturn } = {}) {
  hooks = { onChange: onChange ?? (() => {}), onReturn: onReturn ?? (() => {}) };
  // 開いた時点で見ているなら戻りかけにしておく。**ここでは引き直さない** ―― 起動のときは main.js が
  // すぐ一覧を引く（fetchOnce）ので、届いた行でそのまま比べられる
  if (presentNow()) put(arrive(state, Date.now()));
  document.addEventListener('visibilitychange', () => sync());
  window.addEventListener('focus', () => sync());
  window.addEventListener('blur', () => sync());
  // 戻る・進むで裏の保管（bfcache）から戻ったとき
  window.addEventListener('pageshow', () => sync());
  // 閉じる・移る。**すぐ書く**（このあと時計は動かない）
  window.addEventListener('pagehide', () => {
    put(leave(state, Date.now()));
    save();
  });
  setInterval(() => sync(true), TOUCH_EVERY_MS);
}

/**
 * 一覧の行が届いた（stream.js の apply）。前に見た形の上書き・点の掃除・戻ったときの比べ合わせ。
 * @param {object[]} rows `store.rows`
 */
export function noteRows(rows) {
  put(observe(state, rows, Date.now()));
}

/**
 * その行を開いた（session.js の select）。点を消して、一覧を塗り直してもらう。
 * @param {string|null} sessionId
 */
export function openAway(sessionId) {
  if (put(openRow(state, sessionId))) hooks.onChange();
}

/** 「確認した」（list.js の1行のボタン）。点を全部と1行を消して、一覧を塗り直してもらう */
export function ackAway() {
  if (put(acknowledge(state))) hooks.onChange();
}

/**
 * いまの状態。描く側（list.js）が away.js の `dotOf` / `bannerOf` に渡す。
 * **書き換えない**（away.js の出来事を通す）。
 * @returns {object}
 */
export function awayState() {
  return state;
}
