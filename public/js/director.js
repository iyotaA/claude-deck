/* まとめ役の控えと、聞く口。層2。
 *
 * 答えを持つのは**サーバー**（最後の1回ぶんを、メモリにだけ）。ここは届いたものを丸ごと受け取る（goals.js と同じ）。
 * だから読み込み直しても、別の窓で開いても、枠を使わずに同じ答えを見返せる。
 *
 * **枠を使うのは askDirector だけ。** 画面へ移る・見返す・つなぎ直す、では聞かない。
 * 描き直しと画面を移す口は initDirector({ onChange, onOpen }) で差してもらう
 * （director-tab.js・mode.js はどちらもこちらより下流）。
 */
import { store } from './store.js';
import { dom } from './dom.js';
import { icon } from './icons.js';
import { getJson, postJson, reasonOf } from './api.js';

let changed = () => {};
let open = () => {};

function set(next) {
  store.director = { ...store.director, ...next };
  // 入口の字。答えがあるときは押しても聞かないので、そう読める名前にする
  dom.directorOpen.lastChild.textContent = store.director.last || store.director.askingSince
    ? 'まとめ役の見立てを見る' : 'まとめ役に聞く';
  changed();
}

/** 届いた様子を受け取る。形が違えば触らない（古いサーバー・壊れたフレーム） */
export function takeDirector(payload) {
  if (!payload || !('last' in payload) || !('askingSince' in payload)) return;
  set({
    last: Array.isArray(payload.last?.items) ? payload.last : null,
    askingSince: payload.askingSince,
    error: payload.error ?? null,
    loaded: true,
  });
}

/** 引き直す。**聞かない。** 取れなければ理由を持ち、前の答えは残す */
export async function loadDirector() {
  try {
    takeDirector(await getJson('/api/director'));
  } catch (err) {
    set({ error: `まとめ役の答えを取得できません（${err.message}）` });
  }
}

/** 1回聞く（枠を使う）。走っているときに押しても、サーバーが相乗りさせる */
export async function askDirector() {
  if (store.director.askingSince) return;
  set({ askingSince: Date.now(), error: null });
  try {
    const { res, data } = await postJson('/api/director');
    if (data && 'last' in data) takeDirector(data);
    else set({ askingSince: null, error: reasonOf(data, res) });
  } catch (err) {
    set({ askingSince: null, error: err.message });
  }
}

/** まとめ役の画面へ移り、答えがまだ無ければ聞く（一覧の上のボタンと Ctrl+K） */
export async function openDirector() {
  open();
  // 「まだ引けていない」を「無い」と読んで聞くと、答えがあるのに枠を使う
  if (!store.director.loaded) await loadDirector();
  if (store.director.loaded && !store.director.last) askDirector();
}

/**
 * 配線。main.js から1回だけ呼ぶ。
 * @param {{onChange: () => void, onOpen: () => void}} hooks
 */
export function initDirector({ onChange, onOpen }) {
  changed = onChange;
  open = onOpen;
  dom.directorOpen.prepend(icon('bubble', 14));
  dom.directorOpen.addEventListener('click', openDirector);
}
