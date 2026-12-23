/* まとめ役の窓（`<dialog id="director">`）。層7。
 *
 * 動いているセッションを見渡して「いま何が起きているか」と「どう進めるとよさそうか」を出す。
 * **提案だけ。** ここから許可や返信はしない。題を押すとそのセッションが開くので、決めるのはそこで。
 *
 * 聞くのは押したときの1回（サーバーが claude を1回呼ぶ。枠を使う）。
 * **前に聞いた答えがあれば、開くだけでは聞き直さない。** 何分前の答えかを添えて出し、
 * 聞き直すのは「もう一度聞く」だけ。答えはこの窓が持つだけで、どこにも残さない。
 */
import { el, since } from './util.js';
import { dom } from './dom.js';
import { icon } from './icons.js';
import { store, colorOf } from './store.js';
import { postJson, reasonOf } from './api.js';
import { closeOnBackdrop } from './modal.js';
import { select } from './session.js';
import { openZoom } from './zoom.js';

/** 最後に聞けた答え。まだなら null */
let answer = null;
/** 待っているあいだの時計。聞いていなければ null */
let waiting = null;

/** 窓を開く。答えをまだ持っていなければ聞く */
export function openDirector() {
  if (dom.director.open) return;
  dom.director.showModal();
  if (waiting) return;
  if (answer) render();
  else ask();
}

function say(text, tone = '') {
  dom.directorMsg.textContent = text;
  dom.directorMsg.dataset.tone = tone;
}

/** 1回聞く。待っているあいだに窓を閉じてもよい（開き直すと続きが見える） */
async function ask() {
  if (waiting) return;
  const from = Date.now();
  const line = el('p', 'today-empty');
  const tick = () => { line.textContent = `見て回っています… ${Math.floor((Date.now() - from) / 1000)}秒`; };
  tick();
  waiting = setInterval(tick, 1000);
  dom.directorAgain.disabled = true;
  // 秒の数字を毎秒読み上げさせないよう、読み上げは足の一言（role="status"）に1回だけ任せる
  say('まとめ役に聞いています。本数が多いと1分ほどかかります');
  dom.directorBody.replaceChildren(line);
  let failed = null;
  try {
    const { res, data } = await postJson('/api/director');
    if (res.ok && data?.ok) answer = data;
    else failed = reasonOf(data, res);
  } catch (err) {
    failed = err.message;
  }
  clearInterval(waiting);
  waiting = null;
  dom.directorAgain.disabled = false;
  // 聞き直しに失敗しても、前の答えは消さない
  if (answer) render();
  else dom.directorBody.replaceChildren(el('p', 'today-empty', 'まだ答えがありません'));
  if (failed) say(failed, 'bad');
}

/** 題。押すと窓を閉じて、拡大の窓で開く（今日のまとめと同じ） */
function openButton(item) {
  const b = el('button', 'today-title', item.title);
  b.type = 'button';
  b.addEventListener('click', () => {
    dom.director.close();
    select(item.sessionId, 'live');
    openZoom();
  });
  return b;
}

/**
 * いまの様子。**聞いたあとに状態が変わっていたら、そう言う**（古い提案のまま動かないように）。
 * 状態の字は答えに書かせず、聞いた時点の一覧の行から取ったもの
 */
function stateLine(item) {
  const now = store.rows?.find((r) => r.sessionId === item.sessionId) ?? null;
  const p = el('p', 'director-state');
  const dot = el('span', 'director-dot');
  dot.style.background = colorOf(now?.state ?? item.state);
  p.append(dot, document.createTextNode([item.project, item.stateLabel].filter(Boolean).join('・')));
  if (now && now.state !== item.state) {
    p.append(el('b', 'director-moved', `このあと「${now.stateLabel}」に変わりました`));
  }
  return p;
}

/** 1本ぶん */
function entry(item) {
  const li = el('li', 'director-item');
  li.append(openButton(item), stateLine(item), el('p', 'director-what', item.what));
  if (item.suggest) {
    const box = el('div', 'director-suggest');
    box.append(el('span', 'today-k', '提案'), el('p', null, item.suggest));
    if (item.why) box.append(el('p', 'director-why', `理由：${item.why}`));
    li.append(box);
  }
  return li;
}

/** 持っている答えを描く */
function render() {
  const nodes = [el('p', 'director-overview', answer.overview)];
  const ol = el('ol', 'director-list');
  for (const item of answer.items) ol.append(entry(item));
  nodes.push(ol);
  // 切ったこと・落ちたことは黙らない
  if (answer.missing.length) {
    nodes.push(el('p', 'today-note', `答えに出てこなかったセッション：${answer.missing.map((m) => m.title).join('、')}`));
  }
  if (answer.omitted) nodes.push(el('p', 'today-note', `ほか ${answer.omitted} 本は、1回で見る上限を超えたので見ていません`));
  dom.directorBody.replaceChildren(...nodes);
  dom.directorBody.scrollTop = 0;
  const ago = Date.now() - answer.at;
  say(`${ago < 60000 ? 'たったいま' : `${since(ago)}前`}の見立て。AI の提案なので、決める前に中身を確かめてください`);
}

/** 配線。main.js から1回だけ呼ぶ */
export function initDirector() {
  dom.directorOpen.prepend(icon('info', 14));
  dom.directorOpen.addEventListener('click', openDirector);
  dom.directorAgain.addEventListener('click', ask);
  for (const b of [dom.directorClose, dom.directorCloseFoot]) b.addEventListener('click', () => dom.director.close());
  closeOnBackdrop(dom.director);
}
