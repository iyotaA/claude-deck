/**
 * ゴール。`%LOCALAPPDATA%\ClaudeDeck\goals.json` の紙1枚。
 *
 * 「何が揃ったら終わりか」を人が書いておき、そのために動いているセッションを紐づける
 * （TAKT の考え方を取り入れる8段の5段目）。
 *
 * **`~/.claude` には書かない。** 書き先は `shared/appdata.mjs` が決める。
 * **紙の名前（goals.json）は凍結**（ルートの CLAUDE.md の凍結の表）。
 *
 * 分け方は `marks/` と同じ。`parseGoals` / `applyGoal` は I/O を持たず、時刻と新しい id も外から受ける
 * （test/goals.test.mjs）。`loadGoals` / `saveGoals` だけがファイルを触る。`shared/` しか import しない。
 *
 * ピンとメモ（marks）と違うところが2つある。
 *
 * - **控えを持たない。** 書く側は毎回 `loadGoals` で読み直してから変える。サーバーが2つ
 *   （常用版と開発中のもの）同じ紙を見ていることがあり、控えで上書きすると相手の書いたぶんが消える
 * - **読めない紙は「空」ではなく「読めない」と返す。** 空として扱うと、次の保存で全部消える
 *
 * **完了条件のチェックは人だけが付ける。** Claude の申告から埋める道を作らない。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appDataFile } from '../shared/appdata.mjs';
import { isPlainObject } from '../shared/objects.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..', '..');

/** 紙の名前。**凍結。** */
export const GOALS_FILE = 'goals.json';

/** 件数と長さの上限。画面へもこの表を配る（画面側に書き写さない） */
export const GOAL_LIMITS = Object.freeze({
  goals: 100,
  title: 100,
  text: 1000,
  criteria: 20,
  criterion: 200,
  sessions: 50,
});

/** セッションの題の控えの長さ。一覧から外れたあとの表示にだけ使うので、黙って切ってよい */
const SESSION_TITLE_MAX = 120;

/** id の形（セッション・ゴール・完了条件で同じ）。**文字かどうかも見る** … 正規表現は数を文字に直して通す */
const isId = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

/** 1行に整える。文字でなければ空 */
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** 改行を残して整える。文字でなければ空 */
const manyLines = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : '');
/** 時刻。数でなければ null */
const timeOf = (v) => (Number.isFinite(v) ? v : null);

/**
 * 紙を読める形にする。**知らない形で落ちない。** 読めない項目は飛ばす。
 *
 * 上限はここでは掛けない。手で書き足されたぶんを読むときに落とすと、次の保存で消えるため
 * （上限で断るのは足すとき＝`applyGoal`）。
 *
 * @param {unknown} file JSON.parse した紙
 * @returns {Array<object>} ゴールの並び（作った順）
 */
export function parseGoals(file) {
  const list = isPlainObject(file) && Array.isArray(file.goals) ? file.goals : [];
  const seen = new Set();
  const linked = new Set();
  const out = [];
  for (const raw of list) {
    if (!isPlainObject(raw) || !isId(raw.id) || seen.has(raw.id)) continue;
    const title = oneLine(raw.title);
    if (!title) continue;
    seen.add(raw.id);
    out.push({
      id: raw.id,
      title,
      purpose: manyLines(raw.purpose),
      outOfScope: manyLines(raw.outOfScope),
      criteria: parseCriteria(raw.criteria),
      sessions: parseSessions(raw.sessions, linked),
      createdAt: timeOf(raw.createdAt),
      updatedAt: timeOf(raw.updatedAt),
      closedAt: timeOf(raw.closedAt),
    });
  }
  return out;
}

/** @param {unknown} v @returns {Array<{id: string, text: string, done: boolean}>} */
function parseCriteria(v) {
  const ids = new Set();
  const out = [];
  for (const c of Array.isArray(v) ? v : []) {
    const text = isPlainObject(c) ? oneLine(c.text) : '';
    if (!text || !isId(c.id) || ids.has(c.id)) continue;
    ids.add(c.id);
    out.push({ id: c.id, text, done: c.done === true });
  }
  return out;
}

/**
 * @param {unknown} v
 * @param {Set<string>} linked ほかのゴールに紐づいているセッション（1セッションにゴールは1つ）
 */
function parseSessions(v, linked) {
  const out = [];
  for (const s of Array.isArray(v) ? v : []) {
    if (!isPlainObject(s) || !isId(s.id) || linked.has(s.id)) continue;
    linked.add(s.id);
    out.push({ id: s.id, title: oneLine(s.title) || null, at: timeOf(s.at) });
  }
  return out;
}

/** 断る。理由は画面にそのまま出る */
const refuse = (reason, status = 400) => ({ ok: false, status, reason });

/**
 * 書く中身（題・目的・やらないこと・完了条件）を確かめる。**キーが無い＝触らない。**
 * 長すぎるものは切らずに断る（黙って切ると、書いた末尾が消えたことに気づけない）。
 *
 * @param {object} body 画面から来た指定
 * @param {Array<object>} before いまの完了条件。id が合うものはチェックを引き継ぐ
 * @returns {{ok: true, patch: object} | {ok: false, status: number, reason: string}}
 */
function readFields(body, before) {
  const patch = {};
  if ('title' in body) {
    patch.title = oneLine(body.title);
    if (!patch.title) return refuse('題を入れてください');
    if (patch.title.length > GOAL_LIMITS.title) return refuse(`題は ${GOAL_LIMITS.title} 字までです`);
  }
  for (const [key, label] of [['purpose', '目的'], ['outOfScope', 'やらないこと']]) {
    if (!(key in body)) continue;
    if (body[key] !== null && typeof body[key] !== 'string') return refuse(`${label}は文字で入れてください`);
    patch[key] = manyLines(body[key]);
    if (patch[key].length > GOAL_LIMITS.text) return refuse(`${label}は ${GOAL_LIMITS.text} 字までです`);
  }
  if ('criteria' in body) {
    if (!Array.isArray(body.criteria)) return refuse('完了条件の形が違います');
    const old = new Map(before.map((c) => [c.id, c]));
    // 新しい id は使った番号の次から。消した番号を使い回すと、別の窓のチェックが違う条件に付く
    let n = Math.max(0, ...before.map((c) => Number(/^c(\d+)$/.exec(c.id)?.[1] ?? 0)));
    patch.criteria = [];
    for (const c of body.criteria) {
      if (!isPlainObject(c)) return refuse('完了条件の形が違います');
      const text = oneLine(c.text);
      if (!text) continue;
      if (text.length > GOAL_LIMITS.criterion) return refuse(`完了条件は1つ ${GOAL_LIMITS.criterion} 字までです`);
      const prev = old.get(c.id);
      old.delete(c.id);
      patch.criteria.push(prev ? { ...prev, text } : { id: `c${n += 1}`, text, done: false });
    }
    if (patch.criteria.length > GOAL_LIMITS.criteria) {
      return refuse(`完了条件は ${GOAL_LIMITS.criteria} 個までです`);
    }
  }
  return { ok: true, patch };
}

/**
 * セッションを1つのゴールへ紐づける（ほかのゴールからは外す）。
 * @param {Array<object>} goals
 * @param {string|null} goalId 入れる先。null なら外すだけ
 * @param {{id: string, title: string|null, at: number}} session
 */
function linkTo(goals, goalId, session) {
  return goals.map((g) => {
    const had = g.sessions.some((s) => s.id === session.id);
    if (g.id === goalId) {
      return had ? g : { ...g, sessions: [...g.sessions, session], updatedAt: session.at };
    }
    if (!had) return g;
    return { ...g, sessions: g.sessions.filter((s) => s.id !== session.id), updatedAt: session.at };
  });
}

/**
 * 1つの操作を当てた新しい並びを返す。**元を変えない。**
 *
 * | op | 指定 | すること |
 * |---|---|---|
 * | `create` | `title` ほか任意の中身・`sessionId` | 作る。`sessionId` があれば一緒に紐づける |
 * | `update` | `id` ＋ 変える中身だけ | 直す。**チェックは変えない** |
 * | `check` | `id` `criterionId` `done` | 完了条件のチェック |
 * | `close` | `id` `closed` | 閉じる・開き直す。条件が残っていても閉じられる |
 * | `delete` | `id` | 消す。**閉じたものだけ** |
 * | `link` | `sessionId` `id`（null で外す） | 紐づける・外す |
 *
 * @param {Array<object>} goals いまの並び
 * @param {unknown} body 画面から来た指定
 * @param {{now: number, newId: string}} ctx 時刻と、作るときに使う id
 * @returns {{ok: true, goals: Array<object>, id: string|null}
 *          | {ok: false, status: number, reason: string}}
 */
export function applyGoal(goals, body, { now, newId }) {
  if (!isPlainObject(body)) return refuse('指定の形が違います');
  const { op } = body;

  let session = null;
  if (op === 'link' || (op === 'create' && body.sessionId !== undefined)) {
    if (!isId(body.sessionId)) {
      return refuse('セッションの指定が不正です');
    }
    const title = oneLine(body.sessionTitle).slice(0, SESSION_TITLE_MAX) || null;
    session = { id: body.sessionId, title, at: now };
  }

  if (op === 'create') {
    if (goals.length >= GOAL_LIMITS.goals) {
      return refuse(`ゴールは ${GOAL_LIMITS.goals} 件までです。閉じたものを消してください`, 409);
    }
    // title のキーを必ず置く。無いまま渡すと「触らない」と読まれて、題の無いゴールができる
    const r = readFields({ ...body, title: body.title }, []);
    if (!r.ok) return r;
    const goal = {
      id: newId, title: '', purpose: '', outOfScope: '', criteria: [], ...r.patch,
      sessions: [], createdAt: now, updatedAt: now, closedAt: null,
    };
    const next = [...goals, goal];
    return { ok: true, goals: session ? linkTo(next, newId, session) : next, id: newId };
  }

  if (op === 'link' && body.id === null) {
    return { ok: true, goals: linkTo(goals, null, session), id: null };
  }

  const goal = goals.find((g) => g.id === body.id);
  if (!goal) return refuse('そのゴールはありません（ほかの窓で消されたかもしれません）', 404);
  /** このゴールだけを差し替える */
  const replace = (patch) => ({
    ok: true,
    goals: goals.map((g) => (g === goal ? { ...g, ...patch, updatedAt: now } : g)),
    id: goal.id,
  });

  if (op === 'update') {
    const r = readFields(body, goal.criteria);
    if (!r.ok) return r;
    if (!Object.keys(r.patch).length) return refuse('変えるものがありません');
    return replace(r.patch);
  }
  if (op === 'check') {
    if (typeof body.done !== 'boolean') return refuse('チェックは true か false で入れてください');
    if (!goal.criteria.some((c) => c.id === body.criterionId)) return refuse('その完了条件はありません', 404);
    return replace({
      criteria: goal.criteria.map((c) => (c.id === body.criterionId ? { ...c, done: body.done } : c)),
    });
  }
  if (op === 'close') {
    if (typeof body.closed !== 'boolean') return refuse('閉じるかどうかは true か false で入れてください');
    return replace({ closedAt: body.closed ? now : null });
  }
  if (op === 'delete') {
    if (goal.closedAt === null) return refuse('消せるのは閉じたゴールだけです', 409);
    return { ok: true, goals: goals.filter((g) => g !== goal), id: null };
  }
  if (op === 'link') {
    if (goal.closedAt !== null) return refuse('閉じたゴールには入れられません', 409);
    if (goal.sessions.length >= GOAL_LIMITS.sessions && !goal.sessions.some((s) => s.id === session.id)) {
      return refuse(`1つのゴールに入れられるセッションは ${GOAL_LIMITS.sessions} 本までです`, 409);
    }
    return { ok: true, goals: linkTo(goals, goal.id, session), id: goal.id };
  }
  return refuse('そのような操作はありません');
}

/**
 * 紙の場所。
 * @param {object} [env] 環境変数
 * @returns {string}
 */
export function goalsPath(env = process.env) {
  return appDataFile(GOALS_FILE, appRoot, env);
}

/**
 * 紙を読む。**投げない。** 無ければ空、読めなければ `error` に理由を入れて返す。
 * `error` があるときに保存してはいけない（読めなかった中身を消すことになる）。
 *
 * @param {object} [env]
 * @returns {{goals: Array<object>, error: string|null}}
 */
export function loadGoals(env = process.env) {
  let text;
  try {
    text = fs.readFileSync(goalsPath(env), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { goals: [], error: null };
    return { goals: [], error: `goals.json を読めませんでした（${err.code ?? err.message}）` };
  }
  try {
    const file = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (isPlainObject(file) && Array.isArray(file.goals)) return { goals: parseGoals(file), error: null };
  } catch { /* 下で同じ断りを返す */ }
  return { goals: [], error: 'goals.json の中身が壊れています。直すか、別の名前に変えてください' };
}

/**
 * 紙を書く。一時ファイル → rename（marks と同じ作法）。失敗は投げる。
 * @param {Array<object>} goals
 * @param {object} [env]
 */
export function saveGoals(goals, env = process.env) {
  const target = goalsPath(env);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ goals }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
}
