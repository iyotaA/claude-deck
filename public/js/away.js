/* 層0。離れてる間の変化 ―― 「前に見たとき」から、どの行が止まった・終わったか。
 *
 * **判断の純関数だけ。** DOM・`localStorage`・`Date.now()` に触らない（時刻は引数の `now`）。
 * だから Node から import してテストできる（`test/away.test.mjs`）。
 * 窓の合図（隠れた・ほかの窓へ移った）を拾って時刻を渡し、保存するのは層2 の `away-watch.js`。
 *
 * ねらいは「見張らなくても次に何をすべきか分かる」こと。30分離れて戻ったときに一覧を全部見直さずに済むよう、
 * 離れてる間に**止まった**（「あなたの番」に入った）行と**終わった**行にだけ点を付ける。
 *
 * - 「前に見たとき」＝ ClaudeDeck の窓から5分（`AWAY_MS`）以上離れて戻ったとき。
 *   5分未満なら見ていた扱いで、点を付けない
 * - 止まった＝「あなたの番」の状態（`groups.js` の `YOURS_STATES`）に入った行。
 *   終わった＝終了の見出しの状態（`DONE_STATES`）に入った行。**状態の名前はここに書き写さない**
 * - 離れる前から「あなたの番」・終わっていた行には付けない。離れてる間に新しく現れた行は今の形で数える
 *
 * 状態は1つの値でまるごと持ち、出来事ごとに新しい値を返す（入ってきた値は書き換えない。
 * 何も変わらなければ同じ値を返すので、殻は「変わったときだけ書く」を参照の比較で決められる）。
 *
 *   present   いま見ているか（保存しない。読み直したら「離れている」から始める）
 *   returning 戻った時刻。**戻っても、次の行が届くまでは比べない**（null は戻りかけでない）。
 *             眠りから覚めた直後の手元の行は古いので、それで比べると離れてる間の変化を取りこぼす
 *   seenAt    最後に見ていた時刻。見ているあいだは進み、離れたら止まる。null は「記録が1度も無い」
 *   yours     前に見たとき「あなたの番」だった行の id
 *   ended     前に見たとき終わっていた行の id
 *   dots      点。id → 付いたときの状態。行の状態がそこから動いたら消える
 *   banner    一覧の上の1行。{ from, to, changed } か null。changed は戻ったときに点があったか
 *
 * 一覧に居ない行（どちらでもない行）は覚えない。点の判断では「前は居なかった」と「前は動いていた」が
 * 同じ扱いになる（どちらも、いま止まっていれば止まった）ので、覚える値打ちが無い。
 */
import { YOURS_STATES, DONE_STATES } from './groups.js';
import { dayText } from './day-text.js';
import { hm } from './today-md.js';

/** 「離れた」と言える長さ。これより短く窓を離れて戻ったときは、見ていた扱いにする（ユーザーと決めた値） */
export const AWAY_MS = 5 * 60 * 1000;

/**
 * 保存の形の版。**知らない版は捨てて初めからにする**（未知の形で落ちない）。
 * 形を変えたら上げる。読み替えは書かない ―― 捨てても失うのは「前に見た形」だけで、
 * 次に開いたときに1度だけ1行が出ないで済む。
 */
export const AWAY_VERSION = 1;

/**
 * 覚える id の数の上限（`yours` / `ended` / `dots` のそれぞれ）。行が何百あっても膨らみ続けないための蓋。
 * サーバーは終了済みを 60 行で切る（`src/view/sessions.mjs` の `MAX_ROWS`）が、**ピンを付けた終了済みはその数に入らない**
 * （同じファイルの `kept`）ので、一覧の行数そのものに上限は無い。ふだんは届かない大きさにしてあるだけで、言い切れない。
 * 届いたら先頭（＝サーバーが急ぐ順に並べた上のほう）から残す
 */
export const AWAY_MAX_IDS = 200;

/**
 * 覚える id の長さの上限。セッションの id は 36 字（UUID）。
 * これより長い id の行は覚えない（点も付けない）。上の数と掛けて、保存が `AWAY_MAX_CHARS` に必ず収まる
 */
export const AWAY_ID_MAX = 64;

/**
 * 読む保存の字数の上限。これを超えたら壊れているものとして捨てる。
 * 上の2つの上限で書いたときの最悪（64 字の id が3つの並びに 200 個ずつ、点はいちばん長い状態の名前）で約 45KB、
 * この上限の7割ほど（`test/away.test.mjs` がその最悪を書いて上限に収まることを見ている）
 */
export const AWAY_MAX_CHARS = 64 * 1024;

/**
 * 「あなたの番」に数えるのに、止まっている裏づけ（行の `byStatus === true`）が要る状態。
 * **通知と同じ見分け方にする**（`src/notify/watch.mjs` の `NOTIFY_RULES` の `'needs-approval': { requireByStatus: true }`）。
 *
 * 承認待ちには経路が2つあり、無音のしきい値（長く走るツールは60秒）だけが根拠の側は長く走る Bash と区別がつかない
 * （実測: 50秒の Bash が同じ形になった）。戻ったときに長いビルドの最中だと、偽の「止まった」が出る。
 * だから裏づけの無い承認待ちは、前に見た形にも点にも「あなたの番」として数えない（動いている行と同じ扱い）。
 * 裏づけは登録簿の status（CLI の証言）か、画面から起こした実行なら台帳が握っている許可要求（`src/run/merge.mjs` が立てる）。
 *
 * **ほかの状態には広げない。** 質問のダイアログ（質問待ち・確信なし）も確信の無い返信待ちも、今までどおり数える。
 * 画面は `src/` を import できないので写しを持ち、`test/away.test.mjs` が `NOTIFY_RULES` と突き合わせる
 * （状態の名前を away.js に書くのはこの1行だけ）
 */
export const REQUIRE_BY_STATUS = new Set(['needs-approval']);

const DAY_MS = 24 * 60 * 60 * 1000;

/** 点の名前（行の title と aria-label）。言い方はここ1か所 */
export const DOT_TEXT = Object.freeze({
  stop: '離れてる間に止まった',
  end: '離れてる間に終わった',
});

/** 一覧の上の1行の「確認した」。字と吹き出し。描く側（list.js）は文面を持たない */
export const AWAY_ACK = Object.freeze({
  label: '確認した',
  tip: '点と、この1行を消します',
});

/**
 * たたんだ見出しに出す点の名前（title と aria-label）。0 件なら null（点を出さない）。
 *
 * @param {number} n たたんだ中の、点の付いた行の数
 * @returns {?string}
 */
export function foldDotText(n) {
  return n > 0 ? `たたんだ中に、離れてる間に変わった行が ${n} 件あります` : null;
}

/**
 * 初めの状態（記録が無い・壊れていた）。
 * @returns {object}
 */
export function emptyAwayState() {
  return {
    present: false,
    returning: null,
    seenAt: null,
    yours: new Set(),
    ended: new Set(),
    dots: new Map(),
    banner: null,
  };
}

/** @param {unknown} id @returns {boolean} 覚えてよい id か */
function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= AWAY_ID_MAX;
}

/** @param {unknown} v @returns {boolean} 時刻として読める数か */
function isTime(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/** @param {unknown} v @returns {boolean} 素のオブジェクトか（配列と null を除く） */
function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * その状態が点の何に当たるか。止まった（「あなたの番」）・終わった・どちらでもない。
 *
 * @param {unknown} state 行の state
 * @returns {'stop'|'end'|null}
 */
function kindOfState(state) {
  if (YOURS_STATES.has(state)) return 'stop';
  if (DONE_STATES.has(state)) return 'end';
  return null;
}

/**
 * その行が点の何に当たるか。`kindOfState` に、止まっている裏づけの要る状態（`REQUIRE_BY_STATUS`）の
 * 見分けを足したもの。裏づけの無い承認待ちは「どちらでもない」（動いている行と同じ扱い）。
 * **前に見た形・点を付けるか・点を残すかは、どれもこれを通す**（片方だけ通すと、仮の承認待ちが
 * 前に見た形には入らないのに点は残る、のような食い違いが起きる）。
 *
 * @param {object} row 一覧の行
 * @returns {'stop'|'end'|null}
 */
function kindOf(row) {
  const kind = kindOfState(row?.state);
  if (kind === 'stop' && REQUIRE_BY_STATUS.has(row.state) && row.byStatus !== true) return null;
  return kind;
}

/**
 * 届いた行のうち、id として覚えられるものだけ（同じ id は最初の1行）。壊れた行で落ちない。
 *
 * @param {unknown} rows
 * @returns {object[]}
 */
function listOf(rows) {
  const out = [];
  const ids = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !validId(r.sessionId) || ids.has(r.sessionId)) continue;
    ids.add(r.sessionId);
    out.push(r);
  }
  return out;
}

/**
 * 「前に見た形」。いまの行のうち「あなたの番」の id と終わった id。どちらも上限まで。
 *
 * @param {object[]} list `listOf` を通した行
 * @returns {{yours: Set<string>, ended: Set<string>}}
 */
function snapshot(list) {
  const yours = new Set();
  const ended = new Set();
  for (const r of list) {
    const kind = kindOf(r);
    if (kind === 'stop' && yours.size < AWAY_MAX_IDS) yours.add(r.sessionId);
    else if (kind === 'end' && ended.size < AWAY_MAX_IDS) ended.add(r.sessionId);
  }
  return { yours, ended };
}

/**
 * 点を差し替える。**点があって戻った1行は、点が0になったら1行ごと消す**（数が 0・0 の1行を残さない）。
 * 変化なしの1行（changed: false）は点と関係なく残す。
 *
 * @param {object} state
 * @param {Map<string, string>} dots
 * @returns {object}
 */
function withDots(state, dots) {
  const banner = state.banner?.changed && dots.size === 0 ? null : state.banner;
  return { ...state, dots, banner };
}

/**
 * 点のうち、行が一覧から消えたもの・付いたときの状態から動いたもの・裏づけを失ったもの
 * （登録簿の証言が消えて仮の承認待ちに落ちた）を外す。
 * **離れていても外す**（ターミナルで答えた＝あなたはもう見ている）。外した点は戻さない ――
 * 点を付けるのは戻ったときだけなので、あとで同じ状態に戻っても付き直さない。
 *
 * @param {object} state
 * @param {object[]} list 空でない一覧（空の一覧は `observe` が手前で止める）
 * @returns {object}
 */
function prune(state, list) {
  if (state.dots.size === 0) return state;
  const byId = new Map(list.map((r) => [r.sessionId, r]));
  let dots = null;
  for (const [id, at] of state.dots) {
    const row = byId.get(id);
    if (row && row.state === at && kindOf(row) !== null) continue;
    dots ??= new Map(state.dots);
    dots.delete(id);
  }
  return dots ? withDots(state, dots) : state;
}

/**
 * 戻って行が届いた。前に見た形と比べて点を付け、見ている状態にする。
 *
 * - 記録が1度も無い（`seenAt` が null）… 比べる相手が無いので点も1行も出さない（「変化なし」とも言わない）
 * - 5分未満 … 見ていた扱い。点も1行も替えず、前に見た形だけ今の行で上書きする
 * - 5分以上 … 前に見た形に無い「あなたの番」の行に止まった、終わった行に終わったの点を付ける。
 *   **前の点は残す**（開くか確認するまで消さない約束）。1行はこの区間のものに替える
 *
 * @param {object} state
 * @param {object[]} list
 * @param {number} at 戻った時刻
 * @param {number} now いまの時刻（ここから見ている）
 * @returns {object}
 */
function settle(state, list, at, now) {
  const seen = { ...state, present: true, returning: null, seenAt: Math.max(at, now), ...snapshot(list) };
  const left = state.seenAt;
  if (left === null || at - left < AWAY_MS) return seen;
  const dots = new Map(state.dots);
  for (const r of list) {
    const kind = kindOf(r);
    if (kind === 'stop' && !state.yours.has(r.sessionId)) dots.set(r.sessionId, r.state);
    else if (kind === 'end' && !state.ended.has(r.sessionId)) dots.set(r.sessionId, r.state);
  }
  return { ...seen, dots, banner: { from: left, to: at, changed: dots.size > 0 } };
}

/**
 * 見ているはずなのに、最後に見ていた時刻から5分以上空いたか（眠っていた）。
 * 窓を出したまま蓋を閉じると、隠れた・離れたの合図が来ないことがある。そのあいだは時計も行も届かないので、
 * 空きそのものを「離れていた」の証拠にする（殻の時計が見ているあいだ 15 秒ごとに `touch` で時刻を進める）。
 *
 * @param {object} state
 * @param {number} now
 * @returns {boolean}
 */
function slept(state, now) {
  return state.seenAt !== null && now - state.seenAt >= AWAY_MS;
}

/**
 * 行が届いた。
 *
 * - いつでも：一覧から消えた行・状態が動いた行の点を外す
 * - 戻りかけ（`returning`）なら：この行で前に見た形と比べる（`settle`）
 * - 見ているなら：前に見た形を今の行で上書きし、見ていた時刻を進める（5分以上空いていたら比べる）
 * - 離れているなら：前に見た形は上書きしない
 *
 * **空の一覧（行が1本も無い・覚えられる行が無い）は「分からない」として扱う。** サーバーの起動直後などに
 * 行の無い応答が来ることがあり、それで比べると戻りかけが解けて前に見た形が空で上書きされ、
 * 離れてる間の変化が「変わったものはありません」に化けて黙って消える。だから空の一覧では
 * 比べない・前に見た形を上書きしない・点も消さない（消えたとは言えない）。戻りかけなら次の行を待ち、
 * 見ているなら見ていた時刻だけ進める（眠っていたと分かったら戻りかけにして次の行を待つ）。
 *
 * @param {object} state
 * @param {object[]} rows 一覧の行（`sessionId` と `state`、承認待ちは `byStatus` も見る）
 * @param {number} now
 * @returns {object}
 */
export function observe(state, rows, now) {
  const list = listOf(rows);
  if (list.length === 0) {
    if (!state.present) return state;
    if (slept(state, now)) return { ...state, present: false, returning: now };
    return state.seenAt === now ? state : { ...state, seenAt: now };
  }
  const s = prune(state, list);
  if (s.returning !== null) return settle(s, list, s.returning, now);
  if (!s.present) return s;
  if (slept(s, now)) return settle(s, list, now, now);
  return { ...s, seenAt: now, ...snapshot(list) };
}

/**
 * 窓から離れた（隠れた・ほかの窓へ移った・閉じた）。見ていた時刻を止める。
 * 戻りかけで行がまだ届いていなかったら、戻らなかったことにする（前に離れた時刻のまま）。
 * 眠りから覚めてすぐ離れたときは、眠る前に見ていた時刻のまま止める。
 *
 * @param {object} state
 * @param {number} now
 * @returns {object}
 */
export function leave(state, now) {
  if (state.returning !== null) return { ...state, returning: null };
  if (!state.present) return state;
  return { ...state, present: false, seenAt: slept(state, now) ? state.seenAt : now };
}

/**
 * 窓へ戻った。**ここでは比べない。** 戻った時刻だけ控えて、次に届く行で比べる（`observe`）。
 *
 * @param {object} state
 * @param {number} now
 * @returns {object}
 */
export function arrive(state, now) {
  if (state.present || state.returning !== null) return state;
  return { ...state, returning: now };
}

/**
 * 見ているあいだの時計。見ていた時刻を進める。5分以上空いていたら（眠っていた）戻りかけにして、次の行を待つ。
 *
 * @param {object} state
 * @param {number} now
 * @returns {object}
 */
export function touch(state, now) {
  if (!state.present) return state;
  if (slept(state, now)) return { ...state, present: false, returning: now };
  if (state.seenAt === now) return state;
  return { ...state, seenAt: now };
}

/**
 * その行を開いた（詳細を選んだ）。その行の点を消す。
 *
 * @param {object} state
 * @param {string} sessionId
 * @returns {object}
 */
export function openRow(state, sessionId) {
  if (!state.dots.has(sessionId)) return state;
  const dots = new Map(state.dots);
  dots.delete(sessionId);
  return withDots(state, dots);
}

/**
 * 「確認した」。点を全部と、一覧の上の1行を消す。
 *
 * @param {object} state
 * @returns {object}
 */
export function acknowledge(state) {
  if (state.dots.size === 0 && state.banner === null) return state;
  return { ...state, dots: new Map(), banner: null };
}

/**
 * その行の点。無ければ null。
 * **行のいまの状態が、点が付いたときの状態と同じで、いまも点に当たる形のときだけ出す**
 * （一覧が先に描かれても古い点を出さない）。
 *
 * @param {object} state
 * @param {object} row 一覧の行
 * @returns {?{kind: 'stop'|'end', text: string}}
 */
export function dotOf(state, row) {
  const id = row?.sessionId;
  if (!validId(id)) return null;
  const at = state.dots.get(id);
  if (at === undefined || at !== row.state) return null;
  const kind = kindOf(row);
  return kind ? { kind, text: DOT_TEXT[kind] } : null;
}

/** @param {Date} a @param {Date} b @returns {boolean} 地方時で同じ日か */
function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * 離れていた長さの言い方。`away` を頭に付けるのは、`today-md.js` の `spanText`（その日の始まりと終わり）と
 * 名前で取り違えないため（どちらも層0 で、同じ時刻の部品を使う）。
 *
 * 1日未満で日をまたいでいなければ長さ（「35分」「2時間10分」、ちょうどなら「2時間」）。
 * 1日以上か日をまたいだら、離れた日時（「12/17（木）18:30 から」）。長さで「26時間」と言われるより、
 * いつから見ていないかのほうが昨日の続きと結び付く。日付の言い方は `day-text.js` の `dayText`、
 * 時刻（HH:MM・地方時）は `today-md.js` の `hm`（今日のまとめと同じ言い方。2桁そろえを書き写さない）。
 *
 * @param {number} from 離れた時刻
 * @param {number} to 戻った時刻
 * @returns {string}
 */
export function awaySpanText(from, to) {
  const a = new Date(from);
  const ms = Math.max(0, to - from);
  if (ms >= DAY_MS || !sameDay(a, new Date(to))) return `${dayText(a)}${hm(from)} から`;
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}時間${rest}分` : `${h}時間`;
}

/**
 * 1行の吹き出し。いつからいつまで離れていたか（長さの言い方では時刻が分からないので添える）。
 *
 * @param {number} from
 * @param {number} to
 * @returns {string}
 */
function awaySpanTip(from, to) {
  const a = new Date(from);
  const b = new Date(to);
  const end = sameDay(a, b) ? hm(to) : `${dayText(b)}${hm(to)}`;
  return `${dayText(a)}${hm(from)} から ${end} まで離れていました`;
}

/**
 * 一覧の上の1行。出さないなら null。
 *
 * - 1行が無い（記録が無い・確認した・まだ5分以上離れていない）… null
 * - 戻ったときに点があった … 「離れてる間（2時間10分）に：止まった 1・終わった 2」。
 *   **数はいま残っている点から数える**（開いて減れば減り、0・0 になったら null）。0 も本当の 0 なので出す
 * - 戻ったときに点が無かった … 「離れてる間（35分）に変わったものはありません」
 *
 * 一覧に出ていない行（「稼働中」だけの表示で隠れた終わった行）の点も数に入れる。
 * そのぶんの件数を `hidden` に、言い方を `note` に返す（点は描けないので、どこにあるかを言う）。
 *
 * @param {object} state
 * @param {object[]} rows 一覧の行（全部。`store.rows`）
 * @param {object[]} [shown] いま一覧に出している行（`visibleRows()`）。省けば rows と同じ
 * @returns {?{text: string, stop: number, end: number, hidden: number, note: ?string, tip: string}}
 *   点の見本を付けるかは `stop + end > 0` で決める（変化なしの1行は 0・0）
 */
export function bannerOf(state, rows, shown = rows) {
  const b = state.banner;
  if (!b) return null;
  const span = awaySpanText(b.from, b.to);
  const tip = awaySpanTip(b.from, b.to);
  if (!b.changed) {
    return { text: `離れてる間（${span}）に変わったものはありません`, stop: 0, end: 0, hidden: 0, note: null, tip };
  }
  const visible = new Set(listOf(shown).map((r) => r.sessionId));
  let stop = 0;
  let end = 0;
  let hidden = 0;
  for (const r of listOf(rows)) {
    const dot = dotOf(state, r);
    if (!dot) continue;
    if (dot.kind === 'stop') stop += 1;
    else end += 1;
    if (!visible.has(r.sessionId)) hidden += 1;
  }
  if (stop + end === 0) return null;
  return {
    text: `離れてる間（${span}）に：止まった ${stop}・終わった ${end}`,
    stop,
    end,
    hidden,
    note: hidden ? `うち ${hidden} 件は「すべて」で見えます` : null,
    tip,
  };
}

/**
 * 保存する文字列。見ているかどうか（`present` / `returning`）は持ち越さない。
 * id はどれも上限（`AWAY_MAX_IDS`）までで、長すぎる id は落とす。
 *
 * @param {object} state
 * @returns {string}
 */
export function serializeAwayState(state) {
  const ids = (set) => [...set].filter(validId).slice(0, AWAY_MAX_IDS);
  return JSON.stringify({
    v: AWAY_VERSION,
    seenAt: state.seenAt,
    yours: ids(state.yours),
    ended: ids(state.ended),
    dots: [...state.dots].filter(([id]) => validId(id)).slice(0, AWAY_MAX_IDS),
    banner: state.banner,
  });
}

/**
 * id の並びを読む。形が違えば null。
 * @param {unknown} a
 * @returns {?Set<string>}
 */
function readIds(a) {
  if (!Array.isArray(a) || a.length > AWAY_MAX_IDS || !a.every(validId)) return null;
  return new Set(a);
}

/**
 * 点の並びを読む。形が違えば null。**知らない状態の点は黙って落とす**
 * （状態の名前が変わった版の保存でも、ほかは読める。残しても行の状態と一致しないので出ない）。
 *
 * @param {unknown} a
 * @returns {?Map<string, string>}
 */
function readDots(a) {
  if (!Array.isArray(a) || a.length > AWAY_MAX_IDS) return null;
  const dots = new Map();
  for (const p of a) {
    if (!Array.isArray(p) || p.length !== 2 || !validId(p[0]) || typeof p[1] !== 'string') return null;
    if (kindOfState(p[1])) dots.set(p[0], p[1]);
  }
  return dots;
}

/**
 * 1行を読む。null は「1行なし」、undefined は「形が違う」。時刻は `clamp` で今を超えないようにする。
 * @param {unknown} b
 * @param {(t: number) => number} clamp
 * @returns {null|undefined|{from: number, to: number, changed: boolean}}
 */
function readBanner(b, clamp) {
  if (b === null) return null;
  if (!isObj(b) || !isTime(b.from) || !isTime(b.to) || b.from > b.to || typeof b.changed !== 'boolean') return undefined;
  return { from: clamp(b.from), to: clamp(b.to), changed: b.changed };
}

/**
 * 保存を読む。**どこか1つでも形が違えば丸ごと捨てて初めからにする**（JSON でない・未知の版・型が違う・
 * 大きすぎる）。落とすのは「前に見た形」だけで、次に開いたときに1行が出ないだけで済む。
 * 読んだ状態は「離れている」から始める（最後に見ていた時刻＝`seenAt` から比べる）。
 *
 * **未来の時刻は今へ丸める**（`seenAt` も1行の時刻も）。時計を戻すと保存の時刻が今より先になり、
 * そのままだと時計が追いつくまで「離れていた長さ」が負になって点も1行も出ず、`shouldWrite` も
 * この窓の記録を「古い」と弾き続ける。丸めても失うのは「離れていた長さ」の正確さだけ。
 * `now` が数でなければ丸めない（純関数のまま、時刻は呼ぶ側が渡す）。
 *
 * @param {unknown} raw `localStorage` の値
 * @param {number} [now] いまの時刻。殻（away-watch.js）は必ず渡す
 * @returns {object}
 */
export function parseAwayState(raw, now) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > AWAY_MAX_CHARS) return emptyAwayState();
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return emptyAwayState();
  }
  if (!isObj(o) || o.v !== AWAY_VERSION) return emptyAwayState();
  if (o.seenAt !== null && !isTime(o.seenAt)) return emptyAwayState();
  const clamp = (t) => (isTime(now) && t > now ? now : t);
  const yours = readIds(o.yours);
  const ended = readIds(o.ended);
  const dots = readDots(o.dots);
  const banner = readBanner(o.banner, clamp);
  if (!yours || !ended || !dots || banner === undefined) return emptyAwayState();
  return { present: false, returning: null, seenAt: o.seenAt === null ? null : clamp(o.seenAt), yours, ended, dots, banner };
}

/**
 * いまの状態で保存を上書きしてよいか。
 *
 * **ほかの窓がもっと新しく書いた記録を、古い記録で上書きしない。** ClaudeDeck を2枚開いていると、
 * 裏で何時間も隠れていた窓を閉じた瞬間（`pagehide`）に、その窓の古い「前に見た形」で書き戻すことになる。
 * そうすると次に開いたとき、見ていたはずの変化にまで点が付く。
 *
 * @param {object} state この窓の状態
 * @param {object} saved いま保存されているもの（`parseAwayState` を通したもの）
 * @returns {boolean}
 */
export function shouldWrite(state, saved) {
  if (saved.seenAt === null) return true;
  return state.seenAt !== null && state.seenAt >= saved.seenAt;
}
