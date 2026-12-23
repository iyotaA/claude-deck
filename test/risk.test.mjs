/**
 * 止まっている操作の「取り返しのつかなさ」の札（src/shared/tools.mjs の riskOf）。
 *
 * 「安全」とは言わない。当たる／当たらないの境目を並べて、札が黙って広がり・縮みしないようにする。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riskOf, RISK_LABELS } from '../src/shared/tools.mjs';

const bash = (command) => riskOf('Bash', { command });

test('irreversible: 戻しにくい git・削除・公開', () => {
  for (const c of [
    'git push origin main',
    'git push',
    'git reset --hard HEAD~1',
    'git clean -fd',
    'git clean -f',
    'git branch -D feat/x',
    'rm -rf node_modules',
    'rm -fr build',
    'rm -r dir',
    'rm -R dir',
    'rm --recursive dir',
    'Remove-Item -Recurse -Force C:\\x',
    'del /s /q C:\\x',
    'rd /s /q C:\\x',
    'rmdir /s foo',
    'gh pr merge 12 --squash',
    'gh release create v1',
    'gh release delete v1',
    'gh release upload v1 a.zip',
    'gh repo delete foo/bar',
    'npm publish',
    'psql -c "DROP TABLE users"',
    'psql -c "drop database x"',
    'psql -c "TRUNCATE TABLE users"',
  ]) {
    assert.equal(bash(c), 'irreversible', c);
  }
});

test('outward: 外へ出す・書き込む', () => {
  for (const c of [
    'gh pr create --title x',
    'gh pr comment 1 -b hi',
    'gh pr review 1 --approve',
    'gh pr edit 1 --title y',
    'gh issue create',
    'gh issue comment 1',
    'gh issue edit 1',
    'gh issue close 1',
    'gh api repos/a/b/issues -X POST -f title=x',
    'gh api --method PATCH repos/a/b',
    'gh api repos/a/b/issues -f title=x',
    'curl -X POST https://example.com',
    'curl -XPUT https://example.com',
    'curl -d "a=1" https://example.com',
    'curl --data-binary @f https://example.com',
    'curl -F file=@a https://example.com',
    'Invoke-RestMethod -Uri x -Method Post',
    'Invoke-WebRequest x -Method Delete',
    'Send-MailMessage -To a',
  ]) {
    assert.equal(bash(c), 'outward', c);
  }
});

test('当たらない: 読むだけに見える・普通のコマンドは null（安全の意味ではない）', () => {
  for (const c of [
    'ls -la',
    'git status',
    'git push-hooks-doc',
    'git reset --soft HEAD~1',
    'git clean -n',
    'git branch -d feat/x',
    'rm file.txt',
    'rm -f file.txt',
    'gh pr view 1',
    'gh pr list',
    'gh issue view 1',
    'gh api repos/a/b',
    'gh api repos/a/b -X GET',
    'curl https://example.com',
    'curl -s -o out.txt https://example.com',
    'Invoke-RestMethod -Uri x',
    'Invoke-WebRequest x -Method Get',
    'npm test',
    'cat > a.txt',
    '',
  ]) {
    assert.equal(bash(c), null, c);
  }
});

test('&& ; | でつないだどれか1つでも当たれば当たり。irreversible が outward に勝つ', () => {
  assert.equal(bash('npm test && git push'), 'irreversible');
  assert.equal(bash('ls; rm -rf x'), 'irreversible');
  assert.equal(bash('echo a | curl -d @- https://x'), 'outward');
  assert.equal(bash('gh pr create && git push'), 'irreversible');
  assert.equal(bash('git push || gh pr create'), 'irreversible');
  assert.equal(bash('ls && git status'), null);
});

test('見るのは command。description は見ない', () => {
  assert.equal(riskOf('Bash', { command: 'ls', description: 'git push する' }), null);
  assert.equal(riskOf('PowerShell', { command: 'git push', description: '見るだけ' }), 'irreversible');
});

test('既知の誤検知: 文字列の中の git push も拾う（引用は解析しない）', () => {
  assert.equal(bash('echo "git push"'), 'irreversible');
});

test('PowerShell も同じ表で見る', () => {
  assert.equal(riskOf('PowerShell', { command: 'Remove-Item x -Recurse' }), 'irreversible');
  assert.equal(riskOf('PowerShell', { command: 'Get-ChildItem' }), null);
});

test('input が壊れていても落ちない', () => {
  assert.equal(riskOf('Bash', null), null);
  assert.equal(riskOf('Bash', {}), null);
  assert.equal(riskOf('Bash', { command: 123 }), null);
  assert.equal(riskOf(null, {}), null);
  assert.equal(riskOf(undefined, undefined), null);
});

test('読むだけのツールは readonly。書くツールは null', () => {
  for (const n of ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']) assert.equal(riskOf(n, {}), 'readonly', n);
  for (const n of ['Edit', 'Write', 'NotebookEdit', 'Skill', 'AskUserQuestion']) assert.equal(riskOf(n, {}), null, n);
});

test('mcp: 最後の __ より後ろの名前で決める', () => {
  assert.equal(riskOf('mcp__github__delete_branch', {}), 'irreversible');
  assert.equal(riskOf('mcp__x__remove_member', {}), 'irreversible');
  assert.equal(riskOf('mcp__x__trash_file', {}), 'irreversible');
  assert.equal(riskOf('mcp__x__purge_cache', {}), 'irreversible');
  assert.equal(riskOf('mcp__x__drop_table', {}), 'irreversible');
  assert.equal(riskOf('mcp__claude_ai_Slack__slack_send_message', {}), 'outward');
  assert.equal(riskOf('mcp__x__create_issue', {}), 'outward');
  assert.equal(riskOf('mcp__x__update_page', {}), 'outward');
  assert.equal(riskOf('mcp__x__addComment', {}), 'outward');
  assert.equal(riskOf('mcp__x__get_issue', {}), 'readonly');
  assert.equal(riskOf('mcp__x__list_files', {}), 'readonly');
  assert.equal(riskOf('mcp__claude_ai_Slack__slack_read_channel', {}), 'readonly');
  assert.equal(riskOf('mcp__x__describe_type', {}), 'readonly');
  assert.equal(riskOf('mcp__x__authenticate', {}), null);
});

test('mcp: サーバー名の中の語は見ない（delete という名のサーバーの get は readonly）', () => {
  assert.equal(riskOf('mcp__delete-server__get_item', {}), 'readonly');
});

test('mcp: 最初に当たった語で決める（get_send_status は読むだけ）', () => {
  assert.equal(riskOf('mcp__x__get_send_status', {}), 'readonly');
});

test('git のグローバルオプション（-C / -c）を挟んでも拾う', () => {
  assert.equal(bash('git -C C:\\work push origin main'), 'irreversible');
  assert.equal(bash('git -c user.name=x push'), 'irreversible');
  assert.equal(bash('git -C x reset --hard'), 'irreversible');
  assert.equal(bash('git --no-pager push'), 'irreversible');
  assert.equal(bash('git -C x status'), null);
  assert.equal(bash('git -C x reset --soft HEAD~1'), null);
});

test('git のオプションが並んでも固まらない（値つきと旗だけの2通りに読ませない）', () => {
  // 直す前は -C が1つ増えるたびに試す道が増え、36 個で 26 秒かかった（実測）
  const from = performance.now();
  assert.equal(bash(`git${' -C'.repeat(2000)} x`), null);
  for (const o of ['-C -c', '--a', '--no-pager', '-p', '--', '---', '--git-dir', '--git-dir=x', '--work-tree y', '-C --a']) {
    assert.equal(bash(`git${` ${o}`.repeat(2000)} x`), null, o);
  }
  assert.ok(performance.now() - from < 1000);
  // オプションの値の場所にある語は動詞ではない
  assert.equal(bash('git -C push status'), null);
  assert.equal(bash('git -C push push'), 'irreversible');
  assert.equal(bash('git --git-dir=x --work-tree y push'), 'irreversible');
});

test('gh api graphql は mutation を含むときだけ outward', () => {
  assert.equal(bash('gh api graphql -f query=\'mutation { addStar(input:{}) { clientMutationId } }\''), 'outward');
  assert.equal(bash('gh api graphql -f query=\'{ viewer { login } }\''), null);
  assert.equal(bash('gh api graphql -F owner=a -f query=@q.graphql'), null);
});

test('札の日本語（RISK_LABELS）のキーは riskOf が返す語の集合と一致する', () => {
  const returned = new Set([
    riskOf('Bash', { command: 'git push' }),
    riskOf('Bash', { command: 'gh pr create' }),
    riskOf('Read', {}),
  ]);
  assert.deepEqual([...returned].sort(), Object.keys(RISK_LABELS).sort());
  for (const v of Object.values(RISK_LABELS)) {
    assert.equal(typeof v.text, 'string');
    assert.equal(typeof v.tip, 'string');
    assert.ok(v.text && v.tip);
  }
  assert.ok(Object.isFrozen(RISK_LABELS));
  assert.match(RISK_LABELS.readonly.tip, /安全という意味ではありません/);
});
