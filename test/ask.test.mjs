/**
 * 返信待ちのうち「質問している」ものの見分け（src/parse/ask.mjs の lastQuestionOf）。
 *
 * 外れたら null（今までどおりの返信待ち）に倒れること、
 * 文末の「？」が切れずに見えること（meta.lastAssistantText は 240 字で切れる）、
 * 問いのあとに補足が続く段落も拾い、引用・URL・インラインコードの中の「？」は拾わないこと、
 * 長い段落では問いの文を頭に残すことを見る。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastQuestionOf, QUESTION_MAX } from '../src/parse/ask.mjs';
import { say, prompt, call, result } from './helpers.mjs';

test('最後の段落に区切りの「？」があれば、その段落を返す', () => {
  assert.equal(lastQuestionOf([say('調べたよ。\n\nこの方針で進めていい？')]), 'この方針で進めていい？');
});

test('半角の ? でも質問', () => {
  assert.equal(lastQuestionOf([say('Shall I continue?')]), 'Shall I continue?');
});

test('最後の段落に区切りの「？」が無ければ null', () => {
  assert.equal(lastQuestionOf([say('終わりました。')]), null);
  assert.equal(lastQuestionOf([say('どうしますか？\n\n以上です。')]), null);
});

test('問いのあとに補足が続いても質問。段落を丸ごと返す', () => {
  // 動作確認で拾えなかった形（最後が「〜」）
  const resume = 'どれ再開する？ 新しいのやるなら、ざっくりでいいから何やるか教えて〜';
  assert.equal(lastQuestionOf([say(resume)]), resume);
});

test('問いのあとに「〜にするつもり。」の補足が付く形も質問', () => {
  const push = 'この内容でコミットして push していい？ コミットメッセージは「〜」にするつもり。';
  assert.equal(lastQuestionOf([say(push)]), push);
});

test('「？」のすぐあとに空白が無くても、全角なら区切り', () => {
  assert.equal(lastQuestionOf([say('立てる？頼まれたらやるわ。')]), '立てる？頼まれたらやるわ。');
});

test('すぐあとが閉じのかぎ括弧・引用符の「？」は引用なので拾わない', () => {
  assert.equal(lastQuestionOf([say('Claude が「push していい？」と聞くようにした。')]), null);
  assert.equal(lastQuestionOf([say('『どうする？』の見出しは残した。')]), null);
});

test('インラインコードの中の「?」「？」は拾わない', () => {
  assert.equal(lastQuestionOf([say('`?session=1` を付けて開く。')]), null);
  assert.equal(lastQuestionOf([say('`a ? b : c` の形にした。')]), null);
  assert.equal(lastQuestionOf([say('画面には `どうする？` と出す。')]), null);
  assert.equal(lastQuestionOf([say('`a ? b : c`')]), null);
});

test('インラインコードは潰して探すだけで、返す1行には元の字のまま残る', () => {
  assert.equal(lastQuestionOf([say('`npm test` を走らせていい？')]), '`npm test` を走らせていい？');
});

test('地の文の URL の「?」は拾わない（半角はすぐあとが空白か段落の終わりのときだけ）', () => {
  assert.equal(lastQuestionOf([say('http://127.0.0.1:4317/?session=x')]), null);
  assert.equal(lastQuestionOf([say('http://127.0.0.1:4317/?session=x を開けば出る。')]), null);
  assert.equal(lastQuestionOf([say('Shall I continue? The rest is done.')]), 'Shall I continue? The rest is done.');
  assert.equal(lastQuestionOf([say('続ける?\u3000残りは終わってる。')]), '続ける? 残りは終わってる。');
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

test('長い段落は、最後の問いの文から返す。先頭が残って「？」が見えなくなることがない', () => {
  const para = `${'あ'.repeat(300)}。続けるね！次に進める前に、これでいい？`;
  assert.equal(lastQuestionOf([say(para)]), '次に進める前に、これでいい？');
});

test('最後の文も長ければ、末尾側を残して頭に「…」', () => {
  const out = lastQuestionOf([say(`${'あ'.repeat(300)}？`)]);
  assert.equal(out.length, QUESTION_MAX);
  assert.ok(out.startsWith('…'));
  assert.ok(out.endsWith('？'));
});

test('長い段落の途中に問いがあり補足が長く続くなら、問いの文を頭に残して末尾を「…」', () => {
  const para = `${'あ'.repeat(100)}。この内容で push していい？ ${'い'.repeat(250)}。`;
  const out = lastQuestionOf([say(para)]);
  assert.equal(out.length, QUESTION_MAX);
  assert.ok(out.startsWith('この内容で push していい？ い'));
  assert.ok(out.endsWith('…'));
});

test('問いの文そのものが 200 字を超えるなら、「…」＋問いの文の末尾', () => {
  const para = `${'あ'.repeat(50)}。${'い'.repeat(250)}していい？ ${'う'.repeat(100)}。`;
  const out = lastQuestionOf([say(para)]);
  assert.equal(out.length, QUESTION_MAX);
  assert.ok(out.startsWith('…い'));
  assert.ok(out.endsWith('していい？'));
});

test('長い段落に問いが2つあれば、最後の問いの文から返す', () => {
  const para = `${'あ'.repeat(250)}。A でいい？ B でいい？`;
  assert.equal(lastQuestionOf([say(para)]), 'B でいい？');
});

test('問いの文の頭を探すとき、引用・URL・インラインコード・「!=」と、問いの直後に続く「？」では割らない', () => {
  const pad = `${'あ'.repeat(250)}。`;
  const cases = [
    '「push していい？」と聞く形にしたけど、このままでいい？',
    'http://x/?a=1 を開いていい？',
    '`a ? b : c` の形でいい？',
    'a!=b のままでいい？',
    'ほんとにいい？？',
  ];
  for (const tail of cases) {
    assert.equal(lastQuestionOf([say(`${pad}${tail}`)]), tail);
  }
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

test('長いインラインコードのあとに字が続いても、二乗の時間にならない（一覧の毎秒の経路）', () => {
  // コードを空白に潰すので、飾りを /[…]+$/ で外すと空白の連続で二乗になっていた（4 万字で 0.8 秒）
  const para = `\`${'a'.repeat(200000)}\` を見たよ。続けていい？`;
  const t0 = performance.now();
  const got = lastQuestionOf([say(para)]);
  const ms = performance.now() - t0;
  assert.ok(got?.endsWith('続けていい？'));
  assert.ok(ms < 500, `${ms.toFixed(0)}ms かかった`);
});

test('切り口が絵文字の途中に当たっても、半端な字（�）を残さない', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // 頭から切る形：問いの文は短く、そのあとに絵文字の補足が長く続く
  for (const pad of [0, 1]) {
    const head = lastQuestionOf([say(`${'x'.repeat(pad)}いい？ ${'😀'.repeat(150)}`)]);
    assert.ok(head.endsWith('…'));
    assert.ok(!lone.test(head), `頭から切ったら半端な字が残った（pad=${pad}）`);
  }
  // 末尾を残す形：問いの文そのものが長い
  for (const pad of [0, 1]) {
    const tail = lastQuestionOf([say(`${'😀'.repeat(150)}${'x'.repeat(pad)}どう？`)]);
    assert.ok(tail.startsWith('…'));
    assert.ok(!lone.test(tail), `末尾を残したら半端な字が残った（pad=${pad}）`);
  }
});
