/** 工程の札（計画中・編集中・レビュー中・コミット済み・PR 済み）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStage, feedStage, isReviewSkill, mayMatter, stageOf, STAGE_LABELS } from '../src/parse/stage.mjs';
import { readAppended } from '../src/read/follow.mjs';
import { createStageTracker } from '../src/view/stages.mjs';
import { stageTagOf } from '../public/js/wait-line.js';
import { call, prompt, result } from './helpers.mjs';

const IGNORE = ['C:\\Users\\me\\.claude', 'C:\\Users\\me\\AppData\\Local\\Temp'];

/** 本番と同じく、前フィルタを通してから食べさせる。 */
function run(entries, state = createStage({ ignoreDirs: IGNORE })) {
  for (const e of entries) if (mayMatter(state, JSON.stringify(e))) feedStage(state, e);
  return state.stage;
}

let n = 0;
/** 呼び出しと結果の2行。 */
function did(name, input, opts = {}) {
  n += 1;
  const id = `toolu_${n}`;
  return [call(name, input, { id }), result(id, opts)];
}
const edit = (file = 'C:\\work\\a.js', opts) => did('Edit', { file_path: file }, opts);
const bash = (command, opts) => did('Bash', { command }, opts);

test('いちばん新しい手がかりが勝つ。無ければ null', () => {
  assert.equal(run([prompt('こんにちは'), ...bash('ls')]), null);
  assert.equal(run(edit()), 'editing');
  assert.equal(run([...edit(), ...bash('git commit -m x')]), 'committed');
  assert.equal(run([...bash('git commit -m x'), ...bash('gh pr create --fill')]), 'pr-open');
  assert.equal(run([...bash('gh pr create --fill'), ...edit()]), 'editing');
  assert.equal(run(did('NotebookEdit', { notebook_path: 'C:\\work\\a.ipynb' })), 'editing');
});

test('失敗したもの・結果がまだ無いものは数えない', () => {
  assert.equal(run([...edit(), ...bash('git commit -m x', { isError: true })]), 'editing');
  assert.equal(run(edit('C:\\work\\a.js', { isError: true })), null);
  assert.equal(run([call('Edit', { file_path: 'C:\\work\\a.js' }, { id: 'toolu_wait' })]), null);
});

test('メモ書き（~/.claude と一時フォルダ）では編集中へ戻らない', () => {
  const pr = bash('gh pr create --fill');
  assert.equal(run([...pr, ...edit('C:\\Users\\me\\.claude\\handoff\\x.md')]), 'pr-open');
  assert.equal(run([...pr, ...edit('c:/users/ME/appdata/local/temp/x.mjs')]), 'pr-open');
  // 名前の頭が同じだけの別フォルダと、cwd の外のリポジトリは本物の編集
  assert.equal(run([...pr, ...edit('C:\\Users\\me\\.claude-work\\x.md')]), 'editing');
  assert.equal(run([...pr, ...edit('C:\\inetpub\\V6\\x.cs')]), 'editing');
});

test('コミットと PR のコマンドの見分け', () => {
  for (const c of ['git add -A && git commit -m "x"', 'git -C "C:/a b" commit -m x', 'GIT_EDITOR=true git commit --amend',
    'git -c user.name=x commit -F m.txt', 'cd a\ngit commit -m x']) {
    assert.equal(run(bash(c)), 'committed', c);
  }
  for (const c of ['grep -rn "git commit" .', 'echo git commit', 'git log --grep commit', 'git commit-tree x',
    'git commit --dry-run', 'git show commit', 'gh pr view 1']) {
    assert.equal(run(bash(c)), null, c);
  }
  assert.equal(run(bash('git commit -m x && git push && gh pr create --fill')), 'pr-open');
});

test('貼り付けた本文と引用の中のコマンドは数えない', () => {
  const none = [
    "cat > a.mjs <<'EOF'\ngit commit -m x\nx && gh pr create --fill\nEOF\nnode a.mjs",
    'cat <<E\ngh pr create\nE',
    'echo "a && gh pr create"',
    "@'\nit's\ngit commit -m x\n'@ | Set-Content a.txt",
  ];
  for (const c of none) assert.equal(run(bash(c)), null, c);
  // 本文を渡しているコマンドそのものは数える
  assert.equal(run(bash("git commit -q -F - <<'EOF'\ngh pr create の説明\nEOF")), 'committed');
  assert.equal(run(bash("git commit -F - <<'EOF' && gh pr create --fill\n本文\nEOF")), 'pr-open');
  assert.equal(run(bash('git commit -m "$(cat <<\'EOF\'\nfix: "a" を直す\nEOF\n)"')), 'committed');
  assert.equal(run(bash("git commit -m @'\nfix: it's\n'@\ngh pr create --fill")), 'pr-open');
});

test('意地の悪いコマンドでも固まらない', () => {
  const started = performance.now();
  for (const c of [`git${' -c'.repeat(5000)} x`, `git${' --aa'.repeat(5000)} x`, `git${' -c --aa'.repeat(5000)} x`,
    '<<E\n'.repeat(20000), "@'\n".repeat(20000), '"\\'.repeat(20000), "'\n".repeat(20001)]) {
    assert.equal(run(bash(`${c}\n# commit`)), null, c.slice(0, 20));
  }
  // 直す前は最初の1本だけで終わらない。遅い CI でも余るだけ取ってある
  assert.ok(performance.now() - started < 2000);
});

test('閉じていない本文は終わりまで本文とみなす。<<< は本文ではない', () => {
  assert.equal(run(bash('cat <<EOF\ngit commit -m x')), null);
  assert.equal(run(bash('cat <<< word\ngit commit -m x')), 'committed');
  assert.equal(run(bash('(cd a; git commit)')), 'committed');
});

test('レビュー系のスキルとコマンド', () => {
  for (const s of ['review-hub', 'pr-review', 'code-review', '/security-review', 'x:branch-review', 'incident-review-v6']) {
    assert.equal(isReviewSkill(s), true, s);
  }
  for (const s of ['ita:review-request', 'preview', 'pr-create', null, undefined]) assert.equal(isReviewSkill(s), false, String(s));
  assert.equal(run([call('Skill', { skill: 'review-hub' })]), 'reviewing');
  assert.equal(run([prompt('<command-name>/code-review</command-name>')]), 'reviewing');
});

test('サブエージェントの行と、知らない形では動かない', () => {
  assert.equal(run(edit().map((e) => ({ ...e, isSidechain: true }))), null);
  const state = createStage();
  for (const e of [null, {}, { type: 'assistant' }, { type: 'user', message: { content: 1 } }]) feedStage(state, e);
  assert.equal(state.stage, null);
});

test('プランモードは過去の手がかりより強い', () => {
  assert.equal(stageOf('committed', 'plan'), 'planning');
  assert.equal(stageOf('committed', 'auto'), 'committed');
  assert.equal(stageOf(null, null), null);
});

test('画面はサーバーの語彙から札を組む。知らない語は出さない', () => {
  for (const key of ['planning', 'editing', 'reviewing', 'committed', 'pr-open']) {
    assert.equal(stageTagOf({ stage: key }, STAGE_LABELS).text, STAGE_LABELS[key].text);
  }
  assert.equal(stageTagOf({ stage: 'later' }, STAGE_LABELS), null);
  assert.equal(stageTagOf({ stage: null }, STAGE_LABELS), null);
  assert.equal(stageTagOf({ stage: 'editing' }, undefined), null);
});

/** 使い捨てのログを1本作って渡す。 */
async function withLog(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deck-stage-'));
  try {
    await fn(path.join(dir, 's.jsonl'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('readAppended は書きかけの行を渡さず、次に丸ごと渡す', () => withLog(async (file) => {
  const lines = [];
  const take = (l) => lines.push(l);
  await fs.writeFile(file, 'あ\n\nい');
  let at = await readAppended(file, 0, take);
  assert.deepEqual(lines, ['あ']);
  await fs.appendFile(file, 'う\n');
  at = await readAppended(file, at, take);
  assert.deepEqual(lines, ['あ', 'いう']);
  assert.equal(at, (await fs.stat(file)).size);
}));

test('readAppended は塊（1MB）をまたぐ行も崩さない', () => withLog(async (file) => {
  const big = 'あ'.repeat(900_000);
  await fs.writeFile(file, `${big}\nb\n`);
  const lines = [];
  await readAppended(file, 0, (l) => lines.push(l));
  assert.equal(lines.length, 2);
  assert.ok(lines[0] === big);
}));

test('追いかけは待たせず、増えたぶんで進み、縮んだら初めから読む', () => withLog(async (file) => {
  const tracker = createStageTracker({ ignoreDirs: [] });
  const text = (entries) => entries.map((e) => `${JSON.stringify(e)}\n`).join('');
  const look = async () => tracker.get({ file, size: (await fs.stat(file)).size });

  await fs.writeFile(file, text(edit()));
  assert.equal(await look(), null, '初回は読み終える前に返す');
  await tracker.idle();
  assert.equal(await look(), 'editing');

  // 呼び出しと結果が別々の回に届く
  const [use, res] = bash('git commit -m x');
  await fs.appendFile(file, text([use]));
  await look();
  await tracker.idle();
  assert.equal(await look(), 'editing');
  await fs.appendFile(file, text([res]));
  assert.equal(await look(), 'editing', '読んでいるあいだは前の値');
  await tracker.idle();
  assert.equal(await look(), 'committed');

  await fs.writeFile(file, text([prompt('a')]));
  await look();
  await tracker.idle();
  assert.equal(await look(), null);
}));

test('読めないログで落ちない', async () => {
  const tracker = createStageTracker({ ignoreDirs: [] });
  assert.equal(tracker.get({ file: path.join(os.tmpdir(), 'deck-no-such', 'x.jsonl'), size: 5 }), null);
  await tracker.idle();
});
