/* 4つ目のモード「ゴール」。層7。
 *
 * ゴールごとに、題・目的・やらないこと・完了条件のチェック表と、紐づけたセッションのいまの様子を出す。
 * 並びは store.goals（goals.js）、セッションの様子は一覧の行（store.rows）から引く。窓口は自分で叩かない。
 *
 * **鍵が変わったときだけ組み直す**（一覧の listKey と同じ理由。毎回作り直すと、チェックに置いた焦点が消える）。
 * mode.js・zoom.js は import しない。押したあとの見せ方は main.js が差す（usage-tab.js と同じ切り方）。
 */
import { el } from './util.js';
import { icon } from './icons.js';
import { store, colorOf, toneOf } from './store.js';
import { dom } from './dom.js';
import { select } from './session.js';
import { stageTagOf } from './wait-line.js';
import { progressText, splitGoals, linkView } from './goal-view.js';
import { openGoalForm, sendGoal } from './goals.js';

let onPick = () => {};
/** 閉じたほうを見ているか。開くたび進行中から始める（モードと同じで覚えない） */
let showClosed = false;
/** 「消す」を1回押したゴール。もう1回押すと消える */
let confirming = null;
let lastKey = null;

/** ボタン1つ。焦点を拾い直せるよう名前を付ける */
function button(label, name, onClick, className = 'btn') {
  const btn = el('button', className, label);
  btn.type = 'button';
  btn.dataset.refocus = name;
  btn.addEventListener('click', onClick);
  return btn;
}

/** 頼んで、だめなら頭の1行に理由を出す */
async function ask(body) {
  dom.goalsMsg.textContent = '';
  const r = await sendGoal(body);
  if (!r.ok) dom.goalsMsg.textContent = `できませんでした: ${r.reason}`;
  return r.ok;
}

function criteriaList(goal) {
  const ul = el('ul', 'goal-criteria');
  for (const c of goal.criteria) {
    const li = el('li');
    const label = el('label');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = c.done;
    box.dataset.refocus = `goal-check:${goal.id}:${c.id}`;
    box.addEventListener('change', async () => {
      // 断られたら元に戻す（付いたように見えて付いていない、を残さない）
      if (!await ask({ op: 'check', id: goal.id, criterionId: c.id, done: box.checked })) box.checked = c.done;
    });
    label.append(box, el('span', null, c.text));
    li.append(label);
    ul.append(li);
  }
  return ul;
}

function sessionList(goal, links) {
  const ul = el('ul', 'goal-sessions');
  for (const s of links) {
    const li = el('li');
    const btn = button(null, `goal-session:${s.id}`, () => {
      select(s.id, 'archive', s.row ?? { sessionId: s.id, title: s.title });
      onPick();
    }, 'goal-session');
    const top = el('span', 'top');
    if (s.label) {
      const state = el('span', 'state', s.label);
      state.style.setProperty('--state-color', colorOf(s.state));
      state.style.color = colorOf(s.state);
      state.dataset.s = toneOf(s.state);
      top.append(state);
    }
    const stage = stageTagOf(s.row, store.meta?.stageLabels);
    if (stage) {
      const tag = el('span', 'sub', stage.text);
      tag.title = stage.tip ?? '';
      top.append(tag);
    }
    if (s.project) top.append(el('span', 'sub', s.project));
    const title = el('span', 'name', s.title);
    title.title = s.title;
    btn.append(top, title);
    const off = button(null, `goal-off:${s.id}`, () => ask({ op: 'link', id: null, sessionId: s.id }), 'ibtn');
    off.title = 'このゴールから外す';
    off.setAttribute('aria-label', `${s.title} をこのゴールから外す`);
    off.append(icon('x', 14));
    li.append(btn, off);
    ul.append(li);
  }
  return ul;
}

function goalCard(goal, links) {
  const card = el('article', 'goal-card');
  card.dataset.goal = goal.id;
  const head = el('div', 'goal-top');
  const title = el('h2', null, goal.title);
  title.tabIndex = -1;
  head.append(title);
  const p = progressText(goal);
  if (p) {
    const n = el('span', 'goal-progress', p);
    n.setAttribute('aria-label', `完了条件 ${p}`);
    head.append(n);
  }
  const acts = el('div', 'goal-acts');
  const closed = goal.closedAt !== null;
  acts.append(button('直す', `goal-edit:${goal.id}`, () => openGoalForm({ goal })));
  acts.append(button(closed ? '開き直す' : '閉じる', `goal-close:${goal.id}`,
    () => ask({ op: 'close', id: goal.id, closed: !closed })));
  if (closed) {
    const sure = confirming === goal.id;
    acts.append(button(sure ? '本当に消す' : '消す', `goal-del:${goal.id}`, () => {
      if (sure) {
        confirming = null;
        ask({ op: 'delete', id: goal.id });
        return;
      }
      confirming = goal.id;
      renderGoals();
    }));
  }
  head.append(acts);
  card.append(head);

  const body = el('div', 'goal-body');
  const main = el('div', 'goal-main');
  if (goal.purpose) main.append(el('p', 'goal-text', goal.purpose));
  if (goal.criteria.length) main.append(el('h3', null, '完了条件'), criteriaList(goal));
  if (goal.outOfScope) main.append(el('h3', null, 'やらないこと'), el('p', 'goal-text is-out', goal.outOfScope));
  if (!main.childElementCount) main.append(el('p', 'goal-none', '目的と完了条件はまだ書いていません。「直す」から足せます'));
  const side = el('div', 'goal-side');
  side.append(el('h3', null, `セッション ${links.length}`));
  side.append(links.length ? sessionList(goal, links)
    : el('p', 'goal-none', 'まだありません。作業台でセッションを開き、右上の旗の絵から入れます'));
  body.append(main, side);
  card.append(body);
  return card;
}

/** ゴールの画面を描く。見えていなければ何もしない */
export function renderGoals() {
  if (store.mode !== 'goals') return;
  const { list, error } = store.goals;
  const { open, closed } = splitGoals(list);
  const shown = (showClosed ? closed : open)
    .map((goal) => ({ goal, links: goal.sessions.map((s) => linkView(s, store.rows, store.meta !== null)) }));
  const key = JSON.stringify([showClosed, confirming, error, list === null, open.length, closed.length,
    shown.map(({ goal, links }) => [goal, links.map((s) => [s.title, s.label, s.project, s.row?.stage])])]);
  if (key === lastKey) return;
  lastKey = key;

  dom.goalsOpen.textContent = `進行中 ${open.length}`;
  dom.goalsClosed.textContent = `閉じた ${closed.length}`;
  dom.goalsOpen.setAttribute('aria-pressed', String(!showClosed));
  dom.goalsClosed.setAttribute('aria-pressed', String(showClosed));

  const refocus = document.activeElement?.dataset?.refocus ?? null;
  const top = dom.goals.scrollTop;
  const out = [];
  if (error) out.push(el('p', 'goal-error', error));
  if (list === null && !error) out.push(el('p', 'goal-none', '読み込んでいます'));
  if (list !== null && !shown.length && !error) {
    out.push(el('p', 'goal-none', showClosed ? '閉じたゴールはありません'
      : 'ゴールはまだありません。「何が揃ったら終わりか」を書いておくと、そのために動いているセッションを並べて見られます'));
  }
  dom.goals.replaceChildren(...out, ...shown.map(({ goal, links }) => goalCard(goal, links)));
  dom.goals.scrollTop = top;
  if (refocus) document.querySelector(`[data-refocus="${CSS.escape(refocus)}"]`)?.focus({ preventScroll: true });
}

/** 進行中と閉じたを切り替える */
function show(closed) {
  if (showClosed === closed) return;
  showClosed = closed;
  confirming = null;
  dom.goals.scrollTop = 0;
  renderGoals();
}

/** モードに入ったとき。進行中から始める */
export function showGoals() {
  showClosed = false;
  confirming = null;
  dom.goalsMsg.textContent = '';
  lastKey = null;
  renderGoals();
}

/** そのゴールを画面の中へ出す（詳細の頭の1行から来たとき）。モードを移したあとに呼ぶ */
export function revealGoal(id) {
  show(store.goals.list?.find((g) => g.id === id)?.closedAt != null);
  const card = dom.goals.querySelector(`[data-goal="${CSS.escape(id)}"]`);
  card?.scrollIntoView({ block: 'start' });
  card?.querySelector('h2').focus({ preventScroll: true });
}

/**
 * 配線。main.js から1回だけ呼ぶ。
 * @param {{onPick: () => void}} hooks セッションを押して選んだあとに詳細を見せる口
 */
export function initGoalsTab({ onPick: fn }) {
  onPick = fn;
  dom.goalsNew.prepend(icon('plus', 14));
  dom.goalsNew.addEventListener('click', () => openGoalForm());
  dom.goalsOpen.addEventListener('click', () => show(false));
  dom.goalsClosed.addEventListener('click', () => show(true));
}
