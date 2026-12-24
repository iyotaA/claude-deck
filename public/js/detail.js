/* 詳細ペインの組み立て。
 *
 * 層4。パネル1枚ずつの中身は detail-head / detail-wait / detail-panels / agents が持ち、
 * ここは「どのタブに入れるか」と「作り直すかどうか」だけを決める。
 *
 * 以前は11枚のパネルを1本の縦棒に積んでいた。同時に置きうる情報の塊が多すぎて、
 * いま何を見ればいいのかが分からなくなっていたので、役目で割って2箇所に分けてある。
 *
 * 中央（TAB_DEFS）は「その作業をするのに要るもの」。どれか1つが必ず出ている。
 *
 *   いま … 目的 / 返信待ち / この画面から起こした実行 / 続きを起こす
 *   経過 … 文脈の圧縮 / 時系列 / ここまで
 *   成果 … 決めたこと / TODO / 書き換えたファイル
 *   調査 … サブエージェントの記録
 *
 * 流れる箱の並びは タブ帯 → 答えないと進まない待ち（止まっているときだけ・どのタブでも）→
 * 選んだタブの中身。**タブ帯の上には何も置かない**（長さの変わるものを上に置くと帯が上下する）。
 *
 * 右の紙（INSP_DEFS）は「作業しながら横目で見るもの」。広い窓（1281px 以上）では
 * 覚えた開閉で始まり（既定は開く）、狭い窓では閉じて始まる（insp-open.js）。
 * 開く口は頭の「数値」の絵、数値と診断の切り替えは紙の頭。
 *
 *   数値 … 何にトークンを使ったか
 *   診断 … 困ったときに見る値
 *
 * 分けたのは、これを中央に混ぜると数字を見るために作業の手元を隠すことになるため。
 * 右なら中央と同時に見られる。**同時に開くのは1つだけ**にしてあるのは、
 * 並べると元の縦棒に戻るから。
 *
 * **「成果」は右から中央へ戻した。** あれは芯の「どうなったのか」に答えるもので、
 * 横目で見るものではない。レールを1押ししないと見えない場所に置いていたのをやめ、
 * 要約（ここまで）を経過タブの終わりに、詳しくを成果タブに置く。
 *
 * **選んだタブのぶんだけ組む。** 全部組んで CSS で隠す形にはしない。
 * timelinePanel() は必ず Timeline.attach() を呼ぶので、隠した節点を掴んだままになり、
 * 画面に出ていない時系列へ描き続けることになる。
 */
import { el, num } from './util.js';
import { mark } from './perf.js';
import { icon } from './icons.js';
import { store, syncQuery, colorOf, toneOf, LS } from './store.js';
import { INSP_DEFAULT_TAB } from './insp-open.js';
import { dom } from './dom.js';
import { headOf, detailErrorNow } from './rows.js';
import { panel } from './panel.js';
import { detailActions, summaryBlock } from './detail-head.js';
import { setPin, openMemo } from './marks.js';
import { goalFor, openGoal, openGoalPick } from './goals.js';
import { progressText } from './goal-view.js';
import { handoffButton } from './handoff.js';
import { offerOf } from './handoff-text.js';
import { waitingBlock } from './detail-wait.js';
import {
  decisionsPanel, todoPanel, compactionPanel, timelinePanel, filesPanel, basicsPanel,
  outcomeBlock,
} from './detail-panels.js';
import { agentsPanel } from './agents.js';
import { isZoomed, toggleZoom, closeZoom } from './zoom.js';
import { usagePanel } from './usage-panel.js';
import { runFor, runStampFor } from './runs.js';
import { nextStep } from './next-step.js';
import * as RunView from './run-view.js';
import * as RunResume from './run-resume.js';
import * as Timeline from './timeline/index.js';

/**
 * 「いま」のタブに色を付ける状態。
 *
 * **答えないと1行も進まないもの（blocking）はここに無い。** あれはタブ帯の直下に
 * どのタブでも出しているので、どのタブを見ていても本体が見えている。タブに色まで足すと、
 * 同じことを2箇所で言うことになる。
 *
 * 残しているのは返信待ちだけ。あれは「いま」タブの中にあり、放置しても壊れないが、
 * 別のタブを見ているあいだ手が要ることは伝えたい。
 *
 * running（Claude が動いている）には付けない。選んでいるタブの下線が --accent で、
 * 実行中の色（--calm）と同じ青なので、押されているのか色が付いているのか分からなくなる
 */
const NOW_TONE = {
  'awaiting-reply': 'is-warn',
};

/**
 * 中央タブの定義。並びがそのまま画面の並び。id は store.detailTab の値。
 *
 * count はタブの右肩に出す数。**データを直に読む。**
 * パネルの戻り値からは取れない（選んでいないタブのパネルは組まないため）。
 *
 * 0 のときは数を出さない。ほとんどのセッションはサブエージェントを持たないので、
 * すべてのタブに 0 が並ぶだけになる。空かどうかは押したときの1行で言う。
 * そこでなら「まだ読めていない」と「無い」を書き分けられる
 *
 * needsDetail は「会話ログの全文（store.detail）が無いと何も組めない」印。
 * 立っているタブは、読めていなければ既存の取得中・失敗の表示へ倒す
 */
export const TAB_DEFS = [
  { id: 'log', label: '経過', needsDetail: true, count: (c) => c.d?.digest.items.length ?? null },
  // 数はファイルの件数。決めたことと TODO を足した合計にはしない（種類の違う3つを足した数は読めない）。
  // ファイルにしたのは、芯の「どんな作業をしたか」の主指標で、いちばん動く数だから。
  // **空かどうかは数と別に見る**（empty）。ファイルが 0 件でも決めたことや TODO があれば空ではない
  {
    id: 'out', label: '成果', needsDetail: true,
    count: (c) => c.d?.digest.files.length ?? null,
    empty: (c) => c.d ? isOutEmpty(c.d) : null,
  },
  { id: 'now', label: 'いま' },
  { id: 'agents', label: '調査', needsDetail: true, count: (c) => c.d?.subagents?.items?.length ?? null },
];

/**
 * 成果タブに出すものが1つも無いか。fillTab の 'out' が積む3つ（決めたこと・TODO・
 * 書き換えたファイル）と同じ条件で見る。**読めていないとき（d が無い）は呼ばない。**
 * @param {object} d 詳細
 * @returns {boolean}
 */
function isOutEmpty(d) {
  const decided = d.digest.items.some((i) => i.kind === 'answer' || i.kind === 'plan');
  return !decided && !(d.tasks?.items?.length) && !d.digest.files.length;
}

/**
 * いま実際に組むタブ。
 *
 * 既定は「経過」だが、あれは会話ログの全文が要る（needsDetail）。
 * **この画面から起こした直後はログが1行も無い**ので、そのままだと
 * 「ログを読んでいます…」しか出ない。実行の様子（いま）を出すほうが役に立つ。
 *
 * **store.detailTab は書き換えない。** URL に載っている指定と、
 * ログが出たあとの戻り先を保つため。ログが届けば黙って「経過」へ戻る
 *
 * @param {object|null} d 詳細（読めていなければ null）
 * @param {string|null} error 取れなかった理由（あれば失敗の表示へ倒す）
 */
function effectiveTab(d, error) {
  if (autoNowOn()) return TAB_DEFS.find((t) => t.id === 'now');
  const def = TAB_DEFS.find((t) => t.id === store.detailTab) ?? TAB_DEFS[0];
  if (!def.needsDetail || d || error) return def;
  return TAB_DEFS.find((t) => t.id === 'now') ?? def;
}

/**
 * 返信待ちを選んだ瞬間だけ「いま」を出す。その判断を、選んだセッションごとに1回だけ下す。
 *
 * 返信待ちのとき見たいのは「Claude が最後に何を言ったか」で、それは「いま」タブにある。
 * 既定の「経過」のままだと、毎回タブを押し替えることになる。
 *
 * **選んだ瞬間に1回だけ決める。** 状態を毎回見て倒すと、経過を眺めているあいだに
 * Claude が返し終えた瞬間、読んでいた画面が勝手に「いま」へ飛ぶ。
 * 行（状態）がまだ届いていなければ決めずに待つ（?session= で開いた直後は一覧が空のことがある）。
 *
 * 答えないと進まない待ち（blocking）はタブ帯の直下にどのタブでも出ているので、ここでは見ない
 * （止まっても倒さない。経過を読んでいるあいだに止まっても、帯のすぐ下に出るので見落とさない）
 *
 * @param {object|null} row 選んでいるセッションの行
 */
function settleAutoNow(row) {
  if (!store.selected || !row || store.autoNow?.id === store.selected) return;
  // ?dtab= を明示して開いたときは、最初の1回だけ URL の指定のほうを守る。
  // **経路（selectedFrom）では見分けない。** ?session= で開いたものでも一覧に居れば
  // stream.js が 'live' と書くので、そちらで絞ると指定が素通りする（実測で踏んだ）
  const pinned = store.dtabPinned;
  store.dtabPinned = false;
  store.autoNow = { id: store.selected, on: !pinned && row.state === 'awaiting-reply' };
}

/** いま「いま」へ倒しているか。選び直した直後の古い値は id で弾く */
function autoNowOn() {
  return store.autoNow?.id === store.selected && store.autoNow.on;
}

/**
 * 人が見ているつもりのタブ（倒しているあいだは「いま」）。
 *
 * パレットの「いま見ているタブは出さない」に使う。store.detailTab を直に見ると、
 * 倒しているあいだ「経過」が候補から消え、「いま」が候補に出る（逆になる）
 *
 * @returns {string}
 */
export function pickedTab() {
  return autoNowOn() ? 'now' : store.detailTab;
}

/**
 * 右の紙の定義。並びがそのまま紙の頭の切り替え（数値｜診断）の並び。id は store.inspector の値。
 *
 * 形は TAB_DEFS と同じにしてある。中央と右で組み方を変えると、
 * どちらかに足したときにもう片方の作法を思い出せなくなる。
 *
 * label は切り替えの札（短い語）、title は紙の見出し（開いた先で何を見ているのかを言い直す）。
 * **絵は持たない。** 開く口は頭の「数値」の絵1つで、絵は `inspButton` が持つ
 * （前は右のレールに紙ごとの絵があった。レールをやめて、診断の絵は使う所が無くなった）
 */
export const INSP_DEFS = [
  { id: 'usage', label: '数値', title: '何にトークンを使ったか' },
  // **id は basics のまま。** ?insp=basics は v0.6.0 で配っているので、
  // 名前を変えると配ったブックマークが切れる。替えるのは札と見出しだけ。
  // 「状態」から替えたのは、いまの状態そのもの（あなたの番・返信待ち）は
  // 帯とヘッダに出ていて、ここに残るのが困ったときに見る値だから
  { id: 'basics', label: '診断', title: '困ったときに見る値' },
];

/**
 * いま出してよい数値。
 *
 * 選び直した直後は、前のセッションの数値がまだ store に残っている。
 * id を突き合わせないと、別のセッションの数字を数秒のあいだ出し続けることになる
 * （数値は詳細とは別の窓口から、別のタイミングで届く）
 *
 * @returns {object|null}
 */
function usageNow() {
  return store.usage?.id === store.selected ? store.usage : null;
}

/** 数値を取れなかった理由。detailErrorNow と同じく、選んでいるセッションのものだけ返す */
function usageErrorNow() {
  return store.usageErrorFor === store.selected ? store.usageError : null;
}

/**
 * いま出してよい「直近の中央値」。
 *
 * 数値そのものとは別の窓口から、さらに遅れて着く（直近24本を全文読むので実測 400〜700ms）。
 * 着くまでは null で、そのあいだは札に差を書かないだけ。**推測で 0 を書かない。**
 *
 * @returns {object|null}
 */
function baselineNow() {
  return store.usageBaseline?.id === store.selected ? store.usageBaseline.baseline : null;
}

/**
 * 詳細ペインを作り直すかどうかの材料。
 *
 * 一覧の push は2秒ごとに来る。そのたびに作り直すと、開いた <details> と
 * スクロール位置が消える。実際に画面へ出している値が動いたときだけ作り直す。
 *
 * idleMs と lastActivityAt は入れない。refreshTimes() が文字だけ差し替えるので
 * 作り直す必要がなく、しかも毎秒動くので入れると条件そのものが意味を失う
 */
function detailKeyOf() {
  const row = headOf(store.selected);
  const w = row?.waitingFor ?? null;
  return [
    store.selected ?? '',
    detailErrorNow() ?? '',
    // 開いているタブ。混ぜないと、押しても renderDetailIfNeeded() が素通りする
    store.detailTab,
    // 返信待ちで「いま」へ倒しているか（detailTab とは別に持っている）
    autoNowOn() ? 'auto-now' : '',
    // 右のインスペクタ（閉じているときは空文字）。いまは setInspector() が
    // 自分で renderDetail() を呼ぶので無くても動くが、混ぜておかないと
    // 別の経路（Ctrl+K など）から store.inspector を動かしたときに黙って素通りする
    store.inspector ?? '',
    row?.state ?? '',
    row?.stateLabel ?? '',
    row?.stateReason ?? '',
    row?.statusRaw ?? '',
    row?.alive ? '1' : '0',
    row?.pid ?? '',
    row?.contextTokens ?? '',
    // ピンとメモ。頭の ☆ とメモの文に出る。混ぜないと付けても頭が古いまま
    row?.pinned ? 'pin' : '',
    row?.memo ?? '',
    goalStamp(),
    // 引き継ぎを勧めるか。工程が変わっただけでは状態が動かないので、混ぜないとボタンが出ない
    offerOf(row) ?? '',
    // 止まっている操作の種類の札も出すので混ぜる（変わったのに鍵が同じだと古い札が残る）
    w ? `${w.tool ?? ''}${w.detail ?? ''}${w.risk ?? ''}` : '',
    // 数値は詳細より遅れて届く。入れておかないと、届いてもパネルが出ない。
    // contextTokens が既に入っているので、稼働中は元から毎ターン作り直している。
    // ここを足したことで作り直しが増えるわけではない
    usageNow()?.logSize ?? '',
    usageErrorNow() ?? '',
    // 中央値はさらに遅れて着く（別の窓口。直近24本を読むので数値より遅い）。
    // ここへ入れておかないと、着いても鍵が動かず、札に差が書き足されない
    baselineStamp(),
    // 実行の状態。**出来事が増えただけでは動かない値**を runs.js が組んでいる。
    // 速報は1ターンで数百行来るので、それを鍵に混ぜると入力中の caret まで毎回消える。
    // 画面は速報を1件も持たないので、追記の受け持ちはどこにも無い
    runStampFor(store.selected),
  ].join('');
}

/**
 * 中央値のうち、実際に画面へ出している値だけを1本にまとめる。detailKeyOf の材料。
 *
 * 有無だけでは足りない。5分ごとに引き直したときに中身が動いていても鍵が同じままになる。
 * オブジェクトそのものを見比べない（毎回別の参照で届くので、必ず不一致になる）
 *
 * @returns {string}
 */
function baselineStamp() {
  const b = baselineNow();
  if (!b) return '';
  return [b.model, b.sessions, b.ite, b.contextLast, b.hitRate, b.compactCount].join(',');
}

/** 前回 renderDetail() を通したときの材料。detail は参照そのままで見比べる */
let lastDetailRender = { detail: undefined, key: null };

/**
 * 必要なら詳細ペインを作り直す。
 *
 * apply() と loadDetail() は毎秒ここを通る。作り直すかどうかの判断は detailKeyOf() に寄せた
 */
export function renderDetailIfNeeded() {
  if (lastDetailRender.detail === store.detail && lastDetailRender.key === detailKeyOf()) return;
  renderDetail();
}

/**
 * 中央のタブを替える。
 *
 * 画面のタブとパレット（Ctrl+K）が同じ口を通る。
 * 押したあとの後始末（URL の同期・描き直し・巻き戻し）を2箇所に書かないため
 *
 * 語彙の外の id は黙って捨てる。ここは画面の外からも呼ばれるので、
 * 知らない値で落ちない形にしておく
 *
 * @param {string} id TAB_DEFS の id
 */
export function setDetailTab(id) {
  if (!TAB_DEFS.some((t) => t.id === id)) return;
  // 返信待ちで「いま」へ倒しているあいだは、出ているタブと store.detailTab が食い違う。
  // 見えている「いま」を押したなら何もしない（押したことで既定まで「いま」にしない）。
  // 別のタブを押したら倒すのをやめて、このセッションのあいだはそちらを守る。
  // **同じ値の早期 return より前に置く。** 既定が「経過」のまま倒しているとき、
  // 「経過」を押しても store.detailTab が同じなので素通りしてしまう
  if (autoNowOn()) {
    if (id === 'now') return;
    store.autoNow.on = false;
  } else if (store.detailTab === id) {
    return;
  }
  store.detailTab = id;
  syncQuery();
  renderDetail();
  // 前のタブで下まで読んでいた位置が残ると、移った先の途中から始まってしまう
  dom.detail.scrollTop = 0;
}

/**
 * 中央タブの帯。
 *
 * 上に残す（sticky）。詳細は縦に長いので、下まで読んでから別のタブへ移るときに
 * 一番上まで戻らせない
 *
 * @param {{row: object, d: object|null}} ctx タブの数を出すための材料
 */
function tabBar(ctx) {
  const bar = el('nav', 'detail-tabs');
  bar.setAttribute('aria-label', 'このセッションの何を見るか');

  for (const t of TAB_DEFS) {
    const b = el('button', 'detail-tab', t.label);
    b.type = 'button';
    // 作り直したあとに焦点を拾い直すための名前（`renderDetail` が使う）。
    // 付けないと、キーボードでタブを Enter した瞬間に節点が消えて焦点が body へ落ちる
    b.dataset.refocus = `tab:${t.id}`;
    // 押している印は**実際に組んだタブ**に付ける。store.detailTab で付けると、
    // ログ待ちで「いま」へ倒しているあいだ、押されている札と中身が食い違う
    const on = ctx.tab.id === t.id;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    // 「いま」だけは、別のタブを見ているあいだも手が要ることが分かるように色を付ける
    if (t.id === 'now' && NOW_TONE[ctx.row.state]) b.classList.add(NOW_TONE[ctx.row.state]);
    // **0 も「0」と書き、タブを薄くする。** 前は 0 だと数ごと消えていて、
    // 押してみないと空か分からなかった（UI レビューの F7）。
    // 読めていない（null）は数を出さない ―― 0 と「不明」を分ける。
    // 空かどうかは empty があればそちらで決める（成果は数と空が一致しない）
    const n = t.count ? t.count(ctx) : null;
    if (n !== null && n !== undefined) b.append(el('span', 'n', num(n)));
    const empty = t.empty ? t.empty(ctx) : (n === 0);
    // 選んでいるタブは薄くしない（いま見ている場所が沈むと、どこに居るか見失う）
    if (empty === true && !on) b.classList.add('is-empty');
    b.addEventListener('click', () => setDetailTab(t.id));
    bar.append(b);
  }

  // 右端に拡大。判断を求められるものを大きく読むための口。
  // **帯ごと拡大する**ので、拡大したまま経過・調査へも移れる。
  // 押したあとの札の付け替えはここでやらない。zoom.js が組み直しを呼ぶので、
  // Esc・背面・× で閉じたときも同じ経路を通る（押しボタン側で書き換えると
  // そちらの経路で「縮小」のまま残る）
  const on = isZoomed();
  const zoom = el('button', 'detail-zoom', on ? '縮小' : '拡大');
  zoom.type = 'button';
  // 押すと札の文字が「拡大」⇄「縮小」に変わるが、**名前は変えない。**
  // 変えると押した先が見つからず、拡大するたびに焦点が落ちる
  zoom.dataset.refocus = 'zoom';
  zoom.setAttribute('aria-pressed', on ? 'true' : 'false');
  zoom.title = on ? '元の大きさに戻す' : '詳細を大きく開く';
  zoom.addEventListener('click', toggleZoom);
  bar.append(zoom);

  return bar;
}

/**
 * 選んでいるタブの中身を組んで stack へ積む。
 *
 * 空のときに黙って空白にしない。1行だけでも書いておかないと、
 * 押したのに何も起きていないように見える
 *
 * @param {HTMLElement} stack 積む先
 * @param {{row: object, d: object|null}} ctx
 */
function fillTab(stack, ctx) {
  const { row, d } = ctx;
  const add = (node) => { if (node) stack.append(node); };
  const none = (text) => stack.append(el('p', 'tab-none', text));

  switch (ctx.tab.id) {
    case 'log':
      // 圧縮を時系列の上に置く。どこで文脈が切れたかは、時系列の読み方そのものを変える
      add(compactionPanel(d));
      // timelinePanel は必ず節点を返す（Timeline.attach() を呼ぶのはここだけ）
      add(timelinePanel(d));
      // 到達点は時系列の後ろ。並び順に関わらずここへ置く（時刻を持たない累積の集計なので、
      // 時系列のどの位置とも対応しない）。onMore を差すのはここ（層3 から層4 を呼ばせない）
      add(outcomeBlock(d, { onMore: () => setDetailTab('out') }));
      break;

    case 'out': {
      const before = stack.childElementCount;
      add(decisionsPanel(d));
      add(todoPanel(d));
      add(filesPanel(d));
      if (stack.childElementCount === before) none('まだ決めたこと・TODO・書き換えたファイルはありません');
      break;
    }

    case 'agents': {
      const p = agentsPanel(d.subagents, row.sessionId);
      if (p) add(p);
      else none('このセッションはサブエージェントを呼んでいません');
      break;
    }

    default: {
      // 'now'。目的 → 何を待っているか → この画面から起こした実行 → 続きを起こす。
      //
      // **目的（.purpose）は先頭。** 前はタブ帯より上（どのタブでも）に置いていたが、
      // 長さがセッションごと・時刻ごとに違うのでタブ帯が上下していた。
      // 「なぜこの作業をしているか・いまどこまで来たか」は、いま何をするかを決める材料なので
      // 「いま」に置く。読めていない（d が無い）ときは出さない。
      // 題名を渡すのは、同じ文なら見出しを出さないため（題名は頭に出ている）
      if (d) add(summaryBlock(d.summary, titleOf(row)));

      // 待ち以下は if (d) の外。起こした直後はまだ会話ログが1行も無いため
      // （ログが出るまで何も出ないと、押したのに何も起きていないように見える）。
      // **目的を数えてから空を判断する。** 目的は「あなたの手が要るもの」ではない
      const before = stack.childElementCount;
      // 答えないと1行も進まない待ちはタブ帯の直下に出しているので、ここでは出さない。
      // 出すと同じパネルが1画面に2枚並ぶ
      if (row.blocking !== true) add(waitingBlock(row, d));
      add(RunView.runPanel(row.sessionId));
      add(RunResume.resumePanel(row));
      // 止まっているときは「手が要るものはありません」と言わない。帯の直下に
      // 答えないと進まない待ちが出ていて、その下で打ち消すことになる
      if (stack.childElementCount === before && row.blocking !== true) {
        none('いまあなたの手が要るものはありません');
      }
      break;
    }
  }
}

/**
 * 全文（store.detail）が無いと何も組めないタブの倒し方。
 *
 * 中央と右で同じ形にする。片方だけ言い方を変えると、同じ「読めていない」が
 * 場所によって違う顔で出ることになる
 *
 * @param {HTMLElement} stack 積む先
 * @param {string|null} error 取れなかった理由
 */
function fillPending(stack, error) {
  if (!error) {
    stack.append(el('div', 'loading', 'ログを読んでいます…'));
    return;
  }
  const p = panel('詳細を読み込めませんでした');
  p.body.append(el('p', 'note', error));
  stack.append(p.section);
}

/**
 * 右のインスペクタの中身を組んで stack へ積む。
 *
 * 中央の fillTab() と同じ作法（空なら1行だけ書く）。
 * 中身は移す前と同じものを出す（「成果」は中央のタブへ戻したので、ここには無い）
 *
 * @param {HTMLElement} stack 積む先
 * @param {{row: object, d: object|null}} ctx
 */
function fillInsp(stack, ctx) {
  const { row, d } = ctx;
  const add = (node) => { if (node) stack.append(node); };
  const none = (text) => stack.append(el('p', 'tab-none', text));

  switch (store.inspector) {
    case 'basics':
      add(basicsPanel(row, d));
      break;

    default: {
      // 'usage'。詳細（d）が読めていなくても出せる。
      // 別の窓口から来るので、詳細の失敗に巻き込む理由が無い
      const p = usagePanel(usageNow(), d, usageErrorNow(), baselineNow());
      if (p) add(p);
      else if (usageNow()) none('このセッションには数えられる要求がありません');
      else none('数値を読んでいます…');
      break;
    }
  }
}

/**
 * インスペクタの開閉を器へ当てる。
 *
 * hidden で丸ごと外すと grid の列も消える（.deck の列は開閉で2種類ある）。
 * 目印を付けるのは .app 側で、これは .is-list-open と同じ流儀
 *
 * @param {boolean} open 開くなら true
 */
function applyInspOpen(open) {
  dom.insp.hidden = !open;
  dom.app.classList.toggle('is-insp-open', open);
}

/**
 * 紙の頭の切り替え（数値｜診断）の押している印を合わせる。
 *
 * ボタン自体は initInspector() で1回だけ組む。**毎回作り直さない。**
 * 詳細ペインは他の理由でもよく組み直されるので、そのたびに節点を捨てると
 * キーボードで辿っている途中の focus が飛ぶ（紙は詳細ペインの外なので作り直しに巻き込まれない）。
 * **旗を2つ持たない** … 正は store.inspector の1つで、ここはその写し
 */
function syncInspTabs() {
  for (const b of dom.inspTabs.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', store.inspector === b.dataset.insp ? 'true' : 'false');
  }
}

/**
 * 右のインスペクタを組み直す。開いていなければ何もしない。
 *
 * 中央と同じ材料（ctx）で組む。中央だけ差し替えると、セッションを選び直したあとも
 * 右に前のセッションの数字が残る
 *
 * @param {{row: object, d: object|null, error: string|null}} ctx
 */
function renderInspector(ctx) {
  const def = INSP_DEFS.find((t) => t.id === store.inspector);
  if (!def) return;
  dom.inspTitle.textContent = def.title;

  const stack = el('div', 'stack');
  // **INSP_DEFS は needsDetail を持たない。** 右の2つは全文が無くても組める
  // （数値は別の窓口から来る・診断は一覧の行が材料）。
  // 中央タブと形を揃えて `def.needsDetail` を見に行っていたが、
  // 常に undefined で分岐が1つも通っていなかったので外した
  fillInsp(stack, ctx);
  dom.inspBody.append(stack);
}

/** 最後に開いていた紙。頭の「数値」の絵で開き直すときに同じものを出す（覚えるのはこの窓のあいだだけ） */
let lastInsp = store.inspector ?? INSP_DEFAULT_TAB;

/**
 * 右の紙の状態を変える。**人が開け閉めした経路は全部ここを通る**（頭の絵・紙の頭の × と切り替え・
 * パレット）。開閉を `localStorage` に覚えるのもここ1か所（一覧の開閉の `setListOpen` と同じ扱い）。
 * 始めの値（URL・覚えた値・窓の広さ）は通らない ―― あれは復元で、人の操作ではない。
 *
 * @param {string|null} next INSP_DEFS の id。null で閉じる
 */
function applyInspector(next) {
  store.inspector = next;
  if (next) lastInsp = next;
  localStorage.setItem(LS.inspOpen, next ? '1' : '0');
  syncQuery();
  renderDetail();
}

/**
 * 右の紙を指定して開く／閉じる。**同じものを指したら閉じる**（パレットの「右の枠に出す／畳む」）。
 *
 * @param {string|null} id INSP_DEFS の id。null で閉じる
 */
export function setInspector(id) {
  applyInspector(store.inspector === id ? null : id);
}

/**
 * 右の紙を開け閉めする（頭の「数値」の絵）。開くときは最後に見ていた紙を出す。
 *
 * 開く口と閉じる口を兼ねる。狭い窓（860px 以下）の下から出る紙でも同じで、
 * 頭は紙の上に見えたままなので、押した場所でそのまま閉じられる
 */
export function toggleInspector() {
  applyInspector(store.inspector ? null : lastInsp);
}

/**
 * 紙の頭の切り替え（数値｜診断）と × を配線する。起動時に1回だけ呼ぶ。
 *
 * 切り替えの見た目は一覧の頭の「すべて｜稼働中」（`.live-filter`）を借りる。
 * 押せる切り替えなので面と影で浮かせる段（①②で決めたもの）で、**新しい見た目を作らない**。
 * 札の名前は INSP_DEFS から組む（index.html に書き写さない）。
 * 押している側をもう一度押しても何もしない（切り替えで紙を閉じない。閉じる口は × と頭の絵）
 */
export function initInspector() {
  for (const t of INSP_DEFS) {
    const b = el('button', null, t.label);
    b.type = 'button';
    b.dataset.insp = t.id;
    b.title = t.title;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      if (store.inspector !== t.id) applyInspector(t.id);
    });
    dom.inspTabs.append(b);
  }
  // × で閉じたら焦点を頭の「数値」の絵（開く口）へ戻す。× は紙ごと hidden になるので、
  // 何もしないと焦点が body へ落ち、キーボードで開き直すのに頭まで辿り直すことになる
  dom.inspClose.addEventListener('click', () => {
    applyInspector(null);
    document.querySelector('[data-refocus="insp"]')?.focus();
  });
}

/**
 * 中央下の入力欄を、いまの行に合わせる。
 *
 * **中身の節点は run-view.js / run-resume.js が module-level に1つだけ持っている。**
 * 同じものが既に入っていれば触らない。差し替えると打っている途中に caret が飛ぶ。
 * 器を詳細ペイン（`dom.detail`）の中に置いていないのはこのためで、
 * あちらは描き直しのたびに `replaceChildren()` される。
 *
 * 出す順は「続きを起こす」が先。終わった実行にも `RunView` は節点を返す
 * （「この実行はもう終わっています」の死んだ入力欄）ので、後ろに回さないと
 * 押せる「続きを起こす」が押せない欄に隠れる。
 *
 * 入力欄が出たかどうかを返す。頭の次の一手が「塗るか」を決めるのに使う
 * （入力欄には塗った「送る」「続きを起こす」があるので、出ていれば頭は塗らない）。
 *
 * @param {object|null} row 一覧の行と同じ形のもの
 * @returns {boolean} 入力欄を出したか
 */
function syncComposer(row) {
  const node = row
    ? (RunResume.composerFor(row) ?? RunView.composerFor(row.sessionId))
    : null;

  if (dom.composer.firstElementChild !== node) {
    dom.composer.replaceChildren();
    if (node) dom.composer.append(node);
  }
  dom.composer.hidden = !node;
  return Boolean(node);
}

/**
 * 詳細ペインを組み直す。**焦点は名前で拾い直す。**
 *
 * この関数は `dom.detail` を丸ごと作り直すので、中に焦点があると `body` へ落ちる。
 * とくに困るのがタブ帯で、**キーボードでタブを Enter した瞬間に押した札が消える**
 * ―― `setDetailTab()` がここを呼ぶため、押すたびに焦点を失って連続操作ができない。
 *
 * 拾い直しは時系列の絞り込み帯（`timeline/view.js` の `paintPicks`）と同じ作法。
 * 印は `data-refocus` で、**探すのは `document` から**（拡大しているあいだ
 * ペインの節点は `<dialog>` の中へ運ばれていて、`dom.detail` の子ではない）。
 *
 * 中身を組むのは `renderDetailInner`。早期 return が4本あるので、
 * 前後の処理はこちらで包む（各 return の前に書き足す形にすると必ずどれかが漏れる）。
 */
export function renderDetail() {
  const refocus = document.activeElement?.dataset?.refocus ?? null;
  renderDetailInner();
  if (!refocus) return;
  // 消えていれば何もしない（焦点は body のまま）。無理に別の場所へ移さない
  document.querySelector(`[data-refocus="${CSS.escape(refocus)}"]`)?.focus();
}

/** 詳細の題名。一覧の行と同じ順で拾う */
/** 頭に出すゴールのぶんだけの鍵。混ぜないと、入れても頭が古いまま */
function goalStamp() {
  const g = goalFor(store.selected);
  return g ? [g.id, g.title, progressText(g), g.closedAt].join('|') : '';
}

function titleOf(row) {
  return row.title ?? row.name ?? row.sessionId;
}

/**
 * 詳細の頭を組む。**入力欄（.composer）より前に置く。**
 *
 * 前は流れる箱（.detail）の先頭にあり、入力欄はペインの1行目（流れる箱の外）に居たので、
 * 「続きを起こす」欄が題名より上に出ていた。何のセッションかを読む前に書く場所が
 * 目に入る（UI レビューの F5）。入力欄はペインの直下から動かせない
 * （作り直しで打ちかけが消える）ので、頭のほうを流れる箱の外へ出した。
 *
 * 頭は流れないので、**場所を取りすぎないように詰める。**
 *
 * 並びは手本のモックどおり2つの群（画面刷新④）。
 *
 *   左   … 題名（2行で切る。全文は title 属性）と、その下に状態の札・置き場所の札
 *   右上 … ☆・✎・数値・再開コマンドのコピー（ここまで絵だけ）と次の一手、押した結果の一言
 *
 * メモは群の下に1行で切って出す（全文は title 属性）。200字まで入るので、
 * 切らないと頭が数行に伸びてタブ帯が下がる。
 *
 * 押すものを右上へまとめたのは、題名の長さで位置が動かないようにするため
 * （前は ☆・✎ が題名の右、ほかのボタンが状態の行の右で、2か所に割れていた）。
 * 拡大はタブ帯の右端のまま（帯ごと拡大する口なので、帯に置く）。
 *
 * **次の一手の判断はここに書かない。** `next-step.js`（層0）の `nextStep` が決める。
 * 渡す材料は、画面から起こした実行の状態（`runFor`）と、入力欄が出ているか。
 *
 * @param {object|null} row 一覧の行と同じ形のもの
 * @param {boolean} composer 入力欄が出ているか（出ていれば頭は塗らない）
 */
function renderHead(row, composer) {
  dom.detailHead.replaceChildren();
  dom.detailHead.hidden = !row;
  if (!row) return;

  const inner = el('div', 'detail-head-in');
  const top = el('div', 'dh');
  const main = el('div', 'dh-main');
  const title = el('h2', null, titleOf(row));
  title.title = titleOf(row);
  main.append(title);

  const line = el('div', 'detail-sub');
  // stateLabel が無いときに空の .state を出すと、色の点だけが残って意味を持たない
  if (row.stateLabel) {
    const state = el('span', 'state', row.stateLabel);
    state.style.color = colorOf(row.state);
    state.dataset.s = toneOf(row.state);
    // 予算切れだけは点ではなく「$」の印にする。予算切れは返信待ち（awaiting-reply）と同じ位置・
    // 同じ色に並ぶので、印が無いと札の文字を読むまで見分けが付かない。
    // 台帳の状態は overlay / synthRow が row.run に丸ごと写している
    if (row.run?.state === 'budget') state.dataset.mark = 'budget';
    line.append(state);
  }
  // 置き場所の札。**作業フォルダの全文は出さない**（title に入れる）。長いパスが1行を食い、
  // 次の一手と同じ行で取り合っていた。全文は右の紙の「診断」にもある。
  // 押せないので枠も面も持たせない（押せないものに枠と面を持たせない）
  const place = row.project ?? row.cwd;
  if (place) {
    const tag = el('span', 'place');
    tag.append(icon('folder', 13), el('span', null, place));
    tag.title = row.cwd ?? place;
    line.append(tag);
  }
  main.append(line);

  const step = nextStep(row, { runState: runFor(row.sessionId)?.state ?? null, composer });
  const act = el('div', 'detail-actions');
  act.append(pinButton(row), memoButton(row), goalButton(row), inspButton(), ...detailActions(row, step, handoffButton(row)));
  top.append(main, act);
  inner.append(top);

  // どのゴールのためのセッションか。押すとゴールの画面へ（入れ替え・外すは右上の旗）
  const goal = goalFor(row.sessionId);
  if (goal) {
    const btn = el('button', 'detail-goal');
    btn.type = 'button';
    btn.dataset.refocus = 'goal-line';
    btn.title = `ゴールの画面で見る: ${goal.title}`;
    btn.append(el('span', 'k', goal.closedAt === null ? 'ゴール' : 'ゴール（閉じた）'), el('span', 'name', goal.title));
    const p = progressText(goal);
    if (p) btn.append(el('span', 'n', p));
    btn.append(icon('chevron', 12));
    btn.addEventListener('click', () => openGoal(goal.id));
    inner.append(btn);
  }

  // メモは群の下に1行で出す（書くのは ✎ の窓）。全文は title 属性
  if (row.memo) {
    const memo = el('p', 'detail-memo');
    memo.append(el('span', 'k', 'メモ'), document.createTextNode(row.memo));
    memo.title = row.memo;
    inner.append(memo);
  }
  dom.detailHead.append(inner);
}

/**
 * 頭の「数値」の絵。**右の紙を開く口と閉じる口を兼ねる**（`toggleInspector`）。
 *
 * 前は右端のレールに数値と診断の絵が縦に並んでいて、そちらが開く口だった。
 * レールをやめて、開く口はここ1つ、数値と診断の切り替えは紙の頭に置いた（画面刷新④）。
 * 狭い窓（860px 以下）の下から出る紙でも、頭は紙の上に見えたままなので同じ口で足りる。
 *
 * 押している印（aria-pressed）は「紙が開いているか」。`store.inspector` から引く（旗を2つ持たない）。
 * 頭は作り直されるので `data-refocus` を付ける。
 *
 * @returns {HTMLElement}
 */
function inspButton() {
  const on = Boolean(store.inspector);
  const btn = el('button', 'ibtn detail-insp');
  btn.type = 'button';
  btn.dataset.refocus = 'insp';
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? '数値と診断を畳む' : '数値と診断を右に出す';
  btn.setAttribute('aria-label', btn.title);
  // 絵は数値の形（chart）。開く口は1つで、診断もここから開く（紙の頭で切り替える）
  btn.append(icon('chart', 16));
  btn.addEventListener('click', () => toggleInspector());
  return btn;
}

/**
 * ピンの ☆。押すとサーバーに頼み、結果は次の push で戻ってくる（先に塗り替えない）。
 * **作り直しで消えても焦点が戻るよう data-refocus を付ける**（タブ帯と同じ作法）。
 * @param {object} row
 * @returns {HTMLElement}
 */
function pinButton(row) {
  const on = row.pinned === true;
  const btn = el('button', 'ibtn detail-pin');
  btn.type = 'button';
  btn.dataset.refocus = 'pin';
  btn.classList.toggle('is-pinned', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'ピンを外す' : 'ピン留めする（終わっても作業台のいちばん上に残す）';
  btn.setAttribute('aria-label', on ? 'ピンを外す' : 'ピン留めする');
  btn.append(icon('star', 16));
  // 二度押しは旗で止める。**disabled にしない** … 押せなくした瞬間に焦点が body へ落ち、
  // 作り直しの拾い直し（data-refocus）が効かなくなる（実測）
  let busy = false;
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.setAttribute('aria-busy', 'true');
    const r = await setPin(row.sessionId, !on);
    busy = false;
    btn.removeAttribute('aria-busy');
    if (!r.ok) btn.title = `できませんでした: ${r.reason}`;
  });
  return btn;
}

/**
 * メモの ✎。窓を開く（頭は2秒ごとに作り直すので、ここで直接は書かせない）。
 * @param {object} row
 * @returns {HTMLElement}
 */
function memoButton(row) {
  const btn = el('button', 'ibtn detail-memo-btn');
  btn.type = 'button';
  btn.dataset.refocus = 'memo';
  btn.title = row.memo ? 'メモを直す' : 'メモを書く';
  btn.setAttribute('aria-label', btn.title);
  btn.append(icon('pencil', 15));
  btn.addEventListener('click', () => openMemo({ sessionId: row.sessionId, memo: row.memo, title: titleOf(row) }));
  return btn;
}

/**
 * ゴールの旗。どのゴールに入れるかを選ぶ窓を開く。
 * @param {object} row
 * @returns {HTMLElement}
 */
function goalButton(row) {
  const btn = el('button', 'ibtn');
  btn.type = 'button';
  btn.dataset.refocus = 'goal';
  btn.title = goalFor(row.sessionId) ? 'ゴールを替える・外す' : 'ゴールに入れる';
  btn.setAttribute('aria-label', btn.title);
  btn.append(icon('goal', 15));
  btn.addEventListener('click', () => openGoalPick({ sessionId: row.sessionId, title: titleOf(row) }));
  return btn;
}

/** 詳細ペインの中身を組む。焦点の持ち回しは呼び出し元（`renderDetail`）が持つ。 */
function renderDetailInner() {
  const t0 = performance.now();
  // row と呼んでいるのは一覧の行と同じ形のもの。一覧に居なければ詳細から組む
  const row = headOf(store.selected);
  // **鍵（lastDetailRender）を取るより前に決める。** 後に置くと、倒した直後の鍵が
  // 倒す前の値で残り、次の push で同じ中身をもう一度組むことになる
  settleAutoNow(row);
  // 出すものが無いなら拡大を畳む。膜の裏で一覧が触れないまま
  // 「左の一覧から選ぶと…」だけが出る状態を作らない。
  //
  // **DOM を触る前に呼ぶ。** closeZoom() は組み直し（= この関数）を呼び返すので、
  // 下の replaceChildren() より後に置くと、内側の組み立てのあとに
  // 外側がもう一度同じものを足して二重に出る
  if (!row) closeZoom();
  const error = detailErrorNow();
  lastDetailRender = { detail: store.detail, key: detailKeyOf() };
  // 前の取っ手はここで捨てる。作り直したあとの画面に無い節点を掴んだままにしない。
  // 実行パネル（RunView）は器を持たないが、焦点の控えだけは同じ合図で要る
  Timeline.detach();
  RunView.detach();
  RunResume.detach();
  dom.detail.replaceChildren();
  // 入力欄は詳細ペインの外。どのタブでも、取得に失敗していても同じ場所に留める。
  // **頭より先に合わせる。** 入力欄が出るかどうかで、頭の次の一手を塗るかが決まる
  // （画面での位置は頭が1行目・入力欄が2行目。呼ぶ順とは関係ない）
  const composer = syncComposer(row);
  // 頭は入力欄より前（ペインの1行目）。選んでいないあいだは出すものが無いので畳む
  renderHead(row, composer);
  // 右も同じ材料で組み直す。中央だけ差し替えると、選び直したあとも
  // 右に前のセッションの数字が残ったままになる
  dom.inspBody.replaceChildren();
  syncInspTabs();
  // 選ぶ前は出すものが無いので閉じる。store.inspector は残しておいて、
  // 選んだら開いた状態で戻る（URL に ?insp= で渡した指定も保たれる）
  applyInspOpen(Boolean(store.inspector) && Boolean(row));

  // 入口を3つに割る。ひとまとめにすると「選んでいない」「取得中」「取得に失敗した」が
  // すべて同じ空表示になり、存在しない id を開いても何も起きていないように見える
  if (!row) {
    if (!store.selected) {
      dom.detail.append(el('div', 'detail-empty', '左の一覧からセッションを選ぶと、ここに中身が出ます'));
    } else if (error) {
      // **通常の経路と同じ器（.detail）で包む。**
      // 上の余白（1.1rem）と読む幅の上限をあちらが持っているので、
      // 素で置くと上のバーに貼り付いて（実測で隙間 1px）、幅も版面を無視して端まで伸びる。
      //
      // 隣の2つを包まないのは持ちものが違うから。
      // `.detail-empty` は `height: 100%` で中央に寄せる（包むと親の高さが
      // 中身なりになって効かない）。`.loading` は自前で padding: 1.5rem を持つ
      const wrap = el('div', 'detail');
      const p = panel('このセッションは開けませんでした');
      p.body.append(el('p', 'note', error));
      const id = el('p', 'note', 'セッションID ');
      id.append(el('span', 'mono', store.selected));
      p.body.append(id);
      wrap.append(p.section);
      dom.detail.append(wrap);
    } else {
      dom.detail.append(el('div', 'loading', 'ログを読んでいます…'));
    }
    mark('detail', t0);
    return;
  }

  const wrap = el('div', 'detail');
  const d = store.detail?.sessionId === store.selected ? store.detail : null;

  const ctx = { row, d, error, tab: effectiveTab(d, error) };

  // **タブ帯は流れる箱の先頭。上に何も置かない。** 前は目的（.purpose）と
  // 答えないと進まない待ちを帯より上に置いていたので、その長さ（待ちは Markdown で
  // 24rem まで）でタブ帯が上下し、押す位置がセッションごと・時刻ごとに変わっていた。
  // 目的は「いま」タブの先頭へ移した（fillTab）
  wrap.append(tabBar(ctx));

  // **答えないと1行も進まない待ちは、タブ帯の直下に、どのタブでも出す。**
  // 既定のタブは「経過」なので、「いま」タブの中へ入れると止まっていることが
  // タブの向こうに隠れる（倒すのは返信待ちを選んだ最初の1回だけ。settleAutoNow）。
  // 帯の直下なら、どのタブを見ていても帯のすぐ下に出ていて、帯の位置も動かない。
  // 判断は row.blocking だけ（headingOf と同じ出どころ）。「いま」の中では出さない（fillTab）
  if (row.blocking === true) {
    const wait = waitingBlock(row, d);
    if (wait) wrap.append(wait);
  }

  const stack = el('div', 'stack');
  // 全文が無いと何も組めないタブ。既存の取得中・失敗の表示へ倒す
  // （effectiveTab が「いま」へ倒すのは d も error も無いときだけなので、ここは error のとき）
  if (ctx.tab.needsDetail && !d) fillPending(stack, error);
  else fillTab(stack, ctx);

  wrap.append(stack);
  // 右のインスペクタ。開いていなければ何もしない
  renderInspector(ctx);
  // 時系列の中身はここで入れる。まだ document に付いていないので、
  // 120件を組んでもレイアウトの計算は1回で済む。
  // 「経過」以外のタブでは Timeline.attach() を通っていないので、何もしないで帰る
  Timeline.render();
  dom.detail.append(wrap);
  mark('detail', t0);
}
