/* 次のセッションへ引き継ぐ窓。層3（ゴールの控え・層2 を見る）。
 *
 * 役割ごとの下書きを入れておき、読んで直してから「指示をコピー」か「この画面で起こす」。
 * **勝手には進めない。** 押すのはいつも人で、AI も呼ばない（下書きはログから組むだけ）。
 *
 * どの役割を勧めるか・何を書くかは handoff-text.js（層0）。
 * 起こしたあとに詳細へ移る口は initHandoff({ onOpen }) で差す（session.js はこちらより下流）。
 */
import { el } from './util.js';
import { dom } from './dom.js';
import { icon } from './icons.js';
import { getJson, postJson, reasonOf } from './api.js';
import { goalFor, sendGoal } from './goals.js';
import { BLANK, OFFER_TEXT, ROLES, buildDraft, offerOf, roleOf } from './handoff-text.js';

let onOpen = () => {};

/** 開いている窓の中身。開くたびに作り直す（遅れて着いた返事は、これが替わっていたら捨てる） */
let win = null;
/** 開く前に焦点があったボタンの名前（data-refocus）。閉じるまでに頭が組み直されて節点が替わるため */
let back = null;

function say(text, tone = '') {
  dom.handoffMsg.textContent = text;
  dom.handoffMsg.dataset.tone = text ? tone : '';
}

/** 比べられる形にする（ドライブの大小と末尾の区切りをそろえる） */
const samePath = (a, b) => [a, b].map((p) => p.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase())
  .every((p, _, all) => p === all[0]);

/** この画面から起こせない理由。無ければ null */
function blockReason() {
  const { from, options, optionsError } = win;
  if (optionsError) return `この画面からは起こせません（${optionsError}）`;
  if (!from || !options) return null;
  if (options.claude?.ok === false) return `claude を起動できません（${options.claude.reason ?? '理由不明'}）`;
  const { active, max } = options.runs ?? {};
  if (Number.isFinite(active) && Number.isFinite(max) && active >= max) return `いま ${active} 本動いていて、これ以上起こせません（${max} 本まで）`;
  if (!from.cwd || !(options.cwds ?? []).some((c) => samePath(c, from.cwd))) {
    return 'このフォルダではこの画面から起こせません（設定の「作業フォルダ」に足すと起こせます）';
  }
  return null;
}

/** 起こすときの権限モード。調べるだけの役割は読むだけで、実装は設定の既定のまま */
const modeOf = () => (roleOf(win.role).plan ? 'plan' : win.options?.defaultMode);

/** 役割・材料・起こせるかが動いたら、窓の見た目を合わせる（指示の欄は触らない） */
function paint() {
  for (const btn of dom.handoffRoles.children) {
    btn.setAttribute('aria-pressed', String(btn.dataset.role === win.role));
  }
  dom.handoffText.disabled = !win.from;
  dom.handoffCopy.disabled = !win.from;
  const blocked = blockReason();
  dom.handoffStart.disabled = win.busy || Boolean(win.started) || !win.from || !win.options || Boolean(blocked);

  const mode = win.options?.modes?.find((m) => m.value === modeOf())?.label ?? modeOf();
  const goal = goalFor(win.sessionId);
  const notes = [
    blocked ?? (roleOf(win.role).plan
      ? 'この画面で起こすと、ファイルを変えないプランモードで動きます。'
      : mode && `この画面で起こすと、設定の既定の権限モード「${mode}」で動きます。`),
    goal && `この画面で起こすと、同じゴール「${goal.title}」に入ります。コピーしたときは、自分で入れてください。`,
    win.from?.masked && '鍵らしい文字は伏せてあります。',
  ].filter(Boolean);
  dom.handoffNotes.replaceChildren(...notes.map((n) => el('p', 'settings-hint', n)));
}

/** その役割の指示を出す。書きかけは役割ごとに取っておく（行き来しても消えない） */
function showRole(id) {
  if (win.from && win.shown) win.texts.set(win.shown, dom.handoffText.value);
  win.role = id;
  if (win.from) {
    dom.handoffText.value = win.texts.get(id) ?? buildDraft(id, win.from, goalFor(win.sessionId));
    dom.handoffText.scrollTop = 0;
    win.shown = id;
  }
  paint();
}

/**
 * 窓を開く。
 *
 * @param {{sessionId: string, title: string|null}} session 前の作業
 * @param {string} [role] 初めに選んでおく役割
 */
export function openHandoff(session, role = 'review') {
  const mine = {
    ...session, role, from: null, options: null, optionsError: null, texts: new Map(),
    shown: null, dirty: false, busy: false, started: null,
  };
  win = mine;
  dom.handoffFor.textContent = session.title ?? session.sessionId;
  dom.handoffText.value = '';
  dom.handoffShow.hidden = true;
  say('下書きを組んでいます…');
  paint();
  back = document.activeElement?.dataset?.refocus ?? null;
  dom.handoff.showModal();

  getJson(`/api/sessions/${encodeURIComponent(session.sessionId)}/handoff`).then((from) => {
    if (win !== mine) return;
    mine.from = from;
    say('');
    showRole(mine.role);
    // 値を入れるとキャレットは末尾に居て、焦点を当てた瞬間にそこまで流れる。頭から読ませる
    dom.handoffText.setSelectionRange(0, 0);
    dom.handoffText.focus();
    dom.handoffText.scrollTop = 0;
  }, (err) => {
    if (win === mine) say(`下書きを組めませんでした（${err.message}）`, 'bad');
  });
  getJson('/api/runs/options').then((o) => { mine.options = o; }, (err) => { mine.optionsError = err.message; })
    .then(() => { if (win === mine) paint(); });
}

async function copy() {
  try {
    await navigator.clipboard.writeText(dom.handoffText.value);
    win.dirty = false;
    say('コピーしました。新しいセッションに貼ってください', 'good');
  } catch {
    dom.handoffText.select();
    say('コピーできませんでした。選んであるので Ctrl+C を押してください', 'bad');
  }
}

async function start() {
  if (dom.handoffStart.disabled) return;
  const prompt = dom.handoffText.value.trim();
  if (!prompt || prompt.includes(BLANK)) {
    say(prompt ? '「調べること」を書いてください' : '指示を書いてください', 'bad');
    dom.handoffText.focus();
    const at = dom.handoffText.value.indexOf(BLANK);
    if (at !== -1) dom.handoffText.setSelectionRange(at, at + BLANK.length);
    return;
  }

  const mine = win;
  const o = mine.options;
  const goal = goalFor(mine.sessionId);
  // 無い項目はキーごと送らない（起こすフォームと同じ作法）
  const body = { cwd: mine.from.cwd, prompt, permissionMode: modeOf() };
  if (o.defaultModel) body.model = o.defaultModel;
  if (o.defaultEffort) body.effort = o.defaultEffort;
  if (Number.isFinite(o.budget?.default)) body.budgetUsd = o.budget.default;

  mine.busy = true;
  paint();
  say('起こしています…');
  let text;
  let tone = 'bad';
  try {
    const { res, data } = await postJson('/api/runs', body);
    if (!res.ok || !data?.ok) {
      text = `起こせませんでした（${reasonOf(data, res)}）`;
    } else {
      mine.started = data.run?.sessionId ?? null;
      mine.dirty = false;
      text = '起こしました';
      tone = 'good';
      if (goal && mine.started) {
        const linked = await sendGoal({ op: 'link', id: goal.id, sessionId: mine.started, sessionTitle: `${roleOf(mine.role).label}：${mine.title ?? ''}` });
        if (!linked.ok) {
          text = `起こしました。ゴールには入れられませんでした（${linked.reason}）`;
          tone = 'bad';
        }
      }
    }
  } catch (err) {
    text = `起こせませんでした（${err.message}）`;
  }
  mine.busy = false;
  if (win !== mine) return;
  say(text, tone);
  dom.handoffShow.hidden = !mine.started;
  paint();
  // 押せなくした瞬間に焦点が落ちているので、次に押すものへ渡す
  (mine.started ? dom.handoffShow : dom.handoffStart).focus();
}

/**
 * 詳細の頭に出すボタン。勧めるものが無ければ null。**塗らない**（塗るのは次の一手だけ）。
 *
 * @param {object} row 一覧の行と同じ形のもの
 * @returns {HTMLElement|null}
 */
export function handoffButton(row) {
  const role = offerOf(row);
  if (!role) return null;
  const btn = el('button', 'btn', OFFER_TEXT[role]);
  btn.type = 'button';
  btn.dataset.refocus = 'handoff';
  btn.title = '次のセッションへの指示を、下書き入りで開きます（押しただけでは何も始まりません）';
  btn.prepend(icon('handoff', 14));
  btn.addEventListener('click', () => openHandoff({ sessionId: row.sessionId, title: row.title ?? row.name ?? null }, role));
  return btn;
}

/**
 * 配線。main.js から1回だけ呼ぶ。
 * @param {{onOpen: (sessionId: string) => void}} hooks
 */
export function initHandoff(hooks) {
  onOpen = hooks.onOpen;
  dom.handoffRoles.replaceChildren(...ROLES.map((r) => {
    const btn = el('button', null, r.label);
    btn.type = 'button';
    btn.dataset.role = r.id;
    btn.addEventListener('click', () => { if (win.role !== r.id) showRole(r.id); });
    return btn;
  }));
  dom.handoffText.addEventListener('input', () => { win.dirty = true; });
  dom.handoffCopy.addEventListener('click', copy);
  dom.handoffStart.addEventListener('click', start);
  dom.handoffShow.addEventListener('click', () => {
    const id = win.started;
    dom.handoff.close();
    onOpen(id);
  });
  dom.handoffX.addEventListener('click', () => dom.handoff.close());
  // 直した指示を Esc の1回で消さない（ゴールを書く窓と同じ。背面を押しても閉じない）
  dom.handoff.addEventListener('cancel', (ev) => {
    if (!win.dirty) return;
    ev.preventDefault();
    win.dirty = false;
    say('書きかけがあります。もう一度 Esc で捨てて閉じます');
  });
  dom.handoff.addEventListener('close', () => {
    const at = document.activeElement;
    if (!back || (at !== document.body && !dom.handoff.contains(at))) return;
    document.querySelector(`[data-refocus="${CSS.escape(back)}"]`)?.focus();
  });
}
