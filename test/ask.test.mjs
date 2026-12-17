/**
 * 返信待ちのうち「質問している」ものの見分け（src/parse/ask.mjs の lastQuestionOf）。
 *
 * 外れたら null（今までどおりの返信待ち）に倒れること、
 * 文末の「？」が切れずに見えること（meta.lastAssistantText は 240 字で切れる）を見る。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastQuestionOf, QUESTION_MAX } from '../src/parse/ask.mjs';
import { say, prompt, call, result } from './helpers.mjs';

test('最後の段落が「？」で終わっていれば、その段落を返す', () => {
  assert.equal(lastQuestionOf([say('調べたよ。\n\nこの方針で進めていい？')]), 'この方針で進めていい？');
});

test('半角の ? でも質問', () => {
  assert.equal(lastQuestionOf([say('Shall I continue?')]), 'Shall I continue?');
});

test('「？」で終わらなければ null', () => {
  assert.equal(lastQuestionOf([say('終わりました。')]), null);
  assert.equal(lastQuestionOf([say('どうしますか？\n\n以上です。')]), null);
});

test('文末の飾り（** ） 」 空白）を除いて見る', () => {
  assert.equal(lastQuestionOf([say('**どっちにする？**')]), '**どっちにする？**');
  assert.equal(lastQuestionOf([say('進めていいですか？）')]), '進めていいですか？）');
  assert.equal(lastQuestionOf([say('「進めていい？」  ')]), '「進めていい？」');
});

test('コードフェンスの中・フェンスで終わる本文は質問と見なさない', () => {
  assert.equal(lastQuestionOf([say('例:\n```\nwhat is this?\n```')]), null);
  assert.equal(lastQuestionOf([say('例:\n```js\nconst a = b ?\n')]), null);
});

test('フェンスのあとの段落が質問なら拾う', () => {
  assert.equal(lastQuestionOf([say('```\nx\n```\n\nこれでいい？')]), 'これでいい？');
});

test('その発言のあとにあなたの指示があれば null（もう答えている）', () => {
  assert.equal(lastQuestionOf([say('いい？'), prompt('うん')]), null);
});

test('ツール結果や中断の行は指示ではないので、質問は残る', () => {
  const entries = [say('いい？'), result('t1')];
  assert.equal(lastQuestionOf(entries), 'いい？');
});

test('最後の発言だけを見る。前の質問は拾わない', () => {
  assert.equal(lastQuestionOf([say('いい？'), prompt('うん'), say('やったよ')]), null);
});

test('サブエージェントの発言は見ない', () => {
  assert.equal(lastQuestionOf([say('終わった'), say('どうする？', { isSidechain: true })]), null);
});

test('240 字を超える発言でも文末の質問が見える', () => {
  const long = `${'あ'.repeat(500)}\n\nこれでいい？`;
  assert.equal(lastQuestionOf([say(long)]), 'これでいい？');
});

test('長い段落は、最後の文（？で終わる文）を返す。先頭が残って「？」が見えなくなることがない', () => {
  const para = `${'あ'.repeat(300)}。続けるね！次に進める前に、これでいい？`;
  assert.equal(lastQuestionOf([say(para)]), '次に進める前に、これでいい？');
});

test('最後の文も長ければ、末尾側を残して頭に「…」', () => {
  const out = lastQuestionOf([say(`${'あ'.repeat(300)}？`)]);
  assert.equal(out.length, QUESTION_MAX);
  assert.ok(out.startsWith('…'));
  assert.ok(out.endsWith('？'));
});

test('段落が短ければ文に割らず段落のまま（200字以内）', () => {
  assert.equal(lastQuestionOf([say('A にする。B にする？')]), 'A にする。B にする？');
});

test('文の区切りは「。！？!?」と改行', () => {
  const para = `${'x'.repeat(250)}\nどっち？`;
  assert.equal(lastQuestionOf([say(para)]), 'どっち？');
});

test('改行は1行に潰す', () => {
  assert.equal(lastQuestionOf([say('A と B\nどっちがいい？')]), 'A と B どっちがいい？');
});

test('発言が無い・空・壊れた入力で落ちない', () => {
  assert.equal(lastQuestionOf([]), null);
  assert.equal(lastQuestionOf(null), null);
  assert.equal(lastQuestionOf([call('Bash', {}, { id: 'x' })]), null);
  assert.equal(lastQuestionOf([{ type: 'last-prompt' }, undefined, null]), null);
});

test('末尾に uuid の無いメタ行が続いていても見える', () => {
  const meta = ['last-prompt', 'ai-title', 'mode', 'permission-mode'].map((type) => ({ type }));
  assert.equal(lastQuestionOf([say('いい？'), ...meta]), 'いい？');
});
