/* 止まっている行が「何を求めているか」と、その操作の種類の札。層0。
 *
 * **import ゼロの純関数。** 一覧の2行目（`list.js`）と詳細の待ちのパネル（`detail-wait.js`）が
 * 同じ言い方を使うために、ここ1か所に置く。だから Node からテストできる（`test/wait-line.test.mjs`）。
 *
 * 判断はサーバーの値を読むだけで、画面側で作り直さない。
 * - `row.waitingFor.risk` … 止まっている操作の種類（語）。**「安全」という意味は持たない**
 * - 札の日本語と説明は **`meta.riskLabels`**（サーバーが配る。`meta.stateLabels` と同じ約束）。
 *   **画面側は語彙を持たない。** 持つと、サーバーが分類を1つ足した日に札だけ古くなる。
 *   純関数にするために、`labels` は引数で受ける（呼ぶ側が `store.meta?.riskLabels` を渡す）
 * - `waitingFor` が null の質問待ち・プラン承認待ち … claude 2.1.352 の実測で、質問のダイアログを
 *   開いているあいだは中身がログに書かれない（答えたあとに書かれる）。登録簿の status で止まっていると
 *   分かるだけなので、**中身が無いことを正直に言う**（`noContentOf`）
 */

/**
 * 操作の種類の札。
 *
 * 札の見た目は**字だけ**で、色は足さない（`list.css` の `.risk-tag`。段は字の濃さと太さ）。
 * ここは「どの札を出すか」だけを決める。
 *
 * @param {*} risk `row.waitingFor.risk`（語）
 * @param {?object} labels `meta.riskLabels`（`{ 語: { text, tip } }`）
 * @returns {?{key: string, text: string, tip: string}} labels に無い語・無い値・text が空なら null（札を出さない）
 */
export function riskTagOf(risk, labels) {
  if (typeof risk !== 'string' || !labels || typeof labels !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(labels, risk)) return null;
  const entry = labels[risk];
  if (!entry || typeof entry.text !== 'string' || !entry.text) return null;
  return { key: risk, text: entry.text, tip: typeof entry.tip === 'string' ? entry.tip : '' };
}

/**
 * `waitingFor` が無いときの一言。**文言の出どころはここ1か所**（一覧の2行目と詳細の待ちのパネルが引く）。
 *
 * **断定しない。** 登録簿が止まっていると言うだけでは、質問なのか許可なのかまでは分からない
 * （どちらも操作の中身が書かれる前の状態）ので、「か」で並べる。
 * ここに書くのは状態の名前ではなく「中身が無い理由の言い方」だけで、
 * どの状態が止まっているかの判断ではない（そちらは `row.blocking` / `groups.js`）。
 */
const NO_CONTENT = {
  'needs-answer': '質問か許可のダイアログを開いています（中身は答えるまでログに書かれません）',
  'needs-plan-approval': 'プランの承認か質問を開いています（中身はまだログに書かれません）',
};

/**
 * 中身が無いときの一言。ここにある状態だけ出し、それ以外は null（2行目を出さない）。
 *
 * **`stateReason` へ落とさない。** 画面から起こした実行の needs-approval は waitingFor が null で来るので、
 * 理由に落とすと許可と無関係な文（「この画面から起こしたセッション…」）が2行目に出ていた。
 *
 * @param {*} state 状態の名前
 * @returns {?string}
 */
export function noContentOf(state) {
  return typeof state === 'string' && Object.prototype.hasOwnProperty.call(NO_CONTENT, state) ? NO_CONTENT[state] : null;
}

/**
 * 何を求めているか（ツールと中身だけ）。無ければ null。
 * 札は `riskTagOf`、中身が無いときの一言は `noContentOf` の担当で、ここでは混ぜない。
 *
 * @param {object} row 一覧の行
 * @returns {?{tool: string, detail: ?string}}
 */
export function wantsOf(row) {
  const w = row?.waitingFor;
  return w ? { tool: w.tool ?? '?', detail: w.detail ?? null } : null;
}

/**
 * 一覧の鍵に混ぜる文字列。描くものと同じ出どころから作る。
 * **JSON で作る**（`/` などの区切りで連結すると、中身に区切りがあるとき別の組と衝突する）。
 *
 * @param {object} row 一覧の行
 * @returns {string} 出すものが無ければ空
 */
export function wantsKey(row) {
  const w = wantsOf(row);
  if (w) return JSON.stringify([w.tool, w.detail, row.waitingFor.risk ?? null]);
  const none = noContentOf(row?.state);
  return none ? JSON.stringify([none]) : '';
}
