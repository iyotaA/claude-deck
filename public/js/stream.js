/* データ取得。SSE でつなぎ、届いた一覧を画面へ流す。
 *
 * 層7。apply() が「1回の更新で何を描き直すか」を決めている場所なので、
 * 描き直す先（list / detail / session）をすべて見る。
 */
import { query, store, syncQuery } from './store.js';
import { dom } from './dom.js';
import { visibleRows } from './rows.js';
import { noteRows } from './away-watch.js';
import { renderList, renderRailBadge, refreshTimes } from './list.js';
import { loadDetail } from './session.js';
import { renderDetailIfNeeded } from './detail.js';
import { isZoomed, syncZoomWaits } from './zoom.js';
import { getJson } from './api.js';
import { takeGoals, loadGoals } from './goals.js';
import { takeDirector, loadDirector } from './director.js';

const initialSession = query.get('session');
let firstApply = true;

function apply(payload) {
  store.rows = payload.rows ?? [];
  store.meta = payload.meta ?? null;
  if (payload.meta?.now) store.now = payload.meta.now;
  // 離れてる間の変化へ行を渡す（前に見た形の上書き・点の掃除・戻ったときの比べ合わせ）。
  // **下の「作業台でないときは描かない」より前に置く。** 書庫・数値を見ているあいだに届いた行も
  // 「見ていた」に数える（窓は見ているので）。点と1行は作業台へ戻ったときに renderList が塗る。
  // **行の無い応答（rows が無い）は渡さない。** 上の `?? []` で空の一覧として渡すと、戻りかけが解けて
  // 前に見た形が空で上書きされ、離れてる間の変化が黙って消える（away.js も空の一覧では比べないが、二重に守る）
  if (Array.isArray(payload.rows)) noteRows(payload.rows);
  // 一覧から選んでいたセッションが一覧から消えたら選択を外す。
  // ?session= で直に開いたものは一覧に居ないのが正常なので、push 1回で外してはいけない
  if (store.selected && store.selectedFrom === 'live'
    && !store.rows.some((r) => r.sessionId === store.selected)) {
    store.selected = null;
    store.selectedFrom = null;
  }
  if (firstApply) {
    firstApply = false;
    // 一覧にあるかどうかで判定しない。24時間より古いセッションも開けるようにするため。
    // 実在するかはサーバの応答で決まり、無ければ詳細側にエラーが出る
    if (initialSession) {
      store.selected = initialSession;
      store.selectedFrom = store.rows.some((r) => r.sessionId === initialSession) ? 'live' : 'query';
    }
  }
  // 何も選んでいなければ先頭を開く。並び順の先頭が最も急ぐものなので、
  // 開いた瞬間に見るべきものが出ている状態にする
  if (!store.selected) {
    store.selected = visibleRows()[0]?.sessionId ?? null;
    store.selectedFrom = store.selected ? 'live' : null;
  }
  // 開いているものを URL に残す。押して選んだときは select が書くが、
  // ここで自動的に決まった分（先頭を開く・?session= の取り込み）は通らない
  syncQuery();
  // レールの数（止まっているもの）は書庫・数値のあいだも動かす。
  // どのモードからでも見える「誰かが待っている」の唯一の合図なので
  renderRailBadge();
  // 拡大モーダルの「次の待ち」も動かす（開いていなければ何もしない）。
  // 待ちは答えたそばから減るので、もう居ないセッションへ飛ぶボタンを残さない
  syncZoomWaits();
  // 作業台でないあいだは**何も描かない。** 中央も左も消えているうえ、
  // 書庫（/api/archive）も数値（/api/usage）もファイルを開く窓口なので、
  // 見えないもののために毎2秒撃たない。左の一覧に触ると、見えていない
  // スクロール位置が毎秒先頭へ飛ぶ。
  // 作業台へ戻るときに setMode('work') が3つとも追いつかせる。
  //
  // **例外はモーダルで詳細を開いているあいだ。** 書庫に出るのはほとんど
  // 終わったセッションだが、動いている最中のものも混ざる。開いて見ているものが
  // 古いまま止まるのは、見えないものを描かない話とは別なので、そこだけ通す。
  // 旗は増やさない ―― 節点がどこに居るか（isZoomed）で決まる
  if (store.mode !== 'work') {
    if (isZoomed()) {
      renderDetailIfNeeded();
      loadDetail(store.selected, { silent: true });
    }
    // ゴールの画面は、紐づけたセッションの状態を一覧の行から出している（窓口は叩かない）
    rowsHook();
    return;
  }
  renderList();
  // 詳細は「見えているものが動いたとき」だけ作り直す。毎回作り直すと、
  // 開いた <details> とスクロール位置が2秒ごとに消える
  renderDetailIfNeeded();
  // 詳細は中身が変わっていなければ取り直さない。
  // silent にして、取り直しのあいだも前の内容を出したままにする
  loadDetail(store.selected, { silent: true });
}

/**
 * 上のバーの接続の札に出す短い語。詳しい文は title へ回す。
 *
 * **出るのは切れたとき（off）と更新中（upd）だけ。** つながっている（on）と
 * 立ち上がりの接続中（wait）は base.css が data-live を見て隠す。語は持っておく
 * （隠すかどうかは CSS の1箇所で決め、ここは何を言うかだけを持つ）。
 *
 * 知らない状態が来たら、渡された文をそのまま出す（黙って空にしない）。
 */
const LIVE_SHORT = { on: '接続', off: '切断', wait: '接続中', upd: '更新中' };

export function setLive(state, label) {
  // 入れ替えのあいだはサーバーが止まるので、切れるのが正常。
  // 赤い「切断」を出すと壊れたように見えるので、入れ替えを見届けているあいだは言い換える。
  // 判断は update.js が書く store.updating の1つだけ（置き去りの古い紙では立たない）
  if (state === 'off' && store.updating) {
    state = 'upd';
    label = '更新のためにサーバーを入れ替えています';
  }
  dom.live.dataset.live = state;
  // **出すのは短い語だけ。** ここは道具（探す欄・再読み込み・起こす）の並ぶ場所なので、
  // 押せない文が伸びると、押せるものを画面の端へ押しのける
  dom.live.textContent = LIVE_SHORT[state] ?? label;
  dom.live.title = label;
}

export async function fetchOnce() {
  try {
    apply(await getJson('/api/sessions'));
    return true;
  } catch (err) {
    setLive('off', `取得できません（${err.message}）`);
    return false;
  }
}

/**
 * 「このセッションを出して」を受けたときに呼ぶ口。main.js が差す。
 *
 * Windows の通知を押すと、ランチャ（またはサーバー）が `POST /api/reveal` を叩き、
 * サーバーが速報の `reveal` を流す。何をするか（作業台へ移る・選ぶ）は main.js が決める。
 * ここから mode.js を import しない（層7 の中に向きを1本増やすことになる）。
 */
let revealHook = () => {};

/**
 * 「このセッションを出して」の受け口を差す。
 * @param {(sessionId: string) => void} fn
 */
export function onReveal(fn) {
  revealHook = fn;
}

/** 作業台でないときに一覧が届いたら呼ぶ口。main.js がゴールの画面の描き直しを差す（上の revealHook と同じ理由） */
let rowsHook = () => {};

/** @param {() => void} fn */
export function onRows(fn) {
  rowsHook = fn;
}

export function connect() {
  let source;
  try {
    source = new EventSource('/api/stream');
  } catch {
    // SSE が使えない環境向けの保険
    setInterval(fetchOnce, 3000);
    fetchOnce();
    return;
  }

  source.addEventListener('open', () => {
    setLive('on', 'つながっています');
    // 切れているあいだに別の窓で変えたゴールは速報で届いていないので、つながるたびに引き直す
    loadGoals();
    loadDirector();
  });
  source.addEventListener('goals', (ev) => {
    try {
      takeGoals(JSON.parse(ev.data));
    } catch {
      /* 壊れたフレームは捨てる */
    }
  });
  source.addEventListener('director', (ev) => {
    try {
      takeDirector(JSON.parse(ev.data));
    } catch {
      /* 壊れたフレームは捨てる */
    }
  });
  source.addEventListener('sessions', (ev) => {
    setLive('on', 'つながっています');
    try {
      apply(JSON.parse(ev.data));
    } catch {
      /* 壊れたフレームは捨てる */
    }
  });
  source.addEventListener('tick', (ev) => {
    try {
      const { now } = JSON.parse(ev.data);
      if (now) {
        store.now = now;
        refreshTimes();
      }
    } catch {
      /* 無視 */
    }
  });
  source.addEventListener('reveal', (ev) => {
    try {
      const { sessionId } = JSON.parse(ev.data);
      if (typeof sessionId === 'string' && sessionId) revealHook(sessionId);
    } catch {
      /* 壊れたフレームは捨てる */
    }
  });
  source.addEventListener('error', () => setLive('off', '切れました。再接続中'));
}
