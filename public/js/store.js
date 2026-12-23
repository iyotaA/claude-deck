/* 画面側の状態と、その置き場所。
 *
 * いま持っている状態（store）と、URL への書き戻し（syncQuery）。
 * 状態を1箇所に集めておくと、どこが何を書き換えているかを追える。
 *
 * **画面の節点（dom）は `dom.js` に分けてある。** 持っているものの性質が違う
 * ―― あちらは起動時に決まって二度と変わらない参照の表、こちらは動くたびに書き換わる状態。
 * この塊が同居していたころ、`store.js` の 24% が節点の索引だった。
 *
 * import してよいのは層0 の2枚（timeline/kinds.js と nav.js）だけ。
 * kinds.js は**直に** import するのが要点で、timeline/index.js 経由にすると
 * index → view → store の循環になって立ち上がらない。
 * nav.js はモードの id の出どころ（下の MODES）。どちらも import ゼロなので循環は起きない。
 */
import { initialHiddenKinds, hideQueryValue } from './timeline/kinds.js';
import { MODE_LIST } from './nav.js';
import { initialInspector, inspQueryValue, INSP_WIDE_QUERY } from './insp-open.js';

/**
 * `localStorage` の鍵。
 *
 * **読む側と書く側が別のファイルに居る。** ここ（層1）が読み、
 * `main.js`（層8）と `detail-panels.js`（層3）が書く。
 * import の向きが無いのに状態を共有しているので、鍵を直書きすると
 * **片方だけ改名した日に黙って既定へ戻る**（エラーも出ない）。
 *
 * ここに無い鍵が2つある。どちらも読み書きが1ファイルの中で完結しているので、
 * そちらはローカルの定数のままにしてある。
 *
 * - `drawer.js` の `LIST_OPEN_KEY`（一覧の開閉）
 * - `update.js` の `SEEN_KEY`（見た更新）
 *
 * 幅（`resize.js`）は `SIDES` の表が鍵ごと持っている。
 *
 * 前の版は配色の選択もここ（鍵の末尾 `.theme`）に覚えていた。配色を暗い1種類に
 * そろえたので、もう読まない。**消しにも行かない** … 残っていても何も起きないので、
 * 消す処理を足すと「誰も読まない鍵のための道具」が1つ増えるだけになる。
 * 上の帯（大きい札）を畳んでいたかの鍵も同じ扱い。帯を外して一覧の頭の枠
 * 「あなたの番」に替えたので、前の版が残した値は読まないし消さない。
 */
export const LS = Object.freeze({
  onlyLive: 'claude-deck.onlyLive',
  newestFirst: 'claude-deck.newestFirst',
  onlyDecisions: 'claude-deck.onlyDecisions',
  // 右の紙を開いていたか（'1' / '0'）。一覧の開閉（drawer.js の claude-deck.listOpen）と同じ扱いで、
  // 人が開け閉めしたときだけ書く。読むのは始めの1回だけ（insp-open.js の initialInspector）
  inspOpen: 'claude-deck.inspOpen',
  // 離れてる間の変化の「前に見たとき」（JSON。形と版は away.js の serializeAwayState / parseAwayState）。
  // 読み書きは away-watch.js の1枚だが、ほかの鍵と並べて1か所で見渡せるようにここに置く。
  // **改名すると前の記録が黙って読まれなくなる**（次に開いたとき1度だけ1行が出ない）
  away: 'claude-deck.away',
});

/**
 * 状態 → 見た目の調子。**色と形はここ1つから引く。**
 *
 * 状態は**色だけでは足りない**。実行中（`--calm`）は無彩色で、終了・不明（`--off`）も
 * 灰色寄りなので、その2つは色の差だけでは見分けにくい。
 * だから状態の点は形でも分ける（`list.css` の `.state[data-s]`）。
 * 色覚の差にも効く。
 *
 * **表を2つ持たない。** 色の表と形の表を並べると、同じ7つの状態を2箇所に書くことになり、
 * 状態を1つ足した日に片方だけ直る。ここが1つなら、足し忘れは
 * `?? 'off'` に落ちて**消えずに済む**（未知の形で落ちない、と同じ扱い）。
 */
export const STATE_TONE = {
  'needs-answer': 'hot',
  'needs-plan-approval': 'hot',
  'needs-approval': 'hot',
  'awaiting-reply': 'warn',
  running: 'calm',
  ended: 'off',
  unknown: 'off',
};

/**
 * その状態の調子を引く。知らない状態は `off`（終了・不明と同じ扱い）。
 *
 * @param {string} state 行の `state`
 * @returns {string} `hot` / `warn` / `calm` / `off`
 */
export function toneOf(state) {
  return STATE_TONE[state] ?? 'off';
}

/**
 * その状態の色を引く。**必ず CSS 変数経由**で返す。
 *
 * 生の色を返す形にすると、色の実体（`tokens.css` の1か所）を直したときに乗らない。
 *
 * @param {string} state 行の `state`
 * @returns {string} `var(--hot)` など
 */
export function colorOf(state) {
  return `var(--${toneOf(state)})`;
}

/*
 * 一覧を区切る見出し（枠「あなたの番」の小見出し・実行中・終了）と、
 * 止まっている状態の集合は `groups.js`（層0 の純関数）に置いてある。
 * どの行をどの束へ置くかの判断ごと Node からテストするため。
 */

/**
 * 状態を並べる順。説明モーダルの凡例と、設定の「鳴らす状態」がこの順で並ぶ。
 * 上から手をつける順（サーバ側の STATE_RANK と同じ考え）。
 *
 * ラベルの日本語はここに持たない。サーバが meta.stateLabels で渡してくる。
 * 状態を1つ増やしたときに、直す場所が state.mjs だけで済むようにするため。
 */
export const SUMMARY_ORDER = [
  'needs-answer',
  'needs-plan-approval',
  'needs-approval',
  'awaiting-reply',
  'running',
  'ended',
];

/**
 * URL で開き方を指定できる。
 *
 *  ?session=<id> … そのセッションを開く（見に戻るときのブックマーク用）。
 *                  一覧に無いもの（24時間より古いもの）も開ける
 *  ?theme=dark|light … 前の版で配色を固定していた指定。いまは読まない。
 *                      配色は暗い1種類だけなので、前の版のブックマークに残っていても
 *                      受けて無視する（画面は暗いまま。URL から消しにも行かない）
 *  ?only=1 … 時系列を「判断だけ」で開く
 *  ?tq=<語> … 時系列の検索語
 *  ?hide=<種類,種類> … 時系列で隠す種類。空で付けると「何も隠さない」になる
 *  ?nolive=1 … 自動更新をつながない
 *  ?mode=archive|usage … 書庫（過去を探す）・数値（横断の集計）で開く
 *  ?mode=board … 監視盤があった版の形。作業台へ送る
 *  ?tab=archive … 書庫が左のペインのタブだった版の形。?mode=archive へ読み替える
 *  ?aq=<語> … 書庫の検索語
 *  ?asort=recent|oldest|size … 書庫の並び順
 *  ?aproj=<置き場所> … 書庫の絞り込み（サーバ側の projectDir。スラッグをそのまま）
 *  ?askill=<スキル名> … 書庫の絞り込み（サーバ側の索引から引く）
 *  ?adays=7|30|90|365 … 書庫の絞り込み（何日ぶんを見るか）
 *  ?dtab=log|agents … 詳細ペインの中央のどのタブを開くか
 *  ?insp=usage|basics … 右の紙をどれで開くか。**覚えた開閉より強い**
 *                       （付けなければ、広い窓は覚えた開閉・狭い窓は閉じた状態。insp-open.js）
 *                       書き戻すのは basics（既定でない紙）を見ているときだけ（inspQueryValue）。
 *                       usage は読むだけ（配ったブックマークのため）
 *                       `?insp=out` だけは中央タブの「成果」へ読み替える
 *                       （成果が右のインスペクタだった版の URL が実在するため。initialDetailTab）
 */
export const query = new URLSearchParams(location.search);

/** 書庫の並び順。サーバ側（view/archive.mjs の SORTS）と同じ語を使う */
export const ARCHIVE_SORTS = new Set(['recent', 'oldest', 'size']);

/**
 * 書庫の期間の刻み。**画面に置いた <option> と同じ並びにする。**
 *
 * サーバは 1〜3650 日を受けるので、増やすのはこことフォームの2箇所だけで済む。
 * 集合で持つのは MODES と同じ理由（知らない値が黙って通らないように）。
 */
export const ARCHIVE_DAYS = new Set(['7', '30', '90', '365']);

/**
 * 数値（横断）の絞り込みの既定。
 *
 * **1箇所に置く。** 起動時の値と、「絞り込みを外す」で戻る先が同じものなので、
 * 2箇所に書くと片方だけ直した日に「外したのに既定へ戻らない」になる。
 * 下の `usageTab` はここを展開して初期値にしている。
 *
 * 書庫の「**絞り込みを外すときは並び順も戻す**」（外したのに大きい順のままだと
 * 外れていないように見える）と同じ話で、あちらは戻す先が `ARCHIVE_SORTS` の
 * 先頭という約束だった。こちらは値が3つあるので表にしてある。
 */
export const USAGE_DEFAULTS = Object.freeze({
  limit: 30,
  /** 期間（日）。null は「絞らない」。0 は作らない */
  days: null,
  /** モデルの絞り込み。null は「すべて」 */
  model: null,
});

/**
 * 画面のモード。知らない値は 'work' に落とす。
 *
 * 見る目的が3つある。「いまの作業」（作業台）・「過去を探す」（書庫）・
 * 「何にトークンを使ったか」（数値）。同居させると同じ画面で場所を取り合うので、
 * モードとして分けている。
 *
 * **監視盤（board）は畳んだ。** 左の一覧とまったく同じ材料を列へ振り分けるだけで、
 * 同じ問いに画面いっぱいを使っていた。列は一覧の状態の見出しが引き継いでいる。
 *
 * 数値がタブではなくモードなのは、**出す中身がセッション1本のものではない**から。
 * 左のペインは「どのセッションを選ぶか」の場所なので、そこに横断の集計を置くと、
 * 選ぶための場所に、選んでいるものと関係のない数字が出ることになる。
 *
 * 集合で持つ。三項演算子で二値に畳むと、3つ目を足した日に
 * 黙って 'work' へ落ちる形になる（実際に3つ目を足した）。
 *
 * **id の出どころは nav.js の MODE_LIST**（レールの並び・名前・数字キーと同じ表）。
 * ここに語を書き写すと、モードを1つ足した日にレールと URL の照合が食い違う
 */
export const MODES = new Set(MODE_LIST.map((m) => m.id));

/**
 * 開くモードを決める。
 *
 * **配ったブックマークを切らない。** 左のペインのタブだった2つを、どちらもここで拾う。
 *
 *  - `?tab=usage` … 数値がタブだった版（0.3.0 で配った）
 *  - `?tab=archive` … 書庫がタブだった版（0.9.1 まで）
 *  - `?mode=board` … 監視盤。**作業台へ送る。** 書庫ではない。
 *    あれは「どれから手をつけるか」の画面で、その役目は左の一覧の状態の見出しが
 *    引き継いでいる。書庫（過去を探す）は問いがまるごと違う
 *
 * `?tab=live` は作業台の既定なので拾わない（既定へ落ちれば済む）。
 */
function initialMode() {
  const m = query.get('mode');
  if (MODES.has(m)) return m;
  const t = query.get('tab');
  if (t === 'usage') return 'usage';
  if (t === 'archive') return 'archive';
  return 'work';
}

/**
 * 数値（横断）の絞り込みを URL から読む。
 *
 * **書いてあるキーだけを返す。** 返した項目が `USAGE_DEFAULTS` の上に重なるので、
 * 指定の無いものは既定のままになる（「絞り込みを外す」の行き先も動かない）。
 *
 * 長くここが無く、説明モーダルが「絞り込みはそのままアドレスに乗ります」と
 * 謳っているのに数値モードだけ乗っていなかった。**この集計を見て、と人に渡せない**
 * のが実害で、`?mode=usage` で開いても既定（30本・期間なし・全モデル）に戻っていた。
 *
 * 知らない値は黙って落とす（サーバ側も範囲外を 400 にせず丸める。それに合わせる）。
 *
 * @returns {object} 重ねる項目だけを持つ
 */
function initialUsage() {
  const out = {};

  const limit = Number(query.get('ulimit'));
  // 上限はサーバ側（USAGE_SCAN_MAX）が 60。ここで超えても向こうが切るが、
  // 画面の <select> に無い数を選択状態にしないよう、こちらでも範囲を見る
  if (Number.isInteger(limit) && limit >= 1 && limit <= 60) out.limit = limit;

  const days = Number(query.get('udays'));
  if (Number.isInteger(days) && days >= 1 && days <= 3650) out.days = days;

  const model = (query.get('umodel') ?? '').trim();
  if (model) out.model = model;

  return out;
}

/**
 * 詳細ペインの中央に出せるもの。知らない値は 'now' に落とす。
 *
 * 以前は11枚のパネルを縦に積んでいた。同時に置きうる情報の塊が多すぎて、
 * いま何を見ればいいのかが分からなくなっていたので、役目で割ってある。
 * 中央は「その作業をするのに要るもの」の3つだけ。残りは右のインスペクタへ寄せた。
 *
 * MODES と同じく集合で持つ。三項演算子で二値に畳むと、増やすたびに
 * 判定と syncQuery の2箇所を直すことになる
 */
export const DETAIL_TABS = new Set(['now', 'log', 'out', 'agents']);

/**
 * 開く中央タブを決める。
 *
 * **既定は「経過」。** 前は「いま」だったが、止まっていないセッションでは
 * あそこは目的と1行（いまあなたの手が要るものはありません）しか出ない。
 * いちばん見たい「どんな流れで・どんな判断で・どんな作業をしたか」が
 * 既定で0クリックの位置に無かった。
 *
 * 止まっているときに待ちが埋もれないよう、答えないと進まないものは
 * タブ帯の直下にどのタブでも出してある（detail.js の renderDetailInner）。
 *
 * `?insp=out` を拾うのは、成果が右のインスペクタだった版の URL が実在するため。
 * **v0.6.0 で配っている**（`git tag --contains bedff48`）ので読み替えを入れる。
 * 以前ここに「段1 はまだ誰にも配っていない」と書いてあったが、それは古くなっていた
 */
function initialDetailTab() {
  const t = query.get('dtab');
  if (DETAIL_TABS.has(t)) return t;
  return query.get('insp') === 'out' ? 'out' : 'log';
}

export const store = {
  rows: [],
  meta: null,
  selected: null,
  /**
   * 選んだ経路。'live' は一覧から、'query' は ?session= から。
   *
   * 一覧から選んだものが一覧から消えたら選択を外すが、?session= で直に開いたものは
   * 一覧に居ないのが正常なので外してはいけない。その区別に使う
   */
  selectedFrom: null,
  /**
   * 押して選んだときの行の控え（書庫・数値のカードと今日のまとめの題から選んだときだけ入る。`select()` の第3引数）。
   *
   * `rows.js` の `rowOf` が、一覧にも書庫の行にも居ないセッションの落とし先に使う。
   * 書庫と数値のカードは拡大の窓で開くが、`renderDetailInner` は詳細が届く前に `headOf` が空だと
   * 拡大を畳む。**並びそのもの（`store.usageTab.data.rows` など）を引きに行かないのは、
   * 引き直しで差し替わるから。** 引き直しの最中（前の並びが薄く出ていて押せる）にカードを押すと、
   * 届いた並びにそのセッションが居ないことがある（本数や期間・モデルで絞り直したとき）。
   *
   * 中身は押した時点の写し。状態の項目（`LIVE_FIELDS`）を持っていてもよい（今日のまとめの行は `alive` を持つ）。
   * 詳細が届いたあとの頭へ状態を上書きするのは一覧の行だけ（`rows.js` の `headOf`）なので、古い値は乗らない。
   * 今日のまとめの行は `logSize` を持たないので、そこから開いたものは詳細を毎回取り直す（目印が不明＝0）。
   * 別のセッションの控えは `rowOf` が id で突き合わせて使わない
   */
  pickedRow: null,
  /** 選んでいるセッションの詳細（/api/sessions/:id の応答） */
  detail: null,
  detailError: null,
  /**
   * detailError がどのセッションのものか。
   *
   * 選び直すと前のエラーは無関係になる。id を持たずに文字列だけ残すと、
   * 次のセッションの読み込み中に前のエラーが出てしまう
   */
  detailErrorFor: null,
  /**
   * 選んでいるセッションの数値（/api/sessions/:id/usage の応答）。
   *
   * 詳細とは別の窓口から来る。詳細の応答に混ぜると、数値を見ない人まで
   * 詳細を開く速度が落ちるため、サーバー側で分けてある
   */
  usage: null,
  usageError: null,
  /** usageError がどのセッションのものか。detailErrorFor と同じ理由で持つ */
  usageErrorFor: null,
  /**
   * 「いつもと比べてどうか」（/api/sessions/:id/usage/baseline の応答）。
   *
   * **これも別の窓口。** 直近24本を全文読むので実測 400〜700ms 掛かり、
   * 上の usage に混ぜると数値そのものの表示が遅くなる。
   * 数値を先に出して、比較は遅れて書き足す。
   *
   * `{id, model, baseline}` をそのまま持つ。id を捨てて baseline だけにしない。
   * 捨てると、別のセッションへ移った直後に前のセッションの差が出る
   */
  usageBaseline: null,
  /** サーバから来た「今」。経過時間はこれを基準に進める */
  now: Date.now(),
  onlyLive: localStorage.getItem(LS.onlyLive) === '1',
  // 時系列は既定で新しい順。切り替えたあと開いても、いま何が起きているかが上に出る
  newestFirst: localStorage.getItem(LS.newestFirst) !== '0',
  onlyDecisions: query.get('only') === '1' || localStorage.getItem(LS.onlyDecisions) === '1',
  /**
   * 時系列をいま何件まで出しているか。
   *
   * 0 は「まだ整えていない」。最初の描画で1画面ぶんに直る。
   * ここに数を書かないのは、窓の大きさ（TL_FIRST / TL_MORE）を時系列側に閉じておくため
   */
  tlShown: 0,
  /**
   * その窓がどのセッションのものか。
   *
   * 窓を先頭に戻すのはセッションを選び直したときだけにする。追記で詳細が入れ替わるたびに
   * 戻すと、動いているセッションでは2秒ごとに「続きを出す」が巻き戻る
   */
  tlShownFor: null,
  /** 時系列の検索語。null は「検索していない」。空文字は作らない */
  tq: (query.get('tq') ?? '').trim() || null,
  /**
   * 時系列で隠している種類（拒否リスト）。
   *
   * ここだけ localStorage を見ない。開き直したら既定（足跡を隠す）に戻す。
   * 理由は timeline/kinds.js の initialHiddenKinds に書いた
   */
  hiddenKinds: initialHiddenKinds(query.get('hide')),
  /**
   * いまのモード。MODES のどれか。
   *
   * tab と同じく localStorage には残さない。監視盤や数値を開いたまま保存すると、
   * 次に開いたときに作業台へ戻る道が「押す」しか無い状態で始まってしまう。
   * 固定したい人は ?mode=archive のようにブックマークする
   */
  mode: initialMode(),
  /**
   * 詳細ペインの中央に出しているタブ。DETAIL_TABS のどれか。
   *
   * localStorage には残さない（tab と同じ理由）。
   * セッションを選び直しても戻さない。見たいものは人ごとに決まっていて、
   * セッションごとに変わるものではないため
   */
  detailTab: initialDetailTab(),
  /**
   * 返信待ちを選んだ瞬間に「いま」へ倒しているか。`{ id, on }` または null。
   *
   * **detailTab とは別に持つ。** 書き換えると URL（?dtab=）と、次に別のセッションを
   * 選んだときの戻り先まで「いま」になる。倒すのは選んだそのセッションのあいだだけ。
   * 決めるのは detail.js の settleAutoNow() の1箇所、外すのは setDetailTab()（自分で押した）
   */
  autoNow: null,
  /**
   * ?dtab= が URL で明示されていたか。開いて最初に選ばれた1本だけは、
   * 返信待ちでも「いま」へ倒さずにこちらを守る（ブックマークした人の意図のほう）。
   * **使い切り。** settleAutoNow() が最初の判断で false に落とす
   */
  dtabPinned: DETAIL_TABS.has(query.get('dtab')),
  /**
   * 右の紙。INSPECTOR_TABS（insp-open.js）のどれか、または null で閉じている。
   *
   * **開閉と「どれを見ているか」を1つの値で持つ。** 2つに分けると
   * 「開いているのにどの紙も選んでいない」という組み合わせが作れてしまい、
   * そこへ落ちたときに空の枠だけが右に残る。
   *
   * 始めの値は insp-open.js の initialInspector が決める（URL → 広い窓なら覚えた開閉 → 閉じる）。
   * 窓の広さを見るのはここの1回だけ（途中で広げ縮めしても開閉は動かさない。理由は insp-open.js）
   */
  inspector: initialInspector({
    insp: query.get('insp'),
    stored: localStorage.getItem(LS.inspOpen),
    wide: matchMedia(INSP_WIDE_QUERY).matches,
  }),
  /** 書庫の状態。rows はサーバの応答そのまま（logSize と mtimeMs を持つ） */
  archive: {
    rows: [],
    total: 0,
    page: 1,
    pages: 1,
    q: (query.get('aq') ?? '').trim() || null,
    sort: ARCHIVE_SORTS.has(query.get('asort')) ? query.get('asort') : 'recent',
    /** 置き場所の絞り込み。サーバ側の projectDir（スラッグ）をそのまま持つ */
    project: (query.get('aproj') ?? '').trim() || null,
    /** 何日ぶんを見るか。知らない値は「絞らない」へ落とす（400 は返さない側に合わせる） */
    days: ARCHIVE_DAYS.has(query.get('adays')) ? query.get('adays') : null,
    /** 使ったスキルの絞り込み。サーバ側の索引から引く */
    skill: (query.get('askill') ?? '').trim() || null,
    /**
     * 中身も探すか。**URL に載せる。**
     *
     * `hasFilter()` はこれを絞り込みとして数えるのに、長く URL に載っていなかった。
     * 深い検索の結果を人に渡しても、相手には浅い検索が走っていた
     */
    deep: query.get('adeep') === '1',
    /** 置き場所の候補。サーバが meta.projects で渡してくる */
    projects: [],
    /** スキルの候補。サーバが meta.skills で渡してくる */
    skills: [],
    /**
     * カードに出す数値。sessionId -> 1本ぶんの集計（取れなければ null）。
     *
     * 一覧（/api/archive）には載らない。**載せられない**ので別の窓口から遅れて引く
     * （一覧は末尾 64KB しか読まないが、集計は先頭から積まないと出せない）。
     * Map なので「まだ引いていない（undefined）」と「引いたが取れなかった（null）」を分けられる
     */
    usage: new Map(),
    /** 索引の様子（meta.skillIndex）。まだ作っている最中かをここで見る */
    skillIndex: null,
    meta: null,
    loading: false,
    error: null,
    /** 1度でも引けたか。「まだ引いていない」と「0件だった」を区別するため */
    loaded: false,
    /** サーバ側がまだ書庫に対応していない（404）。静かに退く */
    unavailable: false,
  },
  /** ゴール（goals.js が書く）。list が null は「まだ引けていない」 */
  goals: { list: null, error: null, limits: null },
  /** まとめ役（director.js が書く）。last は最後の答え、askingSince は聞きはじめた時刻。loaded が偽なら「まだ引けていない」 */
  director: { last: null, askingSince: null, error: null, loaded: false },
  /**
   * 数値タブ（横断集計）の状態。
   *
   * **1本ぶんの store.usage とは別物。** あちらは開いているセッション1本
   * （/api/sessions/:id/usage）で、こちらは複数セッションを跨いだ集計（/api/usage）。
   * 名前が似ているので、片方だけを直して片方を忘れないよう気をつける
   */
  usageTab: {
    /** 応答そのまま。null は「まだ引けていない」 */
    data: null,
    /**
     * モデルの絞り込みの選択肢。
     *
     * **絞り込んでいない応答からだけ拾う。** モデルを指定して引くと
     * 応答の models は1種しか返らないので、そこから作り直すと
     * 「すべて」に戻す以外の選択肢が消えてしまう
     */
    modelOptions: [],
    // 絞り込みの3つは USAGE_DEFAULTS が正。**ここに数を書き写さない**
    // （「絞り込みを外す」の行き先と食い違う）
    ...USAGE_DEFAULTS,
    // URL の指定があればそちらが勝つ。**既定を書き換えるのではなく上から重ねる**ので、
    // 「絞り込みを外す」の行き先（USAGE_DEFAULTS）は動かない
    ...initialUsage(),
    loading: false,
    error: null,
    /** 1度でも引けたか。「まだ引いていない」と「0件だった」を区別するため */
    loaded: false,
    /** サーバ側がまだ横断集計に対応していない（404）。静かに退く */
    unavailable: false,
  },
  /**
   * 更新の状態（/api/update の応答）。null は「まだ引けていない」。
   *
   * 判断はサーバ側（src/update/state.mjs）で済んでいるので、ここは受け取った形を持つだけ。
   * 例外は「サーバが古くて窓口ごと無い」（404）ときで、そこだけ update.js が同じ形を組んで入れる。
   * SSE では来ない（毎秒の押し出しに混ぜる値ではない）ので、update.js が自分で引く
   */
  update: null,
  /**
   * この窓が更新の入れ替えを見届けている最中か。update.js が書き、stream.js が読む。
   *
   * 入れ替えのあいだはサーバーが止まるので、SSE が切れるのが正常。そのあいだだけ
   * 上のバーの「切断」を「更新中」に言い換える。紙（update）を直に見ないのは、
   * ランチャが落ちて置き去りになった紙で、本当の切断まで「更新中」と隠さないため
   * （古い紙を採用するかは update.js の adopt が決める）
   */
  updating: false,
};

/**
 * いまの状態を URL に書き戻す。
 *
 * pushState は使わない。検索欄は1文字ごとにここを通るので、履歴が入力の回数だけ積まれ、
 * 戻るボタンが使えなくなる。replaceState なら今のアドレスだけが差し替わる。
 *
 * **モードごとに、その画面に関係するキーだけを書く。**
 *
 *   作業台 … session / only / tq / hide / dtab / insp
 *   書庫   … aq / asort / aproj / askill / adays / adeep
 *   数値   … ulimit / udays / umodel
 *
 * 3つは大枠の画面の分かれ目で、書庫と数値では詳細ペインごと消えている。
 * 見えないものの指定を引きずったアドレスを人に渡さないよう、その場に無いキーは落とす。
 *
 * ほかに mode と、tab を消しに行くだけの行が1つある（書庫が左のペインのタブだった名残）。
 * nolive は「開くときの指定」なので、こちらから書き換えない。
 * 前の版の theme も触らずに残す（読まないだけで、消しに行く理由が無い）
 */
export function syncQuery() {
  const params = new URLSearchParams(location.search);
  const set = (key, value) => {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, value);
  };

  // **作業台のキーは作業台にいるときだけ書く。**
  //
  // 書庫と数値では詳細ペインごと消えている（`archive.css` / `usage-mode.css` が
  // `.detail-pane` を畳む）ので、選んでいるセッションも時系列の絞り込みも
  // 画面のどこにも出ていない。それでも URL に残っていると、
  // **見えないものの指定を引きずったアドレスを渡すことになる。**
  //
  // モードは大枠の画面の分かれ目で、書庫と数値は「1本を読む」画面ではない。
  // 落としても失うものは無い ―― 作業台へ戻れば `store` 側に選択は残っている
  // （URL はそのとき書き直される）。
  const work = store.mode === 'work';

  set('session', work ? store.selected : null);
  set('only', work && store.onlyDecisions ? '1' : null);
  set('tq', work ? store.tq : null);
  // 隠している種類は「既定と同じなら書かない」。空の指定（何も隠さない）は空文字のまま残す。
  // set() は空文字を消してしまうので、ここだけ直に書く。
  // 既定と同じかどうかの判断は timeline/kinds.js 側（既定の中身を知っているのはあちら）
  const hide = work ? hideQueryValue(store.hiddenKinds) : null;
  if (hide === null) params.delete('hide');
  else params.set('hide', hide);
  // 既定（作業台）のときだけキーを落とす。tab と同じ扱い
  set('mode', store.mode === 'work' ? null : store.mode);
  // 既定（稼働中）のときだけキーを落とす。3値になったので三項では書かない
  // ?tab= はもう書かない。書庫が左のペインのタブだった名残で、いまはモードが正。
  // 読むほう（initialMode）は残してある ―― 配ったブックマークを切らないため
  params.delete('tab');
  set('aq', store.mode === 'archive' ? store.archive.q : null);
  // 既定の並び順はキーを付けない。URL を短く保ち、既定が変わったときに古い指定が残らないため
  set('asort', store.mode === 'archive' && store.archive.sort !== 'recent' ? store.archive.sort : null);
  set('aproj', store.mode === 'archive' ? store.archive.project : null);
  set('askill', store.mode === 'archive' ? store.archive.skill : null);
  set('adays', store.mode === 'archive' ? store.archive.days : null);
  // 「中身も探す」も絞り込みの1つ（`hasFilter()` が数えている）。
  // 既定（浅い）のときはキーを付けない
  set('adeep', store.mode === 'archive' && store.archive.deep ? '1' : null);
  // 数値（横断）の絞り込み3つ。**既定と同じならキーを落とす**（書庫の並び順と同じ扱い）。
  // 出どころは USAGE_DEFAULTS で、ここに数を書き写さない
  const u = store.mode === 'usage' ? store.usageTab : null;
  set('ulimit', u && u.limit !== USAGE_DEFAULTS.limit ? u.limit : null);
  set('udays', u ? u.days : null);
  set('umodel', u ? u.model : null);
  // 既定（経過）のときだけキーを落とす。既定が「いま」から替わったので、
  // これからは ?dtab=now が URL に載る。**これも作業台のときだけ**（上を見よ）
  set('dtab', work && store.detailTab !== 'log' ? store.detailTab : null);
  // 書くのは既定でない紙（診断）を見ているときだけ。既定の紙（数値）と閉じているときは付けない
  // （広い窓では紙が最初から開くので、そのまま書くと ?insp=usage が常に付き、控えた URL が
  // 覚えた開閉より強く効いて「閉じた」を覚えていても開いて始まる。判断は insp-open.js）
  set('insp', work ? inspQueryValue(store.inspector) : null);

  const qs = params.toString();
  const next = qs ? `${location.pathname}?${qs}` : location.pathname;
  // 中身が同じなら書き換えない。一覧の push ごとにここを通るので、無駄な履歴操作を避ける
  if (next === `${location.pathname}${location.search}`) return;
  history.replaceState(null, '', next);
}
