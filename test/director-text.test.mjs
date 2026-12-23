/** まとめ役の文の割り方（public/js/director-text.js）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentences } from '../public/js/director-text.js';

test('「。」で割る。つなげると元に戻る', () => {
  const text = 'テストはすべて通っています。push の返事を待っています。';
  assert.deepEqual(sentences(text), ['テストはすべて通っています。', 'push の返事を待っています。']);
  assert.equal(sentences(text).join(''), text);
});

test('かっこの中と、短い言葉のあとでは割らない', () => {
  for (const one of ['最後に「確認しました。あとは任せます。」と言っています', '承認待ちです（3分前から。まだ動いていません。）', '案です。まだ試していません', '']) {
    assert.deepEqual(sentences(one), one ? [one] : [], one);
  }
});

test('閉じかっこだけが余っていても、そのあとの「。」で割れる', () => {
  assert.equal(sentences('）で終わる崩れた文が来ました。次の文です').length, 2);
});
