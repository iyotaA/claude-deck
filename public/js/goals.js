/* ゴールの控えと、書く窓・入れる窓。層2。
 *
 * 判断は goal-view.js（層0）、変えるのはサーバー（POST /api/goals）。
 * **画面の側で先に書き換えない**（marks.js と同じ）。応答と速報（`goals`）で届いた並びを丸ごと受け取る。
 *
 * ゴールは一覧の行に載せない（左の一覧には出さないと決めた）ので、控えは store.goals に別に持つ。
 * 描き直しとゴールの画面へ移る口は initGoals({ onChange, onOpen }) で差してもらう
 * （detail.js・goals-tab.js・mode.js はどれもこちらより下流）。
 */
import { el } from './util.js';
import { store } from './store.js';
import { dom } from './dom.js';
import { getJson, postJson, reasonOf } from './api.js';
import { closeOnBackdrop } from './modal.js';
import { icon } from './icons.js';
import { goalOf, progressText, splitGoals } from './goal-view.js';

let changed = () => {};
let open = () => {};

/** 書く窓で直している相手（null は新しく作る）と、作ったときに一緒に入れるセッション */
let editing = null;
let joining = null;
/** 書きかけがあるか。Esc 1回で消さないために見る */
let dirty = false;
/** 入れる窓の相手 */
let picking = null;
/** 窓を開く前に焦点があったボタンの名前（data-refocus）。保存で画面が組み直り、節点が替わるため */
let back = null;

/** 届いた並びを受け取る。形が違えば触らない（古いサーバー・壊れたフレーム） */
export function takeGoals(payload) {
  if (!Array.isArray(payload?.goals)) return;
  store.goals = { list: payload.goals, error: payload.error ?? null, limits: payload.limits ?? null };
  changed();
}

/** 引き直す。取れなければ理由を持ち、前の並びは残す */
export async function loadGoals() {
  try {
    takeGoals(await getJson('/api/goals'));
  } catch (err) {
    store.goals = { ...store.goals, error: `ゴールを取得できません（${err.message}）` };
    changed();
  }
}

/**
 * 1つ変える。**投げない。**
 * @param {object} body POST /api/goals の本文（op ごとの形は src/goals/index.mjs の applyGoal）
 * @returns {Promise<{ok: boolean, id?: string|null, reason?: string}>}
 */
export async function sendGoal(body) {
  try {
    const { res, data } = await postJson('/api/goals', body);
    if (!res.ok || !data?.ok) return { ok: false, reason: reasonOf(data, res) };
    takeGoals(data);
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/** そのセッションのゴール */
export function goalFor(sessionId) {
  return goalOf(store.goals.list, sessionId);
}

/** ゴールの画面でそのゴールを出す */
export function openGoal(id) {
  open(id);
}

function showWin(win) {
  back = document.activeElement?.dataset?.refocus ?? null;
  win.showModal();
}

/** 完了条件の1行。Enter で次の行を足す */
function criterionRow(c = null) {
  const li = el('li');
  const input = el('input', 'settings-text');
  input.type = 'text';
  input.autocomplete = 'off';
  input.value = c?.text ?? '';
  input.placeholder = '例：テストが全部通る';
  input.setAttribute('aria-label', '完了条件');
  if (store.goals.limits) input.maxLength = store.goals.limits.criterion;
  if (c) li.dataset.id = c.id;
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing || ev.ctrlKey || ev.metaKey) return;
    ev.preventDefault();
    if (!li.nextElementSibling) dom.goalCriteria.append(criterionRow());
    li.nextElementSibling.querySelector('input').focus();
  });
  const del = el('button', 'ibtn');
  del.type = 'button';
  del.title = 'この条件を消す';
  del.setAttribute('aria-label', del.title);
  del.append(icon('x', 14));
  del.addEventListener('click', () => {
    const near = li.nextElementSibling ?? li.previousElementSibling;
    li.remove();
    dirty = true;
    (near?.querySelector('input') ?? dom.goalAdd).focus();
  });
  li.append(input, del);
  return li;
}

/**
 * 書く窓を開く。
 * @param {object} [opts]
 * @param {object|null} [opts.goal] 直す相手。無ければ新しく作る
 * @param {{sessionId: string, title: string|null}|null} [opts.session] 作ったときに一緒に入れるセッション
 */
export function openGoalForm({ goal = null, session = null } = {}) {
  editing = goal;
  joining = session;
  dirty = false;
  dom.goalFormTitle.textContent = goal ? 'ゴールを直す' : 'ゴールを作る';
  dom.goalTitle.value = goal?.title ?? '';
  dom.goalPurpose.value = goal?.purpose ?? '';
  dom.goalOut.value = goal?.outOfScope ?? '';
  const { limits } = store.goals;
  if (limits) {
    dom.goalTitle.maxLength = limits.title;
    dom.goalPurpose.maxLength = limits.text;
    dom.goalOut.maxLength = limits.text;
  }
  dom.goalCriteria.replaceChildren(...(goal?.criteria ?? []).map(criterionRow), criterionRow());
  dom.goalJoin.hidden = !session;
  dom.goalJoin.textContent = session ? `「${session.title ?? session.sessionId}」を一緒に入れます` : '';
  dom.goalFormMsg.textContent = '';
  showWin(dom.goalForm);
  dom.goalTitle.focus();
}

async function saveForm() {
  if (dom.goalSave.disabled) return;
  const body = {
    title: dom.goalTitle.value,
    purpose: dom.goalPurpose.value,
    outOfScope: dom.goalOut.value,
    criteria: [...dom.goalCriteria.children].map((li) => ({
      id: li.dataset.id, text: li.querySelector('input').value,
    })),
  };
  dom.goalSave.disabled = true;
  const r = await sendGoal(editing
    ? { op: 'update', id: editing.id, ...body }
    : { op: 'create', ...body, sessionId: joining?.sessionId, sessionTitle: joining?.title });
  dom.goalSave.disabled = false;
  if (!r.ok) {
    dom.goalFormMsg.textContent = `保存できませんでした: ${r.reason}`;
    return;
  }
  dom.goalForm.close();
}

/**
 * どのゴールに入れるかを選ぶ窓を開く。
 * @param {{sessionId: string, title: string|null}} session
 */
export function openGoalPick(session) {
  picking = session;
  dom.goalPickFor.textContent = session.title ?? session.sessionId;
  dom.goalPickMsg.textContent = store.goals.error ?? '';
  const now = goalFor(session.sessionId);
  const goals = splitGoals(store.goals.list).open;
  dom.goalPickList.replaceChildren(...goals.map((g) => {
    const li = el('li');
    const btn = el('button', 'goal-pick-item');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(g === now));
    btn.append(el('span', 'name', g.title));
    const p = progressText(g);
    if (p) btn.append(el('span', 'n', p));
    btn.addEventListener('click', () => (g === now ? dom.goalPick.close() : link(g.id)));
    li.append(btn);
    return li;
  }));
  if (!goals.length) dom.goalPickList.append(el('li', 'goal-none', '進行中のゴールはまだありません'));
  dom.goalPickOff.hidden = !now;
  showWin(dom.goalPick);
}

async function link(id) {
  const r = await sendGoal({ op: 'link', id, sessionId: picking.sessionId, sessionTitle: picking.title });
  if (!r.ok) {
    dom.goalPickMsg.textContent = `できませんでした: ${r.reason}`;
    return;
  }
  dom.goalPick.close();
}

/**
 * 配線。main.js から1回だけ呼ぶ。
 * @param {{onChange: () => void, onOpen: (id: string) => void}} hooks
 */
export function initGoals({ onChange, onOpen }) {
  changed = onChange;
  open = onOpen;
  for (const node of dom.goalForm.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon));
  dom.goalAdd.addEventListener('click', () => {
    dom.goalCriteria.append(criterionRow());
    dom.goalCriteria.lastElementChild.querySelector('input').focus();
  });
  dom.goalSave.addEventListener('click', saveForm);
  dom.goalForm.addEventListener('input', () => { dirty = true; });
  dom.goalForm.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && !ev.isComposing) {
      ev.preventDefault();
      saveForm();
    }
  });
  // 書く量が多い窓なので、背面を押しただけでは閉じない。Esc も書きかけがあれば1回目は断る
  dom.goalForm.addEventListener('cancel', (ev) => {
    if (!dirty) return;
    ev.preventDefault();
    dirty = false;
    dom.goalFormMsg.textContent = '書きかけがあります。もう一度 Esc で捨てて閉じます';
  });
  for (const btn of [dom.goalFormX, dom.goalCancel]) btn.addEventListener('click', () => dom.goalForm.close());

  dom.goalPickX.addEventListener('click', () => dom.goalPick.close());
  dom.goalPickOff.addEventListener('click', () => link(null));
  dom.goalPickNew.addEventListener('click', () => {
    const session = picking;
    dom.goalPick.close();
    openGoalForm({ session });
  });
  closeOnBackdrop(dom.goalPick);

  for (const win of [dom.goalForm, dom.goalPick]) {
    win.addEventListener('close', () => {
      // 組み直しで元のボタンが替わっていると、ブラウザは焦点を戻せない。名前で拾い直す。
      // 閉じた直後は、消えた窓の中のボタンがまだ焦点を持っていることがある（実測）ので、それも迷子と見る
      const at = document.activeElement;
      if (!back || (at !== document.body && !win.contains(at))) return;
      document.querySelector(`[data-refocus="${CSS.escape(back)}"]`)?.focus();
    });
  }
  loadGoals();
}
