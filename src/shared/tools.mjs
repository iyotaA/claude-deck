/**
 * ツール呼び出しを一行で説明する。
 *
 * 「何をしようとしたのか」が分かればよい。引数の全体を見せる場所ではない。
 *
 * もとは state.mjs（一覧の「何を待っているか」）と digest.mjs（詳細の時系列）に
 * 別実装があり、Bash の優先順まで食い違っていた。同じものを2つ持つ理由が無いのでまとめた。
 *
 * まとめるときに揃えた2点:
 *
 *  - Bash / PowerShell は description を優先する。
 *    どちらも人が読むための一行で、description があるならそれが一番分かりやすい。
 *    無ければ command に落ちるので、表示が消えることはない
 *  - Skill の引数は括弧で囲む。スキル名との境目が分かるようにするため
 */
import { oneLine } from './text.mjs';

/** 一行説明の長さの上限。これ以上あっても読まないため。 */
export const MAX_DETAIL = 400;

/**
 * 長く走ってもおかしくないツール。
 *
 * 入れる基準は「**長さがツール自身では決まらないもの**」だけ。
 * 外のコマンド・ネットワーク・別のエージェントに時間を握られているものが対象で、
 * 「たまに遅い」を理由に足していくとリストが判定の役に立たなくなる。
 *
 * 実測（上位10ログ・7,432往復）。
 *
 * | 群 | n | ≥15s | ≥60s |
 * |---|---|---|---|
 * | ここに入っているもの | 3,798 | 258 | 59 |
 * | 入っていないもの | 3,608 | 43 | **0** |
 *
 * 入れなかったもの。数字だけ残しておく（次に足す候補の順になる）。
 *
 *  - `Grep` … 596件中19件が15秒超・最大27秒。入れれば短い側の15秒超が 43 → 24 に減る
 *  - `ToolSearch` … 最大8秒
 *  - `Skill` … 最大1.8秒
 *  - `TaskCreate` / `TaskUpdate` / `TaskStop` … p90 < 300ms。だから `Task*` を前置で拾わない
 *
 * `Monitor` は実測3件と薄いが、条件が満たされるまで待つ道具なので入れてある。
 */
export const LONG_RUNNING_TOOLS = new Set([
  'Bash', 'PowerShell', 'Task', 'Agent', 'TaskOutput', 'WebSearch', 'WebFetch', 'Monitor',
]);

/**
 * そのツールは長く走ってもおかしくないか。
 *
 * `mcp__` は前置で拾う。名前をこちらが知らないまま増えるうえ、
 * 全部が別プロセスかネットワーク越しなので、個別に測る意味が無い。
 *
 * @param {string|null} name ツール名
 */
export function isLongRunningTool(name) {
  if (typeof name !== 'string') return false;
  return LONG_RUNNING_TOOLS.has(name) || name.startsWith('mcp__');
}

/**
 * @param {string} name ツール名
 * @param {object|null} input そのツールへの入力
 * @param {number} max 説明の最大の長さ
 * @returns {string|null} 説明できる材料が無ければ null
 */
export function describeTool(name, input, max = MAX_DETAIL) {
  const it = input ?? {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return oneLine(it.description || it.command, max);
    case 'Edit':
    case 'Write':
    case 'Read':
    case 'NotebookEdit':
      return oneLine(it.file_path, max);
    case 'Grep':
      return oneLine(it.pattern ? `${it.pattern}${it.path ? ` in ${it.path}` : ''}` : null, max);
    case 'Glob':
      return oneLine(it.pattern, max);
    case 'Skill':
      return oneLine(it.skill ? `${it.skill}${it.args ? ` (${it.args})` : ''}` : null, max);
    case 'Agent':
    case 'Task':
      return oneLine(it.description, max);
    case 'AskUserQuestion': {
      // 何を聞かれて止まっているのかが知りたい情報。1問目だけで足りる
      const q = Array.isArray(it.questions) ? it.questions[0] : null;
      return oneLine(q?.question, max);
    }
    case 'ExitPlanMode':
      // 入力は {plan} だけ。既定の枝は description / file_path / command / url を見るので
      // すべて undefined になり、プラン承認待ちの「何を待っているか」が空だった
      return oneLine(it.plan, max);
    case 'WebFetch':
      return oneLine(it.url, max);
    default:
      return oneLine(it.description || it.file_path || it.command || it.url, max);
  }
}

/**
 * 札の日本語。**語彙の出どころはここ1つ**（`listSessions` の `meta.riskLabels` で画面へ配る）。
 * 状態ラベル（`STATE_LABELS` → `meta.stateLabels`）と同じ約束で、画面に書き写さない。
 *
 * `readonly` の tip に「安全という意味ではありません」を入れてあるのは、札が無い操作や
 * 読むだけの操作を「問題ない」と読まれないため。札は操作の種類を言うだけ。
 */
export const RISK_LABELS = Object.freeze({
  irreversible: Object.freeze({
    text: '取り返しがつかない',
    tip: '強制削除・push・マージ・公開など、戻せない操作',
  }),
  outward: Object.freeze({
    text: '外へ出す',
    tip: 'PR やコメントの作成、POST など、外へ送る操作',
  }),
  readonly: Object.freeze({
    text: '読むだけ',
    tip: '読むだけの操作。安全という意味ではありません',
  }),
});

/** 読むだけの種類のツール（方針）。Bash は `>` で書けるので、ここには入れず判定もしない。 */
const READONLY_TOOLS = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']);

/**
 * git と動詞のあいだに置けるグローバルオプション（`git -C <path> push`・`git -c k=v push`）。
 *
 * 後ろの枝（値を取らない旗）から、値を取る4つを**先読みで外してある**。外さないと `-C` を
 * 「値つき」とも「旗だけ」とも読めて、`git -C -c -C -c …` と並ぶだけで試す道が指数で増える。
 * 旗の形も `--?[a-z-]+` と書かない（2つ目のハイフンをどちらが取るかで、`--a` が2通りに読める）。
 * 判定は一覧の毎秒経路でも走るので、1行でサーバーごと固まる。
 */
const GIT = String.raw`\bgit(?:\s+(?:-C|-c|--git-dir|--work-tree)(?:\s+|=)\S+|\s+(?!(?:-C|-c|--git-dir|--work-tree)(?:\s|=))-[a-z-]+)*\s+`;

/**
 * 取り返しがつかない操作の表（方針。実測ではない）。
 * 手元の変更を捨てる・履歴や外の状態を書き換える・公開する、のどれか。
 * 通常の `git commit` や `rm file`（-r 無し）は戻せる／範囲が狭いので入れない。
 */
const IRREVERSIBLE_RES = [
  new RegExp(`${GIT}push(?![-\\w])`, 'i'),
  new RegExp(`${GIT}reset\\b.*--hard\\b`, 'i'),
  new RegExp(`${GIT}clean\\b.*(?:\\s-[a-z]*f|\\s--force\\b)`, 'i'),
  new RegExp(`${GIT}branch\\b.*\\s-D\\b`),
  /\brm\s+(?:\S+\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*\b|--recursive\b)/,
  /\bRemove-Item\b.*-Recurse\b/i,
  /\b(?:del|rd|rmdir)\s+(?:\S+\s+)*?\/s\b/i,
  /\bgh\s+pr\s+merge\b/i,
  /\bgh\s+release\s+(?:create|delete|upload)\b/i,
  /\bgh\s+repo\s+delete\b/i,
  /\bnpm\s+publish\b/i,
  /\bDROP\s+(?:TABLE|DATABASE)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
];

/**
 * 外へ出す操作の表（方針）。相手に届く・外のサービスの状態を変える。消せることもあるが、通知や記録が先に飛ぶ。
 * `gh api` は -X が POST 系か、-f / -F（フィールドを付けると POST になる）のとき。
 * ただし `gh api graphql` は読み取りも -f で送るので、`mutation` を含むときだけ当てる（別の式で見る）。
 */
const OUTWARD_RES = [
  /\bgh\s+pr\s+(?:create|comment|review|edit)\b/i,
  /\bgh\s+issue\s+(?:create|comment|edit|close)\b/i,
  /\bgh\s+api\b(?!\s+graphql\b)(?=.*(?:(?:-X|--method)[\s=]*(?:POST|PATCH|PUT|DELETE)\b|\s-[fF]\s|\s--(?:raw-)?field\b))/i,
  /\bgh\s+api\s+graphql\b(?=.*\bmutation\b)/i,
  /\bcurl\b(?=.*(?:-X\s*(?:POST|PUT|PATCH|DELETE)\b|\s-d\s|\s-d\S|\s--data\S*|\s-F\s|\s-F\S))/i,
  /\b(?:Invoke-RestMethod|Invoke-WebRequest)\b.*-Method\s+(?:Post|Put|Patch|Delete)\b/i,
  /\bSend-MailMessage\b/i,
];

/**
 * MCP ツールの動詞の表（方針。サーバーが増えても名前から決められるよう、語で引く）。
 * 実際に使われている MCP の名前（slack_send_message / get_issue / delete_branch ほか）から拾った。
 */
const MCP_VERBS = {
  irreversible: new Set(['delete', 'remove', 'trash', 'purge', 'drop']),
  outward: new Set(['send', 'post', 'add', 'create', 'update', 'publish', 'share', 'upload', 'schedule', 'reply', 'comment', 'merge']),
  readonly: new Set(['get', 'list', 'read', 'search', 'count', 'query', 'find', 'fetch', 'describe']),
};

/**
 * コマンド文字列を、`&&` `||` `;` `|` と改行で1つずつのコマンドに割る。
 * 引用の中の区切りは見分けない（誤検知は札が余計に点く側に倒れる）。
 *
 * @param {string} command Bash / PowerShell の command
 * @returns {string[]} 空を除いたコマンドの並び
 */
function splitCommand(command) {
  return command.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * コマンド文字列の札。irreversible を outward より優先する。
 *
 * @param {string} command Bash / PowerShell の command
 * @returns {'irreversible'|'outward'|null}
 */
function commandRisk(command) {
  const parts = splitCommand(command);
  if (parts.some((p) => IRREVERSIBLE_RES.some((re) => re.test(p)))) return 'irreversible';
  if (parts.some((p) => OUTWARD_RES.some((re) => re.test(p)))) return 'outward';
  return null;
}

/**
 * MCP ツールの札。名前を語（`_` `-` 区切りと camelCase）に割り、**最初に動詞の表に当たった語**で決める。
 * 先頭だけを見ると `slack_read_channel` が落ち、どれか1つでも当たりにすると `get_send_status` が
 * outward になる。最初の動詞が「何をするツールか」を言っていることが多い。
 *
 * @param {string} tool サーバー名を除いたツール名
 * @returns {'irreversible'|'outward'|'readonly'|null} 動詞が無ければ null
 */
function mcpRisk(tool) {
  const words = tool.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/);
  for (const w of words) {
    for (const [risk, set] of Object.entries(MCP_VERBS)) {
      if (set.has(w)) return risk;
    }
  }
  return null;
}

/**
 * 止まっている操作の「取り返しのつかなさ」の札。
 *
 * - `irreversible` … 手元の変更や外の状態を、あとから戻しにくいもの（強制削除・push・マージ・公開など）
 * - `outward` … 外へ何かを出す・書き込むもの（PR やコメントの作成、POST など）。消せることもあるが、相手に届く
 * - `readonly` … 読むだけの種類のツール
 * - `null` … どれにも当てはまらない（**「安全」という意味ではない**）
 *
 * **操作の種類を言うだけで、安全とは言わない。** Edit / Write は null のまま
 * （手元のファイルを書き換えるが git で戻せることが多く、札を付けると毎回点く）。
 * Bash の readonly 判定はしない（`>` のリダイレクトで書けるので、読むだけと言い切れない）。
 * 返す語の集合は `RISK_LABELS` のキーと一致させる（テストで見ている）。
 *
 * Bash は文字列の中の `git push`（`echo "git push"` など）も拾う。引用の解析まではしない。
 * 誤検知は「手を止めて見るべき札が余計に点く」側に倒れるので、無理に潰していない。
 *
 * @param {string|null} name ツール名
 * @param {object|null} input そのツールへの入力
 * @returns {'irreversible'|'outward'|'readonly'|null}
 */
export function riskOf(name, input) {
  if (typeof name !== 'string') return null;

  if (name === 'Bash' || name === 'PowerShell') {
    const command = typeof input?.command === 'string' ? input.command : '';
    return commandRisk(command);
  }
  if (READONLY_TOOLS.has(name)) return 'readonly';
  if (name.startsWith('mcp__')) return mcpRisk(name.slice(name.lastIndexOf('__') + 2));
  return null;
}
