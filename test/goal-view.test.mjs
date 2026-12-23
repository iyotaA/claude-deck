/** ゴールの「何を出すか」（public/js/goal-view.js）。import ゼロの純関数なので Node から呼べる */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalOf, progressText, splitGoals, linkView } from '../public/js/goal-view.js';

const goal = (id, over = {}) => ({ id, criteria: [], sessions: [], createdAt: 1, closedAt: null, ...over });

test('セッションのゴールを引く。まだ引けていなければ null', () => {
  const g = goal('a', { sessions: [{ id: 's' }] });
  assert.equal(goalOf([goal('b'), g], 's'), g);
  assert.equal(goalOf([g], 'x'), null);
  assert.equal(goalOf(null, 's'), null);
});

test('条件が無いゴールの進みは 0/0 と言わない', () => {
  assert.equal(progressText(goal('a')), null);
  assert.equal(progressText(goal('a', { criteria: [{ done: true }, { done: false }] })), '1/2');
});

test('進行中は新しく作った順、閉じたものは新しく閉じた順。元の並びは変えない', () => {
  const list = [goal('a'), goal('b', { createdAt: 2 }), goal('c', { closedAt: 5 }), goal('d', { closedAt: 9 })];
  const { open, closed } = splitGoals(list);
  assert.deepEqual([open.map((g) => g.id), closed.map((g) => g.id)], [['b', 'a'], ['d', 'c']]);
  assert.equal(list[0].id, 'a');
});

test('一覧に居ないセッションは終了。一覧をまだ受け取っていなければ言わない', () => {
  const link = { id: 's', title: '控え' };
  const row = { sessionId: 's', title: 'いまの題', state: 'running', stateLabel: '実行中', project: 'p' };
  assert.deepEqual(linkView(link, [row], true),
    { id: 's', title: 'いまの題', state: 'running', label: '実行中', project: 'p', row });
  assert.deepEqual([linkView(link, [], true).label, linkView(link, [], true).title], ['終了（一覧の外）', '控え']);
  assert.equal(linkView(link, [], false).label, null);
});
