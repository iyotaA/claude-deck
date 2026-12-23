/**
 * ゴール（src/goals/index.mjs）。判断と、紙の読み書き（置き場所は一時フォルダに差し替える）。
 *
 * 守りたいのは、書いた中身が黙って消えないこと。長すぎるものは断る・読めない紙を空と言わない・
 * 直してもチェックが外れない・消した条件の番号を使い回さない。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyGoal, parseGoals, loadGoals, saveGoals, goalsPath, GOAL_LIMITS, GOALS_FILE,
} from '../src/goals/index.mjs';

/** 操作を続けて当てる。断られたらその場で落とす */
function run(goals, ...ops) {
  let n = goals.length;
  let now = 100;
  for (const op of ops) {
    const r = applyGoal(goals, op, { now: now += 1, newId: `g${n += 1}` });
    assert.equal(r.ok, true, r.reason);
    goals = r.goals;
  }
  return goals;
}
const refused = (goals, op) => {
  const r = applyGoal(goals, op, { now: 1, newId: 'new' });
  assert.equal(r.ok, false);
  return r;
};

test('紙の名前は凍結', () => assert.equal(GOALS_FILE, 'goals.json'));

test('必須は題だけ。空と長すぎるものは断る', () => {
  const [g] = run([], { op: 'create', title: ' 段5\n を出す ' });
  assert.equal(g.title, '段5 を出す');
  assert.deepEqual([g.purpose, g.outOfScope, g.criteria, g.sessions, g.closedAt], ['', '', [], [], null]);
  assert.match(refused([], { op: 'create' }).reason, /題/);
  assert.match(refused([], { op: 'create', title: 'あ'.repeat(GOAL_LIMITS.title + 1) }).reason, /100 字/);
  assert.match(refused([], { op: 'create', title: 'a', purpose: 'あ'.repeat(GOAL_LIMITS.text + 1) }).reason, /目的/);
  assert.match(refused([], { op: 'create', title: 'a', criteria: Array(21).fill({ text: 'x' }) }).reason, /20 個/);
  assert.equal(refused(Array(100).fill(g), { op: 'create', title: 'a' }).status, 409);
});

test('直してもチェックは残り、消した番号は使い回さない', () => {
  let goals = run([], { op: 'create', title: 'a', criteria: [{ text: '一' }, { text: '二' }, { text: ' ' }] },
    { op: 'check', id: 'g1', criterionId: 'c2', done: true });
  assert.deepEqual(goals[0].criteria.map((c) => [c.id, c.done]), [['c1', false], ['c2', true]]);
  goals = run(goals, { op: 'update', id: 'g1', criteria: [{ id: 'c2', text: '二改', done: false }, { text: '三' }] });
  assert.deepEqual(goals[0].criteria, [{ id: 'c2', text: '二改', done: true }, { id: 'c3', text: '三', done: false }]);
  assert.equal(goals[0].title, 'a', '送っていない項目は触らない');
  assert.equal(refused(goals, { op: 'check', id: 'g1', criterionId: 'c1', done: true }).status, 404);
});

test('1セッションにゴールは1つ。入れ直すと前のゴールから外れる', () => {
  let goals = run([], { op: 'create', title: 'a', sessionId: 's1', sessionTitle: '題' }, { op: 'create', title: 'b' });
  assert.deepEqual(goals[0].sessions, [{ id: 's1', title: '題', at: 101 }]);
  goals = run(goals, { op: 'link', id: 'g2', sessionId: 's1' });
  assert.deepEqual(goals.map((g) => g.sessions.length), [0, 1]);
  goals = run(goals, { op: 'link', id: null, sessionId: 's1' });
  assert.deepEqual(goals.map((g) => g.sessions.length), [0, 0]);
  assert.equal(refused(goals, { op: 'link', id: 'g1', sessionId: '../x' }).status, 400);
});

test('条件が残っていても閉じられ、開き直せる。消せるのは閉じたものだけ', () => {
  let goals = run([], { op: 'create', title: 'a', criteria: [{ text: '一' }] });
  assert.equal(refused(goals, { op: 'delete', id: 'g1' }).status, 409);
  goals = run(goals, { op: 'close', id: 'g1', closed: true });
  assert.equal(refused(goals, { op: 'link', id: 'g1', sessionId: 's' }).status, 409);
  assert.equal(run(goals, { op: 'close', id: 'g1', closed: false })[0].closedAt, null);
  assert.equal(run(goals, { op: 'delete', id: 'g1' }).length, 0);
});

test('知らない形・知らない操作で落ちない', () => {
  for (const v of [null, [], 'x', { op: 'boom' }, { op: 'update', id: 'none' }]) refused([], v);
  assert.deepEqual(parseGoals({ goals: [null, 1, { id: 'a b', title: 'x' }, { id: 'a' }] }), []);
  const [g] = parseGoals({ goals: [{ id: 'a', title: 'x', criteria: 'x', sessions: [{ id: 5 }], closedAt: 'x' }] });
  assert.deepEqual([g.criteria, g.sessions, g.closedAt], [[], [], null]);
});

test('紙：無ければ空、書いて読み戻せる、壊れていたら空と言わない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-goals-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: dir };
  assert.deepEqual(loadGoals(env), { goals: [], error: null });
  const goals = run([], { op: 'create', title: 'a', criteria: [{ text: '一' }], sessionId: 's1' });
  saveGoals(goals, env);
  assert.deepEqual(loadGoals(env), { goals, error: null });
  assert.deepEqual(fs.readdirSync(path.dirname(goalsPath(env))), ['goals.json'], '一時ファイルを残さない');
  fs.writeFileSync(goalsPath(env), '{"goals": [');
  assert.match(loadGoals(env).error, /壊れて/);
});
