/* 5つ目のモード「まとめ役」。層7。
 *
 * 報告書の形で出す。**上から順に読めば動ける並び**にする。
 *   全体 → 決めてほしいこと（問い・おすすめ・理由）→ 一覧の表 → 1本ずつ（折りたたみ）
 * 区切りは余白と横罫で作り、面を塗るのは「決めてほしいこと」だけ。表のマスは短い一言に収める。
 *
 * **提案だけ。** ここから許可や返信はしない。セッションを開くところまでで、決めるのは開いた先で。
 *
 * 答えは store.director（director.js）から引き、窓口は自分で叩かない。
 * **組み直すのは答えが替わったときだけ。** 一覧は毎秒動くので、そのたびに作り直すと開いた折りたたみが閉じる。
 * 状態の字だけは paintDirector が塗り替える。
 */
import { el } from './util.js';
import { store, colorOf } from './store.js';
import { dom } from './dom.js';
import { select } from './session.js';
import { dayText } from './day-text.js';
import { sentences } from './director-text.js';
import { askDirector } from './director.js';

let onPick = () => {};
/** いま画面に組んである答え。まだなら undefined（null は「答えが無い」を組んである） */
let drawn;
/** これを過ぎたら「いつもより長い」と言う（ミリ秒）。上限の20本でも 55 秒だった（src/director/index.mjs の実測） */
const SLOW_MS = 60000;
/** 待っている秒数を進める時計 */
let clock = null;

/** 1文ごとに行を変えて入れる */
function prose(tag, className, text) {
  const node = el(tag, className);
  sentences(text).forEach((s, i) => node.append(...(i ? [el('br')] : []), document.createTextNode(s)));
  return node;
}

/** 箇条書き。無ければ null */
function bullets(tag, list) {
  if (!list.length) return null;
  const box = el(tag);
  for (const s of list) box.append(prose('li', null, s));
  return box;
}

function button(label, className, onClick) {
  const b = el('button', className, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** 下の「1本ずつ」のその件を開いて、そこへ移る */
function jump(item) {
  const d = dom.director.querySelector(`[data-item="${CSS.escape(item.sessionId)}"]`);
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ block: 'start' });
  d.querySelector('summary').focus({ preventScroll: true });
}

/** 状態の札。中身は paintDirector が入れる */
function stateTag(item) {
  const n = el('span', 'director-state');
  n.dataset.stateOf = item.sessionId;
  n.append(el('span', 'director-dot'), el('span'));
  return n;
}

function section(title, ...nodes) {
  const s = el('section', 'director-sec');
  s.append(el('h2', null, title), ...nodes);
  return s;
}

/** 決めてほしいこと。問い・おすすめ・理由の3つを並べる */
function decisions(items) {
  const ol = el('ol', 'director-ask');
  for (const it of items) {
    const li = el('li');
    li.append(button(it.title, 'director-link', () => jump(it)), prose('p', 'q', it.decide));
    const dl = el('dl');
    if (it.next) dl.append(el('dt', null, 'おすすめ'), prose('dd', null, it.next));
    if (it.why) dl.append(el('dt', null, '理由'), prose('dd', null, it.why));
    li.append(dl);
    ol.append(li);
  }
  return ol;
}

/** 一覧の表。並びは先に手を付けるとよい順 */
function table(items) {
  const t = el('table');
  const head = el('tr');
  for (const [name, cls] of [['順', 'n'], ['セッション'], ['状態'], ['次の一手']]) {
    const th = el('th', cls, name);
    th.scope = 'col';
    head.append(th);
  }
  const body = el('tbody');
  items.forEach((it, i) => {
    const tr = el('tr');
    const name = el('td');
    name.append(button(it.title, 'director-link', () => jump(it)));
    const state = el('td');
    state.append(stateTag(it));
    tr.append(el('td', 'n', i + 1), name, state, el('td', null, it.next || '材料からは分からない'));
    body.append(tr);
  });
  const thead = el('thead');
  thead.append(head);
  t.append(thead, body);
  const scroll = el('div', 'director-scroll');
  scroll.append(t);
  return scroll;
}

/** 1本ぶん。開くと、作業・いまの状況・進め方・理由 */
function detail(it, i) {
  const d = el('details', 'director-item');
  d.dataset.item = it.sessionId;
  // 1つだけ開けて、開いたときの形を見せる
  d.open = i === 0;
  const sum = el('summary');
  sum.append(el('span', 'n', i + 1), el('span', 'name', it.title), stateTag(it));
  const dl = el('dl');
  const add = (name, node) => {
    if (!node) return;
    const dd = el('dd');
    dd.append(node);
    dl.append(el('dt', null, name), dd);
  };
  add('作業', prose('p', null, it.what));
  add('いまの状況', bullets('ul', it.now));
  // 手順が無いときは、次の一手がそのまま進め方
  add('進め方', bullets('ol', it.steps) ?? (it.next && prose('p', null, it.next)));
  add('理由', it.why && prose('p', null, it.why));
  const foot = el('p', 'director-foot');
  foot.append(button('セッションを開く', 'btn', () => {
    select(it.sessionId, 'live');
    onPick();
  }));
  if (it.project) foot.append(el('span', null, it.project));
  d.append(sum, dl, foot);
  return d;
}

/** 答え1つぶんの紙 */
function report(a) {
  const ask = a.items.filter((it) => it.decide);
  const over = el('div', 'director-over');
  for (const s of a.overview) over.append(prose('p', null, s));
  const out = [section('全体', over)];
  if (ask.length) out.push(section(`決めてほしいこと ${ask.length}件`, decisions(ask)));
  out.push(section(`一覧 ${a.items.length}本（先に手を付けるとよい順）`, table(a.items)));
  out.push(section('1本ずつ', ...a.items.map(detail)));
  // 切ったこと・落ちたことは黙らない
  const notes = [];
  if (a.missing?.length) notes.push(`答えに出てこなかったセッション：${a.missing.map((m) => m.title).join('、')}`);
  if (a.omitted) notes.push(`ほか ${a.omitted} 本は、1回で見る上限を超えたので見ていません`);
  notes.push('AI の提案なので、決める前に中身を確かめてください');
  const ul = el('ul', 'director-notes');
  for (const n of notes) ul.append(el('li', null, n));
  out.push(ul);
  return out;
}

/** 字が替わったときだけ入れる（頭の1行は role="status" なので、同じ字を入れ直すと読み直される） */
function put(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/** 待っているあいだの字。毎秒呼ぶ。**節点は作り直さない**（輪の回転が頭からやり直しになって、かくつく） */
function tick() {
  const ms = Math.max(0, Date.now() - store.director.askingSince);
  const slow = ms >= SLOW_MS;
  put(dom.directorTime, `${Math.floor(ms / 1000)}秒`);
  put(dom.directorNote, slow
    ? 'いつもより時間がかかっています。\n2分ほどで答えが無ければ、自動で打ち切ります'
    : '本数が多いと1分ほどかかります。\nほかの画面へ移っても続きます');
  put(dom.directorMsg, slow ? 'いつもより時間がかかっています' : '見て回っています');
}

/** 頭の1行と、待っているあいだの覆い。いつの答えか・待っているか・失敗したか */
function head() {
  const { last, askingSince, error } = store.director;
  const at = last ? new Date(last.at) : null;
  const when = at && `${dayText(at)} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')} の見立て`;
  dom.directorMsg.dataset.tone = !askingSince && error ? 'bad' : '';
  dom.directorAsk.disabled = Boolean(askingSince);
  dom.directorAsk.textContent = last ? 'もう一度聞く' : 'まとめ役に聞く';

  dom.directorBusy.hidden = !askingSince;
  dom.director.classList.toggle('is-waiting', Boolean(askingSince));
  dom.director.setAttribute('aria-busy', String(Boolean(askingSince)));
  if (askingSince) {
    tick();
    clock ??= setInterval(tick, 1000);
  } else {
    clearInterval(clock);
    clock = null;
    put(dom.directorMsg, error ? (when ? `${error}（下は ${when}）` : error) : when ?? '');
  }
}

/** 描く。見えていなければ何もしない（入ったときに showDirector が描く） */
export function renderDirector() {
  if (store.mode !== 'director') return;
  head();
  const { last } = store.director;
  // 同じ答えなら触らない（速報は届くたびに別の物になるので、聞いた時刻で見る）
  if (drawn !== undefined && (drawn?.at ?? null) === (last?.at ?? null)) return;
  drawn = last;
  dom.director.replaceChildren(...(last ? report(last) : [prose('p', 'director-none',
    '動いているセッションを見渡して、決めてほしいことと進め方の提案を1枚にまとめます。聞いたときに1回だけ claude を呼び、そのぶん枠を使います。')]));
  dom.director.scrollTop = 0;
  paintDirector();
}

/** 状態の字を塗り替える。**聞いたあとに変わっていたら、そう言う**（古い提案のまま動かないように） */
export function paintDirector() {
  if (store.mode !== 'director' || !drawn) return;
  const then = new Map(drawn.items.map((it) => [it.sessionId, it]));
  for (const n of dom.director.querySelectorAll('[data-state-of]')) {
    const it = then.get(n.dataset.stateOf);
    const now = store.rows?.find((r) => r.sessionId === it.sessionId);
    const moved = Boolean(now) && now.state !== it.state;
    n.firstChild.style.background = colorOf(now?.state ?? it.state);
    const text = moved ? `${now.stateLabel}（聞いたときは${it.stateLabel}）` : it.stateLabel ?? '';
    if (n.lastChild.textContent !== text) n.lastChild.textContent = text;
    n.classList.toggle('is-moved', moved);
  }
}

/** モードに入ったとき。**聞かない。** 前の答えと、開いていた所・読んでいた位置はそのまま */
export function showDirector() {
  renderDirector();
  paintDirector();
}

/**
 * 配線。main.js から1回だけ呼ぶ。
 * @param {{onPick: () => void}} hooks セッションを押して選んだあとに詳細を見せる口
 */
export function initDirectorTab({ onPick: fn }) {
  onPick = fn;
  dom.directorAsk.addEventListener('click', askDirector);
}
