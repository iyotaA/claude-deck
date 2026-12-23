/**
 * 一覧の組み立て。
 *
 * 登録簿（稼働中）と会話ログの索引（終了済みを含む）を突き合わせる。
 *
 * 終了セッションを拾うのに history.jsonl は使わない。
 * 「登録簿に無い ＋ ログの mtime が直近」で十分に判別でき、
 * cwd もタイトルもログ自体から取れるため。
 */
import { readRegistry } from '../read/registry.mjs';
import { indexTranscripts, readTail } from '../read/transcript.mjs';
import { countSubagents } from '../read/subagents.mjs';
import { readTasks } from '../read/tasks.mjs';
import { deriveState, STATE_RANK, STATE_LABELS, STATE_BLOCKING } from '../parse/state.mjs';
import { extractMeta } from '../parse/meta.mjs';
import { lastQuestionOf } from '../parse/ask.mjs';
import { STAGE_LABELS, stageOf } from '../parse/stage.mjs';
import { RISK_LABELS } from '../shared/tools.mjs';
import { isDirectorCwd } from '../shared/appdata.mjs';
import { identity, stateFields } from './shape.mjs';
import { createStageTracker } from './stages.mjs';

/** 終了セッションを一覧に残す期間。 */
export const RECENT_MS = 24 * 60 * 60 * 1000;
/** 一覧に載せる最大件数。 */
const MAX_ROWS = 60;

/** 稼働中のセッションの工程。読んだ位置を覚えておくので、1つを使い回す。 */
const stages = createStageTracker();

/**
 * TODO の進みを一覧の行に載せる形へ畳む。**判断だけ。I/O を持たない。**
 *
 * 作業台の行に「4/7・テストを流しています」と添えるためのもの（UI レビューの段7。
 * ボール板の代わりに、作業中の行へ足すことにした）。
 *
 * - 取り消しは数から外す（やらないと決めたものを「残り」に数えない）
 * - 1件も無ければ null（0 と「TODO を使っていない」を同じ顔にしない）
 * - `doing` は進行中の項目の言い方（activeForm）。無ければ件名。進行中が無ければ null
 *
 * @param {{items: Array<object>, counts: object}} tasks readTasks の戻り
 * @returns {{done: number, total: number, doing: string|null}|null}
 */
export function todoSummary(tasks) {
  const items = Array.isArray(tasks?.items) ? tasks.items : [];
  const live = items.filter((t) => t.status !== 'cancelled');
  if (live.length === 0) return null;
  const done = live.filter((t) => t.status === 'completed').length;
  const now = live.find((t) => t.status === 'in_progress');
  return {
    done,
    total: live.length,
    doing: now ? (now.activeForm ?? now.subject ?? null) : null,
  };
}

/** 一覧の1行を作る。 */
async function buildRow({ registry, transcript, now }) {
  const tail = transcript ? await readTail(transcript.file) : { entries: [], parseErrors: 0, mtimeMs: 0, size: 0 };
  const entries = tail.entries ?? [];
  const meta = extractMeta(entries);
  // meta が先。**この順を入れ替えない**（入れ替えると追加の走査が1回増える）
  const state = deriveState({ registry, tail, now, permissionMode: meta.permissionMode });
  const sessionId = registry?.sessionId ?? transcript?.sessionId ?? null;

  // サブエージェントを使ったか。<セッションID>/ が無ければ子も無いので readdir を出さずに 0 と決める。
  // 索引を作ってからここまでの間にディレクトリができた場合は、その回だけ 0 に見える（次の更新で出る）。
  // ログそのものが無いセッション（立ち上げ直後）は 0 ではなく不明
  const subagentCount = transcript
    ? (transcript.hasSessionDir ? await countSubagents(transcript.file, sessionId) : 0)
    : null;

  // TODO の進み。**動いているセッションだけ読む**（いつも数本。終わったものは作業台の行に出さない）。
  // tasks/<id>/ の小さな JSON を読むだけなので、末尾 64KB の経路は変わらない
  const todo = registry && sessionId ? todoSummary(await readTasks(sessionId)) : null;

  return {
    // 詳細と共通の項目。ずれると同じセッションが2つの顔を持つので shape.mjs にまとめてある
    ...identity({ registry, meta, sessionId, transcript }),
    ...stateFields(state),

    // ここから下は一覧だけが使う項目
    nameSource: registry?.nameSource ?? null,
    lastPrompt: meta.lastPrompt ?? meta.lastUserPrompt ?? null,
    lastAssistantText: meta.lastAssistantText,
    // 返信待ちのうち「質問している」ものの、その質問の1行。返信待ち以外は必ず null。
    // もう読んである tail.entries だけを使う（追加の読みは無い）
    question: state.kind === 'awaiting-reply' ? lastQuestionOf(entries) : null,
    // 呼んだスキルだけ。打ったスラッシュコマンド（meta.commands）はここに載せない。
    // 大半が /clear で、一覧のタグとしては読み方を変えない。
    // 毎秒返る応答なので、画面が使わない値を持たせない
    skills: meta.skills,
    // 末尾 64KB に出てきた呼び出しの記録。直近しか映らないので件数の根拠にはしない
    agents: meta.agents.slice(-3),
    // 記録ファイルの実数。上の agents とは別物で、こちらが「使ったか否か」の答え
    subagentCount,
    // TODO の進み（todoSummary）。動いているセッションだけ。無ければ null
    todo,
    // いまの工程（parse/stage.mjs の STAGE_LABELS の鍵）。動いているセッションだけ。
    // 手がかりが無い・まだ読み終えていないときは null で、札を出さない
    stage: registry?.alive === true && transcript
      ? stageOf(stages.get(transcript), meta.permissionMode)
      : null,
    parseErrors: tail.parseErrors ?? 0,
    logFile: transcript?.file ?? null,
    logSize: transcript?.size ?? null,
    hasLog: Boolean(transcript),
    // /clear した直後の残骸ログを一覧から外すための目印。
    // 中身が「/clear の1行だけ」というファイルが projects 配下に残るため
    substantive: Boolean(meta.model || meta.lastUserPrompt || meta.title),
  };
}

/**
 * 並び替え用に idleMs を数値へ落とす。
 *
 * null は「取れなかった」であって 0 ではない。
 * 0 に丸めると最も新しいものとして先頭に出てしまうため、末尾へ寄せる。
 *
 * @param {{idleMs: number|null}} row
 * @returns {number}
 */
function idleForSort(row) {
  return row.idleMs ?? Number.POSITIVE_INFINITY;
}

/**
 * 並び替え用に startedAt を数値へ落とす。
 *
 * idleForSort と同じく、取れなかったものは 0 ではなく末尾へ寄せる。
 *
 * @param {{startedAt?: number|null}} row
 * @returns {number}
 */
function startedForSort(row) {
  return Number.isFinite(row.startedAt) ? row.startedAt : Number.POSITIVE_INFINITY;
}

/**
 * 一覧の並び順を決める。
 *
 * **比較器をここ1箇所に置く。** `server.mjs` が実行中のセッションを重ねたあと
 * 並べ直す必要があるので、そちらへ写すと同じ規則が2箇所に生きることになる。
 *
 * **動いているものは、同じ状態の中で始めた順に固定する。**
 * 前は「動きが新しい順」（idleMs）で並べていた。2本が同時に動いていると
 * 毎秒のように上下が入れ替わり、押そうとした行が直前に動いて
 * 別のセッションを開いてしまう（実測：2秒おきに撮った画面で順番が逆転していた）。
 * 並びが動くのは「作業中 → 承認待ち」のように**状態が変わったときだけ**にする。
 * 状態の順（STATE_RANK）は先に効くので、ボールの所在で上下する作りは変わらない。
 *
 * 終了済みだけは今までどおり新しい順。もう動かないので入れ替わりが起きず、
 * 直近に終わったものを上に置くほうが探しやすい。
 *
 * 最後の比較を sessionId にするのは、startedAt が同じ・不明どうしでも
 * 毎回同じ順を返すため（ここが揺れると、固定した意味が無くなる）。
 *
 * 受け取った配列をその場で並べ替えて返す（`Array.prototype.sort` と同じ）。
 *
 * @param {Array<object>} rows 並べる行
 * @returns {Array<object>} 同じ配列
 */
export function sortRows(rows) {
  return rows.sort((a, b) => {
    const rank = (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9);
    if (rank !== 0) return rank;
    // 取れないものは「不明」なので末尾に置く（0 と混ぜない）。
    // Infinity どうしの引き算は NaN になるので、差ではなく大小で比べる
    const [x, y] = a.state === 'ended'
      ? [idleForSort(a), idleForSort(b)]
      : [startedForSort(a), startedForSort(b)];
    if (x !== y) return x < y ? -1 : 1;
    return String(a.sessionId ?? '').localeCompare(String(b.sessionId ?? ''));
  });
}

/**
 * 行から数を数える。
 *
 * `sortRows` と同じ理由でここに置いてある。合流のあとに数え直さないと、
 * 数だけが合流前のまま残る。読んでいるのは画面の左のレールのバッジ（`meta.counts` から数える
 * `renderRailBadge`）と `cli.mjs` の「あなた待ち」（`meta.needsYou`）。
 *
 * @param {Array<object>} rows 数える行
 * @returns {{live:number, needsYou:number, counts:object}}
 */
export function summarizeRows(rows) {
  const counts = {};
  for (const row of rows) counts[row.state] = (counts[row.state] ?? 0) + 1;
  return {
    live: rows.filter((r) => r.alive).length,
    // 数えるのは「答えないと1行も進まない」ものだけ。返信待ちは ball が master でも入れない。
    // `=== true` で見るのは、台帳側が項目を足し忘れた将来でも undefined を「数えない」に倒すため
    needsYou: rows.filter((r) => r.blocking === true).length,
    counts,
  };
}

/**
 * 一覧を作る。
 *
 * @param {number} now
 * @returns {Promise<{rows: Array, meta: object}>}
 */
/**
 * @param {number} [now] いまの時刻
 * @param {{keep?: Set<string>}} [opts] keep は古くても・上限を超えても必ず入れるセッション
 *   （ピンを付けたもの。src/marks の keepIds）。**任意の引数として足しただけで、応答の形は変えない**
 */
export async function listSessions(now = Date.now(), { keep = null } = {}) {
  const [{ entries: registered, readErrors }, index] = await Promise.all([
    readRegistry(),
    indexTranscripts(),
  ]);

  // まとめ役（src/director/）は走っているあいだだけ登録簿に出る。利用者のセッションではないので外す
  const registryEntries = registered.filter((r) => !isDirectorCwd(r.cwd));

  for (const [sessionId, rec] of index) rec.sessionId = sessionId;

  const jobs = [];
  const claimed = new Set();

  for (const registry of registryEntries) {
    claimed.add(registry.sessionId);
    jobs.push({ registry, transcript: index.get(registry.sessionId) ?? null });
  }

  // 登録簿に無く、直近で動いていたログ＝終了済みセッション
  const ended = [];
  // ピンを付けた終了済み。**期間（RECENT_MS）にも上限（MAX_ROWS）にも数えない。**
  // 外すまで作業台に残すと決めたもの（作者の判断 2026-10-15）。数えると、終了済みが多い日に
  // ピンのほうが押し出される
  const kept = [];
  for (const [sessionId, rec] of index) {
    if (claimed.has(sessionId)) continue;
    if (keep?.has(sessionId)) {
      kept.push(rec);
      continue;
    }
    if (now - rec.mtimeMs > RECENT_MS) continue;
    ended.push(rec);
  }
  ended.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const rec of [...kept, ...ended.slice(0, MAX_ROWS)]) {
    jobs.push({ registry: null, transcript: rec });
  }
  // **切ったことを数える。** 終了済みが多い日に「あるはずの行が無い」になるのに、
  // 画面からは理由が分からなかった。`/api/archive` と `/api/usage` は
  // `scanLimited` で正直に返しているので、ここもそれに揃える
  const endedOmitted = Math.max(0, ended.length - MAX_ROWS);

  const built = await Promise.all(jobs.map((job) => buildRow({ ...job, now })));
  // 稼働中は中身が薄くても必ず出す（立ち上げ直後がこれに当たる）。
  // 終了済みで中身が無いものは /clear の残骸なので落とす
  const rows = built.filter((row) => row.alive || row.substantive);

  sortRows(rows);

  return {
    rows,
    meta: {
      now,
      ...summarizeRows(rows),
      // 画面側にラベルの日本語を持たせないために毎回そのまま渡す。
      // 6件しかないので量は問題にならない
      stateLabels: STATE_LABELS,
      // 札の日本語。状態ラベルと同じく、語彙の出どころはサーバー1つ（画面に書き写さない）
      riskLabels: RISK_LABELS,
      stageLabels: STAGE_LABELS,
    stateBlocking: STATE_BLOCKING,
      registryReadErrors: readErrors,
      transcriptsIndexed: index.size,
      // 一覧に載せる上限と、そこで落ちた終了済みの数。
      // **0 のときも出す** ―― キーごと消すと「切られたのか、この版が数えないのか」が
      // 区別できない（0 と不明を分ける）。行き先は書庫だと画面が案内できる
      rowsMax: MAX_ROWS,
      endedOmitted,
    },
  };
}
