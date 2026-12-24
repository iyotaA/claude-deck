/**
 * そのセッションがいまどの工程にいるか（一覧の札）。**純関数だけ。I/O を持たない。**
 *
 * 会話ログの行を先頭から順に食べさせ（`feedStage`）、最後に出た手がかりを覚えておく。
 * 増えたぶんだけ食べさせれば続きから進むので、呼ぶ側（`view/stages.mjs`）は
 * 全文を読み直さなくてよい。
 *
 * ── なぜ末尾 64KB では足りないか（実測 2026-12-23）──────────────
 *
 * 人が使ったセッション 153 本のうち手がかりを持つのは 117 本で、
 * 末尾 64KB に映っていたのは 59 本だけだった。
 *
 * ── 手がかり ────────────────────────────────────────────
 *
 *   編集       Edit / Write / NotebookEdit が成功した
 *   レビュー   レビュー系のスキルを呼んだ（コマンドで打ったものも）／レビューへの引き継ぎの指示が来た
 *   コミット   git commit が成功した
 *   PR         gh pr create が成功した
 *
 * いちばん新しいものが勝つ。無ければ null（札を出さない。「不明」とは言わない）。
 *
 * **見えないもの。** Bash の `sed` やリダイレクトでの書き換えと、別のターミナルで打ったコミット。
 * 札は「ログに残った最後の手がかり」であって、作業ツリーの状態ではない。
 */
import { isMainline, isUserPrompt, slashCommandOf, textOf, toolResults, toolUses } from './entries.mjs';

/**
 * 札の日本語。**語彙の出どころはここ1つ**（`listSessions` の `meta.stageLabels` で画面へ配る）。
 */
export const STAGE_LABELS = Object.freeze({
  planning: Object.freeze({ text: '計画中', tip: 'プランモードで動いています' }),
  editing: Object.freeze({ text: '編集中', tip: '最後の手がかりはファイルの編集です（コミットはまだ見えていません）' }),
  reviewing: Object.freeze({ text: 'レビュー中', tip: '最後の手がかりはレビューの始まりです（スキルの呼び出しか、引き継ぎの指示）' }),
  committed: Object.freeze({ text: 'コミット済み', tip: '最後の手がかりは git commit です。Bash での書き換えは見えません' }),
  'pr-open': Object.freeze({ text: 'PR 済み', tip: '最後の手がかりは gh pr create です。マージされたかは見ていません' }),
});

/**
 * レビューへの引き継ぎの下書きの1行目。**画面側（`public/js/handoff-text.js`）が書く行の写し**
 * （`test/handoff.test.mjs` が突き合わせる）。
 */
export const REVIEW_HANDOFF_HEAD = '# 引き継ぎ：レビュー';
/** 指示の頭がその1行か。貼り付けた文には CLI が囲みを付ける（実測 2026-12-23） */
const REVIEW_HANDOFF_RE = new RegExp(`^(?:<pasted_content[^>]*>\\s*)?${REVIEW_HANDOFF_HEAD}(?:\\s|$)`);
/**
 * 引き継ぎで始まったレビュー（`state.stage` の中だけの語。画面へは `reviewing` で出す）。
 * この道のレビューはプランモードで動かすので、`planning` に負けると終わっても次へ渡せない。
 */
const HANDOFF_REVIEW = 'handoff-review';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** 値を次の語に取る git のグローバルオプション（`git -C <path> commit`）。 */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree']);

/** ヒアドキュメントの始まり。`<<<`（ヒア文字列）と `1 << 2` は違う。 */
const HEREDOC_RE = /(?<!<)<<(?!<)-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/;
/** 引用。閉じていなければ終わりまで（必ず当たるので、同じ所を何度も読み直さない）。 */
const QUOTED_RE = /"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'[^']*(?:'|$)/g;

/**
 * 実行されない文字（貼り付けた本文と引用の中身）を抜く。
 *
 * 抜かないと、`cat > a.mjs <<'EOF'` で書いたファイルの中の `gh pr create` を、
 * 打ったコマンドとして数える（実測 2026-12-23。このファイル自身を書いたときに踏んだ）。
 *
 * **本文は行ごとに1回だけなめる。** 1本の正規表現で抜くと、閉じていない本文が並んだときに
 * 長さの二乗の時間がかかる（実測で 80KB が 1.4 秒）。閉じていなければ終わりまで本文とみなす。
 *
 * @param {string} command
 * @returns {string}
 */
function withoutText(command) {
  const kept = [];
  /** 本文の中なら、その行が終わりかを見る関数。外なら null */
  let closes = null;
  for (const line of command.split(/\r?\n/)) {
    if (closes) {
      const rest = closes(line);
      if (rest === null) continue;
      closes = null;
      kept.push(rest);
      continue;
    }
    kept.push(line);
    const doc = HEREDOC_RE.exec(line);
    const here = /@(['"])\s*$/.exec(line);
    if (doc) closes = (l) => (l.trim() === doc[2] ? '' : null);
    // PowerShell のヒア文字列。閉じの後ろ（`'@ | Set-Content a`）はコマンドなので残す。
    // 開きの引用符は行に残っているので、閉じの引用符も残して対にする
    else if (here) closes = (l) => (l.startsWith(`${here[1]}@`) ? here[1] + l.slice(2) : null);
  }
  return kept.join('\n').replace(QUOTED_RE, '""');
}

/**
 * 1つのコマンドが、どの工程を終わらせるか。
 *
 * **語に割って頭から見る。** 頭に縛るのは `echo git commit` のような文字列を拾わないため。
 * 正規表現で書かないのは、`-c` が「値を取る指定」とも「ただのフラグ」とも読めて、
 * 並ぶと組み合わせが指数で増えるため（ログの中身は外から来る文字）。
 *
 * @param {string} part `&&` などで割った1つ
 * @returns {'committed'|'pr-open'|null}
 */
function commandStage(part) {
  const words = part.replace(/^[\s({&]+/, '').split(/\s+/);
  if (words.includes('--dry-run')) return null;
  let i = 0;
  while (/^\w+=/.test(words[i] ?? '')) i += 1;
  if (words[i] === 'gh') return words[i + 1] === 'pr' && words[i + 2] === 'create' ? 'pr-open' : null;
  if (words[i] !== 'git') return null;
  i += 1;
  while (words[i]?.startsWith('-')) i += GIT_VALUE_OPTS.has(words[i]) ? 2 : 1;
  return /^commit[)}]*$/.test(words[i] ?? '') ? 'committed' : null;
}

/**
 * シェルの1回の呼び出しが、どの工程を終わらせるか。1回で両方やったら PR が勝つ（後の工程）。
 *
 * @param {*} command Bash / PowerShell の command
 * @returns {'committed'|'pr-open'|null}
 */
function shellStage(command) {
  if (typeof command !== 'string') return null;
  const found = withoutText(command).split(/&&|\|\||[;|\n]/).map(commandStage);
  if (found.includes('pr-open')) return 'pr-open';
  return found.includes('committed') ? 'committed' : null;
}

/**
 * レビュー系のスキルか。名前の最後の区切り（`plugin:skill` の後ろ）を `-` で割って `review` があれば当たり。
 * `review-request`（レビューを頼む文面を作るもの）はレビューそのものではないので外す。
 *
 * @param {*} name スキルかコマンドの名前
 * @returns {boolean}
 */
export function isReviewSkill(name) {
  if (typeof name !== 'string') return false;
  const last = name.replace(/^\//, '').split(':').pop().toLowerCase();
  return last.split('-').includes('review') && !last.endsWith('review-request');
}

/** パスを比べられる形にする（区切りと大小をそろえる）。 */
function normPath(p) {
  return p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * まだ何も読んでいない状態を作る。
 *
 * `ignoreDirs` の下への書き込みは編集に数えない。実測で、コミットか PR のあとに編集へ戻った
 * 59 回のうち 42 回が `~/.claude` か一時フォルダへのメモだった。数えると、PR を出したあとの
 * メモ1枚で「編集中」へ逆戻りする。**cwd の外を丸ごと外すことはしない**
 * （別のリポジトリを編集する使い方があり、そちらは本物の編集）。
 *
 * @param {{ignoreDirs?: string[]}} [opts]
 * @returns {{stage: string|null, pending: Map<string, string>, ignore: string[]}}
 */
export function createStage({ ignoreDirs = [] } = {}) {
  return { stage: null, pending: new Map(), ignore: ignoreDirs.map((d) => `${normPath(d)}/`) };
}

/**
 * その呼び出しが成功したら、どの工程になるか。
 *
 * @param {{name: string, input: object}} use
 * @param {string[]} ignore 編集に数えない置き場所
 * @returns {string|null}
 */
function stageOfUse({ name, input }, ignore) {
  if (EDIT_TOOLS.has(name)) {
    const file = input?.file_path ?? input?.notebook_path;
    if (typeof file !== 'string') return null;
    const target = normPath(file);
    return ignore.some((dir) => target.startsWith(dir)) ? null : 'editing';
  }
  if (SHELL_TOOLS.has(name)) return shellStage(input?.command);
  return null;
}

/**
 * その行を JSON に直す値打ちがあるか。**ここで大半を落とす**（ツール結果は1行で数MBになる）。
 *
 * 結果の行は、待っている呼び出しの id を含むものだけ通す。
 *
 * @param {ReturnType<typeof createStage>} state
 * @param {string} line 会話ログの1行（生の文字列）
 * @returns {boolean}
 */
export function mayMatter(state, line) {
  if (line.includes('"tool_use"') && /"(?:Edit|Write|NotebookEdit|Skill)"|\bcommit\b|\bpr\s+create\b/.test(line)) return true;
  if (state.pending.size > 0 && line.includes('"tool_result"')) {
    for (const id of state.pending.keys()) if (line.includes(id)) return true;
  }
  return line.includes('<command-name>') || line.includes(REVIEW_HANDOFF_HEAD);
}

/**
 * 1行ぶん進める。`state` をその場で書き換える。
 *
 * 編集とコミットと PR は**結果が返って成功したとき**に数える（断られた編集・失敗したコミットを数えない）。
 * レビューは始まった時点で数える（終わりを示す行が無い）。
 *
 * @param {ReturnType<typeof createStage>} state
 * @param {object} entry 会話ログの1行
 */
export function feedStage(state, entry) {
  if (!entry || !isMainline(entry)) return;

  if (entry.type === 'assistant') {
    for (const use of toolUses(entry)) {
      if (use.name === 'Skill') {
        if (isReviewSkill(use.input?.skill)) state.stage = 'reviewing';
        continue;
      }
      const next = stageOfUse(use, state.ignore);
      if (next && typeof use.id === 'string') state.pending.set(use.id, next);
    }
    return;
  }

  for (const res of toolResults(entry)) {
    const next = state.pending.get(res.id);
    if (!next) continue;
    state.pending.delete(res.id);
    if (!res.isError) state.stage = next;
  }

  const slash = slashCommandOf(entry);
  if (slash && isReviewSkill(slash.command)) state.stage = 'reviewing';
  if (isUserPrompt(entry) && REVIEW_HANDOFF_RE.test(textOf(entry))) state.stage = HANDOFF_REVIEW;
}

/**
 * 札に出す語。プランモードは「いまのモード」そのものなので、過去の手がかりより強い。
 * 例外は引き継ぎで始まったレビュー（`HANDOFF_REVIEW`）。
 *
 * @param {string|null} stage ログから読んだ最後の手がかり
 * @param {string|null} permissionMode いまの権限モード
 * @returns {string|null} `STAGE_LABELS` の鍵。手がかりが無ければ null
 */
export function stageOf(stage, permissionMode) {
  if (stage === HANDOFF_REVIEW) return 'reviewing';
  return permissionMode === 'plan' ? 'planning' : stage ?? null;
}
