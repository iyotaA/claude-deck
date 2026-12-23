/* ゴールの「何を出すか」の判断。層0。import ゼロの純関数なので Node からテストできる
 * （test/goal-view.test.mjs）。描くのは goals.js（窓）・goals-tab.js（ゴールの画面）・detail.js（頭の1行）。
 */

/**
 * そのセッションが入っているゴール。1セッションにゴールは1つ（サーバーが守る）。
 * @param {Array<object>|null} goals まだ引けていなければ null
 * @param {string|null} sessionId
 * @returns {object|null}
 */
export function goalOf(goals, sessionId) {
  if (!goals || !sessionId) return null;
  return goals.find((g) => g.sessions.some((s) => s.id === sessionId)) ?? null;
}

/**
 * 完了条件の進み。**条件を書いていないときは null**（`0/0` と出すと、何も進んでいないと読める）。
 * @param {object} goal
 * @returns {string|null} `3/5`
 */
export function progressText(goal) {
  const total = goal.criteria.length;
  return total ? `${goal.criteria.filter((c) => c.done).length}/${total}` : null;
}

/**
 * 進行中と閉じたものに分ける。進行中は新しく作った順、閉じたものは新しく閉じた順。
 * @param {Array<object>|null} goals
 * @returns {{open: Array<object>, closed: Array<object>}}
 */
export function splitGoals(goals) {
  const by = (key) => (a, b) => (b[key] ?? 0) - (a[key] ?? 0);
  const list = goals ?? [];
  return {
    open: list.filter((g) => g.closedAt === null).sort(by('createdAt')),
    closed: list.filter((g) => g.closedAt !== null).sort(by('closedAt')),
  };
}

/**
 * 紐づけたセッションを、いまの一覧の行と突き合わせる。
 *
 * 動いているセッションは必ず一覧に居るので、居なければ終わっている。
 * **一覧をまだ受け取っていないときは言わない**（`label` が null。「終わった」と「まだ知らない」を分ける）。
 *
 * @param {{id: string, title: string|null}} link 紐づけの控え（題は入れたときのもの）
 * @param {Array<object>} rows 一覧の行
 * @param {boolean} known 一覧を受け取っているか
 * @returns {{id: string, title: string, state: string, label: string|null, project: string|null, row: object|null}}
 */
export function linkView(link, rows, known) {
  const row = rows.find((r) => r.sessionId === link.id) ?? null;
  return {
    id: link.id,
    title: row?.title || row?.name || link.title || link.id,
    state: row?.state ?? (known ? 'ended' : 'unknown'),
    label: row?.stateLabel ?? (known ? '終了（一覧の外）' : null),
    project: row?.project ?? null,
    row,
  };
}
