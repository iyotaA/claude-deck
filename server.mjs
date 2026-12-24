#!/usr/bin/env node
/**
 * ClaudeDeck のサーバ。
 *
 * 外部パッケージは使わない。node:http だけで静的配信・JSON API・SSE を行う。
 *
 * listen は 127.0.0.1 のみに固定する。
 * 会話ログには業務内容が入るため、社内ネットからは見えてはいけない。
 */
import http from 'node:http';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { listSessions, sortRows, summarizeRows } from './src/view/sessions.mjs';
import { getSessionDetail } from './src/view/detail.mjs';
import { listArchive, parseArchiveQuery } from './src/view/archive.mjs';
import { buildSkillIndex, skillIndexState } from './src/read/skills.mjs';
import { getRawEntry } from './src/view/entry.mjs';
import { getSubagentDetail } from './src/view/subagent.mjs';
import { getSessionBaseline, getSessionUsage, listUsage, parseUsageQuery } from './src/view/usage.mjs';
import { listToday, parseTodayQuery } from './src/view/today.mjs';
import { focusTerminal } from './src/os/focus.mjs';
import { claudeInfo, killTreeSync, probeClaude } from './src/os/claude.mjs';
import { createNotifier, FLUSH_MS } from './src/notify/index.mjs';
import { loadNotifyConfig } from './src/notify/config.mjs';
import { validateSettings, writeSettings } from './src/notify/settings.mjs';
import { createRunner } from './src/run/index.mjs';
import { mergeRuns } from './src/run/merge.mjs';
import {
  allowedModes, runDirsFromEnv, BYPASS_MODE, DEFAULT_PERMISSION_MODE, PERMISSION_MODE_LABELS,
  EFFORTS, DEFAULT_BUDGET_USD, BUDGET_MIN_USD, BUDGET_MAX_USD, PROMPT_MAX, checkModel,
} from './src/run/spec.mjs';
import {
  RUN_DIRS_MAX, addRunDir, checkRunDir, dirExists, loadRunDirs, removeRunDir, saveRunDirs,
} from './src/run/dirs.mjs';
import { applyRunDefaults, loadRunDefaults, saveRunDefaults } from './src/run/defaults.mjs';
import { loadUpdateState, parseUpdateState } from './src/update/state.mjs';
import { loadStartupState, parseStartupState } from './src/startup/state.mjs';
import { isTrustedWrite, isLocalAuthority } from './src/shared/origin.mjs';
import { decidePortClash, VIA_LAUNCHER, VIA_MANUAL } from './src/shared/portclaim.mjs';
import { VERSION } from './src/shared/appinfo.mjs';
import {
  resolvePortFile, hasPortFileFlag, writePortFile, removePortFile,
} from './src/shared/portfile.mjs';
import { sessionsDir, projectsDir, configDir } from './src/read/paths.mjs';
import { errText } from './src/shared/text.mjs';
import {
  loadMarks, saveMarks, validateMark, applyMark, withMarks, keepIds,
} from './src/marks/index.mjs';
import { loadGoals, saveGoals, applyGoal, GOAL_LIMITS } from './src/goals/index.mjs';
import { createDirector } from './src/director/index.mjs';
import { buildMaterial, pickRows } from './src/director/brief.mjs';
import { readSaid } from './src/view/said.mjs';
import { getHandoff } from './src/view/handoff.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, 'public');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4317;
/** 書き込みの本文の上限。設定は小さい JSON しか来ない。 */
const BODY_MAX = 8 * 1024;
/**
 * ゴールの窓口だけの上限。題・目的・やらないこと・完了条件20個を全部上限まで日本語で書くと
 * 約 19KB。余らせて 32KB
 */
const GOAL_BODY_MAX = 32 * 1024;
/**
 * 実行の窓口だけの上限。
 *
 * **全体（BODY_MAX）を上げない。** 1本の定数を上げると、緩めた覚えのない口まで緩む。
 * 指示文は PROMPT_MAX（64,000 文字）まで受けるので、日本語（UTF-8 で1文字3バイト）でも
 * 最悪 192KB。他の項目を足してここに収まる。
 */
const RUN_BODY_MAX = 256 * 1024;
/**
 * 許可要求に答える窓口だけの上限。
 *
 * 選んだ札のほとんどは短いが、質問の「その他（自分で書く）」は
 * 台帳が1問 2000 文字まで受ける（`ASK_ANSWER_MAX`）。上限の質問8件（`PENDING_MAX` ではなく
 * `ASK_QUESTIONS_MAX`）が全部それだと、日本語（UTF-8 で1文字3バイト）で 48KB になる。
 *
 * **`BODY_MAX`（8KB）のままにしない。** 足りないと、断りが「HTTP 400」としか出ず、
 * 書いた本人には何が起きたか分からない。**`RUN_BODY_MAX`（256KB）にも寄せない。**
 * ここへ来るのは選んだ札だけで、指示文は来ない。
 */
const ANSWER_BODY_MAX = 64 * 1024;

/**
 * 実際に listen できたポート。
 *
 * 埋まっていると +1 してずらすので、起動前には決まらない。
 * 書き込みの門番が host と origin を照合するのに要る。
 */
let boundPort = 0;
/** 取りこぼし対策の定期確認。fs.watch が効かない環境でもこれで動く。 */
const POLL_MS = 2000;
/**
 * 誰も見ていないときの確認の間隔。
 *
 * **止めない。** `fs.watch` が効かない置き場所（ネットワーク越しなど）では、
 * この定期確認だけが変化に気づく手段になる。止めると、久しぶりに窓を開けたときに
 * 最初の1回が空振りして「動いていない」ように見える。
 *
 * 30秒にしてあるのは、窓を開けた瞬間に `refresh(true)` が走る（`stream.js` が
 * つなぎに来る）ので、**この間隔が体感に出るのは通知だけ**だから ――
 * そしてその通知が有効なときは、そもそもここへ落ちない。
 */
const IDLE_POLL_MS = 30000;
/** 誰も見ていないあいだに空振りした回数。`IDLE_POLL_MS` ぶん貯まったら1回引く */
let idleTicks = 0;
/** 変更通知が連続で飛んでくるのをまとめる。 */
const DEBOUNCE_MS = 250;
/**
 * スキルの索引を追いつかせにいく間隔。
 *
 * **索引が古くなると、絞り込みが 0 件になる**（`view/archive.mjs` は索引の無いものを
 * 全件に化けさせない ―― 絞ったつもりで全部出るほうが危ないため）。
 * ところが `buildSkillIndex()` を呼ぶ場所が立ち上げの1回しか無く、
 * **プロセスの中に「2回目」が存在しなかった。**
 * このアプリはログオン時の自動起動で何日も立ちっぱなしになるので、
 * 起動後に生まれたセッションはスキルで永久に引けない状態だった。
 *
 * 60 秒にしてあるのは、書庫は絞り込みやページ送りのたびに引かれるから。
 * 差分更新そのものは安い（変わったものだけ読み直す。実測で 2 本 / 1 秒）が、
 * 押すたびに全件の印を突き合わせる意味は無い。
 */
const SKILL_REINDEX_MS = 60000;

const argv = process.argv.slice(2);
const args = new Set(argv);
const noOpen = args.has('--no-open');
/**
 * 実ポートを置いておく紙の場所。
 *
 * ランチャと autostart.mjs は `--port-file <path>` で明示してくる。
 */
const portFile = resolvePortFile(argv);
/**
 * その紙を書く役目かどうか。
 *
 * `--port-file` を渡された起動だけが書き、畳むときに消す。
 * 渡されていない起動（開発側の `npm start`）は場所こそ同じだが、触らない。
 *
 * 紙は1枚しかないので、触る主体を絞らないと2本立ったときに取り合う。
 * 実際に踏んだ形は「インストール版が 4317 で動いているのに紙だけ消えている」で、
 * 開発側を Ctrl+C したときの後始末が、相手の紙を巻き添えにしていた。
 * 起動側は /api/health で裏を取るので無事だったが、
 * PID を紙から読む `ClaudeDeck.exe --stop` は止められなくなる。
 */
const writesPortFile = hasPortFileFlag(argv);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

/**
 * JSON を1本返す。**キャッシュさせない**（毎秒変わるものを配るため）。
 *
 * @param {object} res 応答
 * @param {number} status HTTP の番号
 * @param {object} body そのまま JSON にする中身
 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/** public 配下のファイルを返す。パスは外に出られないよう正規化してから確認する。 */
async function serveStatic(res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    // decodeURIComponent は壊れた %（/%ZZ など）で URIError を投げる。
    // ここを素通ししていたころは、その例外が拾われずにプロセスごと落ちていた。
    // GET なので書き込みの門番を通らず、他所のページの <img src> だけで撃てる
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('bad request');
    return;
  }
  const target = path.resolve(publicDir, rel);
  if (target !== publicDir && !target.startsWith(publicDir + path.sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  try {
    const data = await fsp.readFile(target);
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'content-length': data.length,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
}

/* ---------------------------------------------------------------- 一覧の配信 */

const clients = new Set();
/**
 * 回答待ちを Slack と Windows の通知へ知らせる係。
 *
 * 設定が無ければ全部が空振りになるので、有効かどうかをここで分岐しない。
 * 起動時に1回だけ設定を読む（毎秒の経路で fs を叩かないため）。
 *
 * ランチャ経由かどうかで、Windows の通知の差出人（登録した ClaudeDeck か PowerShell か）と
 * 押した先（claude-deck:// か http://）が変わる。判定の出どころは launcherPath() の1つ
 */
const notifier = createNotifier({ viaLauncher: Boolean(launcherPath()) });
/**
 * ピン留めとメモ（%LOCALAPPDATA%ClaudeDeckmarks.json）。起動時に1回読み、
 * 画面から変えたら書いてここも差し替える。毎秒の経路で fs を叩かない（通知の設定と同じ）
 */
let marks = loadMarks();
/**
 * 画面から起こしたセッションの係。
 *
 * 一覧（`view/`）とは別の経路。合流させるのは `refresh()` の仕事で、
 * ここは「起こす・書く・止める」と速報の配り先だけを持つ。
 */
const runner = createRunner();
/** まとめ役。押されたときに1回だけ claude を呼ぶ */
const director = createDirector();
/** 走っているまとめ。重ねて押されたら相乗りさせる（2回ぶんの枠を使わない） */
let briefing = null;
/**
 * まとめ役の画面に出すもの。`last` は最後の答え、`askingSince` は聞きはじめた時刻、`error` は直前の失敗。
 * **メモリにだけ持つ**（会話の要約なので紙に残さない）。サーバーが持つのは、読み込み直しても
 * 別の窓で開いても、もう一度枠を使わずに同じ答えを見返せるようにするため
 */
let directorState = { last: null, askingSince: null, error: null };
let lastPayload = null;
let lastSerialized = '';
let refreshTimer = null;
let refreshing = false;
let pendingRefresh = false;

/**
 * スキルの索引を追いつかせにいく。**待たない。投げっぱなしにする。**
 *
 * 呼ぶのは書庫を引いたときだけ。一覧（毎秒走る）からは呼ばない
 * ―― あちらに重い処理を足さないのがこのプロジェクトの線で、
 * スキルは書庫でしか使わないので、見に来た人がいるときだけ追いつけば足りる。
 *
 * 二重に走らせない手当ては3つ。`buildSkillIndex()` 自身が走行中なら同じ約束を返し、
 * ここでも `building` を見て降り、さらに前回から `SKILL_REINDEX_MS` 経つまでは投げない。
 *
 * **失敗したときは間隔を待たずに投げ直す**（`built` が false のまま `at` だけ進むと、
 * 一度転んだ索引が永久に作られなくなる）。
 */
function touchSkillIndex() {
  const st = skillIndexState();
  if (st.building) return;
  if (st.built && st.at && Date.now() - st.at < SKILL_REINDEX_MS) return;
  buildSkillIndex().catch(() => {});
}

/**
 * 一覧を1回組む。
 *
 * @returns {Promise<{rows:object[], meta:object}>} 行と、一覧の要約（画面の左のレールのバッジと cli.mjs が読む）
 */
async function computeSessions() {
  // ピンを付けたセッションは古くても入れる（keep）。ピンとメモは行に載せて返す。
  // 読む口は全部ここを通るので、混ぜる場所はここ1つ（mergeRuns を withRuns に置いたのと同じ考え）
  const { rows, meta } = await listSessions(Date.now(), { keep: keepIds(marks) });
  return { rows: withMarks(rows, marks), meta };
}

/**
 * 一覧に、この画面から起こしたぶんを重ねる。**ここが合成の場所。**
 *
 * `view/` と `run/` はお互いを import しない決まりなので、混ぜられるのはサーバーだけ。
 * 合流しないと、headless で起こしたセッションが走っている最中に「返信待ち」と出る
 * （登録簿に `status` のキーが無く、`deriveState` の2段目・3段目が効かないため）。
 *
 * **`computeSessions()` の中でやらない。** あちらは `allowedRunDirs()` も呼んでいて、
 * 合成行の cwd が起こせる場所の候補として跳ね返る形になる。読む口ごとにここを通す。
 *
 * 数え直しも要る。画面の左のレールのバッジは `meta.counts` しか見ていない（行からは数え直さない）。
 *
 * @param {{rows:Array<object>, meta:object}} payload `computeSessions()` の結果
 * @returns {{rows:Array<object>, meta:object}} 同じオブジェクト（その場で書き換える）
 */
function withRuns(payload) {
  try {
    payload.rows = sortRows(mergeRuns(payload.rows, runner.rows(), payload.meta.now));
    Object.assign(payload.meta, summarizeRows(payload.rows));
  } catch { /* 見送る。合流できなくても一覧そのものは出す */ }
  return payload;
}

/**
 * 一覧を作り直し、前回と違えば SSE で push する。
 *
 * 同時に何本も走らないよう直列化する。走っている間に来た要求は1回にまとめる。
 */
async function refresh(force = false) {
  if (refreshing) {
    pendingRefresh = true;
    return;
  }
  refreshing = true;
  try {
    // 実行の時計はここ1つ。`run/index.mjs` に setInterval を置かない。
    // 一覧が読めなかったときも沈黙の判定だけは進むよう、compute より先に呼ぶ。
    // try/catch は notifier と同じ理由で必須（実行側のバグで画面を空白にしない）
    try { runner.tick(); } catch { /* 見送る */ }

    // 合流は通知（observe）より**前**に置く。あとに置くと、走っている最中のものを
    // 「返信待ち」のまま見て、「回答待ちです」と Slack へ誤報を送ることになる
    const payload = withRuns(await computeSessions());

    // 通知は一覧より格下。ここで落とすと下の catch が broadcast('error') を出し、
    // 通知側のバグで画面が空白になる。この try/catch は任意ではなく必須
    try { notifier.observe(payload.rows, payload.meta.now); } catch { /* 見送る */ }

    // idleMs と now は毎回変わるので、差分判定からは外す。
    // これを入れると内容が同じでも毎回 push してしまう
    const serialized = JSON.stringify(payload.rows.map((r) => ({
      ...r,
      idleMs: undefined,
      lastActivityAt: undefined,
    })));

    lastPayload = payload;
    if (force || serialized !== lastSerialized) {
      lastSerialized = serialized;
      broadcast('sessions', payload);
    }
  } catch (err) {
    broadcast('error', { message: errText(err) });
  } finally {
    refreshing = false;
    if (pendingRefresh) {
      pendingRefresh = false;
      queueRefresh(0);
    }
  }
}

/**
 * 引き直しをまとめる。監視は1つの変更で何度も鳴るので、最後の1回だけ走らせる。
 *
 * @param {number} delay まとめる幅（ミリ秒）
 */
function queueRefresh(delay = DEBOUNCE_MS) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, delay);
}

/**
 * 一覧を見ている窓すべてへ1件流す。実行のぶんは `runBroadcast`（相乗りさせない）。
 *
 * @param {string} event イベント名（`sessions` / `tick` / `error`）
 * @param {object} data 中身
 */
function broadcast(event, data) {
  if (clients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(frame);
    } catch {
      clients.delete(res);
    }
  }
}

/**
 * 一覧の SSE。窓ごとに1本つながる。実行のぶんは `handleRunStream`。
 *
 * @param {object} req 要求
 * @param {object} res 応答
 */
function handleStream(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  clients.add(res);

  if (lastPayload) {
    res.write(`event: sessions\ndata: ${JSON.stringify(lastPayload)}\n\n`);
  } else {
    refresh(true);
  }

  // 経過時間の表示を進めるため、変化が無くても定期的に現在時刻だけ送る
  const tick = setInterval(() => {
    try {
      res.write(`event: tick\ndata: ${JSON.stringify({ now: Date.now() })}\n\n`);
    } catch {
      /* close 側で片付ける */
    }
  }, 1000);

  const close = () => {
    clearInterval(tick);
    clients.delete(res);
  };
  req.on('close', close);
  req.on('error', close);
}

/* -------------------------------------------------------------- 前面に出す */

/**
 * 一覧に出ている稼働中セッションの PID だけを前面化の対象にする。
 *
 * 任意の PID を受け取れる作りにしない。ローカル専用でも、
 * 外から叩かれたときに無関係なプロセスを触らせないため。
 */
async function handleFocus(res, pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    sendJson(res, 400, { ok: false, reason: 'PID が不正です' });
    return;
  }
  try {
    const rows = lastPayload?.rows ?? (await computeSessions()).rows;
    const known = rows.some((r) => r.alive && r.pid === pid);
    if (!known) {
      sendJson(res, 404, { ok: false, reason: 'そのPIDは稼働中のセッションにありません' });
      return;
    }
    sendJson(res, 200, await focusTerminal(pid));
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: errText(err) });
  }
}

/**
 * 開いている窓に「このセッションを出して」と伝える。Windows の通知を押したときの行き先。
 *
 * 押すと `claude-deck://open?session=<id>` でランチャが起き、ここを叩いてから窓を前へ出す。
 * ランチャの窓（Edge）は「開いていれば前に出すだけ」で URL を渡せないので、
 * どのセッションを選ぶかは速報（SSE の `reveal`）で画面に伝える。
 *
 * **返す `clients` は受け取った窓の数。** 0 ならランチャは `?session=<id>` 付きで窓を新しく開く
 * （受け取る窓が1枚も無いのに前へ出すだけだと、何も起きないように見える）。
 *
 * **一覧に居ないセッションでも断らない。** 書庫にしか居ない終わったセッションもあり得るし、
 * 選ぶ側（画面）は詳細を取りに行けば開ける。形だけを確かめる（`/api/sessions/:id` と同じ）。
 * 書き込みの門番（`isTrustedWrite`）の内側にあるので、他所のページからは叩けない。
 *
 * @param {object} res 応答
 * @param {string|null} sessionId 出してほしいセッション
 */
function handleReveal(res, sessionId) {
  if (typeof sessionId !== 'string' || !/^[\w-]{1,64}$/.test(sessionId)) {
    sendJson(res, 400, { ok: false, reason: 'セッションの指定が不正です' });
    return;
  }
  broadcast('reveal', { sessionId });
  sendJson(res, 200, { ok: true, clients: clients.size });
}

/* -------------------------------------------------------------- 書き込み口 */

/**
 * 本文を JSON として読む。上限を超えたら受け取らずに切る。
 *
 * 上限を引数にしてあるのは、実行の窓口だけ大きく受けるため。
 * **全体（BODY_MAX）を上げない。** 1本の定数を上げると、
 * 緩めた覚えのない口（設定の保存など）まで一緒に緩む。
 *
 * @param {object} req リクエスト
 * @param {number} [limit] 受け取るバイト数の上限
 * @returns {Promise<object>} 本文が空なら {}
 */
/**
 * 非同期に組む応答を1本返す。GET の窓口8本が同じ形だった。
 *
 * **失敗の受け皿を必ず持つ。** `.catch()` の無い async を呼ぶと
 * unhandled rejection で Node がプロセスごと落とす（実測で `GET /%ZZ` の1発で死んだ）。
 * ここを通せば、窓口を1本足すたびに受け皿を書き忘れる道が無くなる。
 *
 * **断りの形は POST 側と揃える**（`{ok:false, reason}`）。
 * 以前はここだけ `{error}` で、窓口によってキーが違っていた。
 *
 * @param {object} res レスポンス
 * @param {Promise<object|null>} promise 応答の中身。null を返したら「無い」とみなす
 * @param {string|null} [notFound] null が返ったときの断り文。無ければ null をそのまま 200 で返す
 */
function serveAsync(res, promise, notFound = null) {
  promise.then(
    (payload) => {
      if (!payload && notFound) sendJson(res, 404, { ok: false, reason: notFound });
      else sendJson(res, 200, payload);
    },
    (err) => sendJson(res, 500, { ok: false, reason: errText(err) }),
  );
}

/**
 * いま走っている重い読み取り。鍵 → 約束。
 *
 * @type {Map<string, Promise<object>>}
 */
const inFlight = new Map();

/**
 * 同じ読み取りが重なったら、走っているものに相乗りする。
 *
 * **重い窓口が4本ある**（`/api/usage`・`/api/archive?deep=1`・`/usage/baseline`・`/api/today`）。
 * どれもログを全文読むので、タブを2枚開いて両方が引くと、
 * **同じファイルを2回読んで2回 `JSON.parse` する。**
 * `refresh()` には直列化があるのに、こちらには何も無かった。
 *
 * **読み取り専用なので、相乗りで正しさは損なわれない。** 返すのは同じ瞬間の
 * 同じ中身で、書き込みが混ざる余地が無い（`~/.claude` には書かない）。
 *
 * 効くのは2つ。
 *
 *   - タブを複数開いたとき、絞り込みを素早く切り替えたとき（画面側の間引きの外側）
 *   - **外から連打されたとき** … GET は書き込みの門番を通らないので、
 *     他所のページから `fetch(mode:'no-cors')` で撃てる。応答は読めないが、
 *     こちらは毎回 60 本の全文読み（実測 2.5〜3.3秒）を走らせることになっていた
 *
 * @param {string} key 同じ読み取りだと言える鍵。クエリまで含める
 * @param {() => Promise<object>} make 走らせる本体
 * @returns {Promise<object>}
 */
function coalesce(key, make) {
  const running = inFlight.get(key);
  if (running) return running;

  // **`make()` が同期的に投げても Map に残さない。** try で包まずに
  // set してしまうと、投げた鍵が永久に残って以後ずっと同じ失敗を配ることになる
  let p;
  try {
    p = Promise.resolve(make());
  } catch (err) {
    return Promise.reject(err);
  }

  // 終わったら必ず外す。**成功も失敗も同じ扱い** ―― 失敗を抱えたままにすると、
  // 一度こけた鍵が次からずっとその失敗を返す（キャッシュではなく合流なので）
  const done = p.finally(() => {
    if (inFlight.get(key) === done) inFlight.delete(key);
  });
  inFlight.set(key, done);
  return done;
}

function readJsonBody(req, limit = BODY_MAX) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > limit) {
        over = true;
        // ここで req.destroy() を呼ぶと、断りの 400 を書く前に接続が切れる。
        // 溜めるのをやめて捨てるだけにして、応答は呼び側に書かせる
        req.resume();
        reject(new Error('本文が大きすぎます'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('本文が JSON ではありません'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 通知の設定を保存して、その場で効かせる。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 */
/**
 * ピンとメモを1件変える。書いたら一覧を組み直して push する（ピンの行が上へ動く）。
 *
 * 長すぎるメモは切らずに断る（validateMark）。上限を超える新しい1件も断る（applyMark の full）。
 * どちらも理由を返す ―― 黙って切る・捨てると、付けたつもりのものが無いことに気づけない。
 *
 * @param {object} req 要求
 * @param {object} res 応答
 */
async function handleSaveMark(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }
  const checked = validateMark(body);
  if (!checked.ok) {
    sendJson(res, 400, { ok: false, reason: checked.error });
    return;
  }
  const r = applyMark(marks, checked.sessionId, checked.patch, Date.now());
  if (r.full) {
    sendJson(res, 409, { ok: false, reason: 'ピンとメモは 200 件までです。いらないものを外してください' });
    return;
  }
  try {
    saveMarks(r.marks);
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: `保存できませんでした: ${errText(err)}` });
    return;
  }
  marks = r.marks;
  queueRefresh(0);
  sendJson(res, 200, { ok: true, mark: r.mark });
}

/**
 * ゴールの一覧。**紙を毎回読む**（控えを持たない。理由は src/goals/index.mjs の頭）。
 * 読めないときは空の並びと理由（`error`）を返す。画面は「ゴールが無い」と言わずに理由を出す。
 */
function goalsPayload() {
  const { goals, error } = loadGoals();
  return { ok: true, goals, error, limits: GOAL_LIMITS };
}

/**
 * ゴールを1つ変える（作る・直す・チェック・閉じる・消す・紐づけ）。何をするかは `applyGoal` が決める。
 *
 * 書いたら `goals` を全部の窓へ流す。一覧の行には載せない（行に出さないと決めたので、
 * 一覧の差分判定に混ぜる理由が無い）。
 *
 * @param {object} req 要求
 * @param {object} res 応答
 */
async function handleGoal(req, res) {
  let body;
  try {
    body = await readJsonBody(req, GOAL_BODY_MAX);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }
  // 読む → 変える → 書く、を同期で通す。あいだに await を挟むと、もう1つの保存と入れ違う
  const { goals, error } = loadGoals();
  if (error) {
    sendJson(res, 500, { ok: false, reason: error });
    return;
  }
  const r = applyGoal(goals, body, { now: Date.now(), newId: randomUUID() });
  if (!r.ok) {
    sendJson(res, r.status, { ok: false, reason: r.reason });
    return;
  }
  try {
    saveGoals(r.goals);
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: `保存できませんでした: ${errText(err)}` });
    return;
  }
  const payload = { ok: true, goals: r.goals, error: null, limits: GOAL_LIMITS };
  broadcast('goals', payload);
  sendJson(res, 200, { ...payload, id: r.id });
}

/**
 * まとめ役に聞く。動いているセッションを見渡して、中身と進め方の提案を返す。
 *
 * 材料を集めるのはここ（一覧・ゴール・最後の発言を合わせられるのはサーバーだけ）。
 */
async function brief() {
  const { rows, meta } = withRuns(await computeSessions());
  const { picked, omitted } = pickRows(rows);
  if (!picked.length) return { ok: false, status: 409, reason: '動いているセッションがありません' };
  // ゴールの紙が読めなくても、まとめは出せる（材料が1つ減るだけ）
  const material = buildMaterial(picked, {
    said: await readSaid(picked),
    goals: loadGoals().goals,
    riskLabels: meta.riskLabels,
    stageLabels: meta.stageLabels,
  });
  const answer = await director.ask(material, picked);
  if (!answer.ok) return { status: 502, ...answer };
  return { ...answer, status: 200, omitted, at: meta.now };
}

/** まとめ役の様子を替えて、全部の窓へ流す */
function setDirector(patch) {
  directorState = { ...directorState, ...patch };
  broadcast('director', directorState);
}

/** 1回聞いて、答えか失敗の理由を控える。失敗しても前の答えは消さない。**投げない** */
async function runBrief() {
  setDirector({ askingSince: Date.now(), error: null });
  let r;
  try {
    r = await brief();
  } catch (err) {
    r = { ok: false, status: 500, reason: errText(err) };
  }
  const { status, ok, reason, ...last } = r;
  setDirector(ok ? { last, askingSince: null } : { askingSince: null, error: reason });
  return { status, ok, reason };
}

/** 押されたとき。**答えが返るまで待たせる**（数十秒） */
async function handleDirector(res) {
  briefing ??= runBrief().finally(() => { briefing = null; });
  const { status, ok, reason } = await briefing;
  sendJson(res, status, { ok, reason, ...directorState });
}

async function handleSaveSettings(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  const checked = validateSettings(body);
  if (!checked.ok) {
    sendJson(res, 400, { ok: false, reason: checked.error });
    return;
  }

  try {
    writeSettings(checked.patch);
    // 書いたものを読み直して渡す。丸めや既定の反映を1箇所（config.mjs）に任せる
    notifier.applyConfig(loadNotifyConfig());
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: `設定を保存できませんでした: ${errText(err)}` });
    return;
  }

  sendJson(res, 200, { ok: true, settings: notifier.settings() });
}

/**
 * テスト送信。送れなくてもリクエスト自体は成功なので 200 で返す。
 *
 * @param {object} res レスポンス
 */
async function handleTestNotify(res) {
  try {
    const r = await notifier.sendTest();
    sendJson(res, 200, { ...r, settings: notifier.settings() });
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: errText(err) });
  }
}

/**
 * 外から行儀よく止める。更新のときにランチャが使う。
 *
 * 応答を書き終えてから畳む。ここで即 exit すると、
 * 止めた側には「応答が無い」としか分からず、
 * 止まったのか届かなかったのかを区別できない。
 *
 * @param {object} res レスポンス
 */
function handleQuit(res) {
  sendJson(res, 200, { ok: true, pid: process.pid });
  // 応答が相手に届く間を置いてから畳む
  setTimeout(() => shutdown(0), 100);
}

/**
 * 更新の状態を読む。
 *
 * 書いているのは C# ランチャ（launcher/Updates.cs）で、ここは読むだけ。
 * 判断をこちらに持ってくると、server.mjs の uncaughtException が
 * 失敗を握り潰して「画面は元気なのに何も変わらない」に化ける。
 *
 * loadUpdateState は自分で try を持っているが、
 * 置き場所の解決だけは環境変数しだいで投げうる。
 * ここで投げると 500 になり、更新が見えないだけのはずが窓口ごと落ちる。
 *
 * @returns {object} src/update/state.mjs の parseUpdateState の戻り
 */
function readUpdate() {
  try {
    return loadUpdateState({ version: VERSION });
  } catch {
    // 紙が読めないのと同じ扱いにする。形は parseUpdateState に作らせて、
    // 「読めなかったときの形」を2箇所に書かない
    return parseUpdateState(null, { version: VERSION });
  }
}

/**
 * 自動起動の様子を読む。
 *
 * 書いているのは C# ランチャ（launcher/Startup.cs）で、ここは読むだけ。
 * 登録・解除の口はこちらに作らない。スタブは子の終了コードを伝えない（実測）ので、
 * 押した結果を返せず、いつも「できました」と言うことになる。
 * 入切は ClaudeDeck.exe --install-startup / --uninstall-startup の役目。
 *
 * readUpdate と同じく、置き場所の解決だけは環境変数しだいで投げうる。
 * ここで投げると /api/health ごと 500 になり、
 * 「生きているかの最短の確認」が自動起動の都合で使えなくなる。
 *
 * @returns {object} src/startup/state.mjs の parseStartupState の戻り
 */
function readStartup() {
  try {
    return loadStartupState();
  } catch {
    // 紙が読めないのと同じ扱いにする。形は parseStartupState に作らせて、
    // 「読めなかったときの形」を2箇所に書かない
    return parseStartupState(null, {});
  }
}

/**
 * 更新を当てられる起動のされ方か。
 *
 * 判断の材料は環境変数1つだけ。ランチャが node を立てるときに置いていく。
 * リポジトリから npm start したときは無いので、更新の窓口は正直に断る。
 *
 * 紙（update.json）は %LOCALAPPDATA% で共用なので、
 * 入れた版が「新しい版があります」と書いた紙を、開発中の npm start が読むことがある。
 * そのとき当てられない理由は紙の中には無い。ここで環境から見るしかない。
 *
 * @returns {string|null} ランチャの場所。当てられないときは null
 */
function launcherPath() {
  const p = process.env.CLAUDE_DECK_LAUNCHER;
  return typeof p === 'string' && p.trim() ? p : null;
}

/**
 * この起動の経路。`/api/health` に載せるのと、ポートの取り合いを決めるのとで同じものを使う。
 *
 * 判定の出どころは `launcherPath()` の1つだけにする。
 * `canApply` と食い違うと、「更新できないと言う画面」と「譲らないサーバー」が別の理由で動く。
 *
 * @returns {string} `VIA_LAUNCHER` か `VIA_MANUAL`
 */
function startedBy() {
  return launcherPath() ? VIA_LAUNCHER : VIA_MANUAL;
}

/**
 * 当てる作業が走っている見込みの終わり。0 は「走っていない」。
 *
 * 札を立てっぱなしにしない。ランチャが「新しい版は無かった」と判断して
 * 何もせず終わることがあり、そのとき誰も札を降ろせない。
 * 画面の見張りと同じ 120 秒で自然に切れるようにして、
 * 見張りが諦めた時点でもう一度押せる状態に戻す。
 */
let applyGuardUntil = 0;
const APPLY_GUARD_MS = 120000;

/**
 * 更新を当てる。ランチャを起こして、あとは任せる。
 *
 * ここで作業そのものをしない。node 自身が更新の対象（runtime\node.exe ごと
 * 差し替わる）なので、自分を置き換える手続きを自分の中に持たせない。
 *
 * 成否は spawn の結果をそのまま返す。**作業前に {ok:true} を書かない。**
 * 書いてしまうと、ランチャが起きていないのに画面が「更新しています」を出し、
 * 120 秒黙ってから時間切れになる。原因が spawn だったことは誰にも分からない。
 *
 * @param {object} res レスポンス
 */
function handleApplyUpdate(res) {
  const launcher = launcherPath();
  if (!launcher) {
    sendJson(res, 409, {
      ok: false,
      reason: 'この起動の仕方では更新できません（インストールした ClaudeDeck から起動してください）',
    });
    return;
  }

  const now = Date.now();
  if (now < applyGuardUntil) {
    sendJson(res, 409, { ok: false, reason: 'すでに更新を始めています', state: 'applying' });
    return;
  }
  applyGuardUntil = now + APPLY_GUARD_MS;

  // 自分の PID を渡す。ランチャは /api/quit で止めるのを先に試し、
  // それでも残っていたときの最後の保険としてこれを使う
  const argv = ['--apply-update', '--wait-pid', String(process.pid)];
  let child;
  try {
    // detached にするのが要点。ランチャはこのサーバーを殺してから作業するので、
    // 親の寿命に縛られていると自分の足場ごと消える
    child = spawn(launcher, argv, { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch (err) {
    applyGuardUntil = 0;
    sendJson(res, 500, { ok: false, reason: `更新を始められませんでした: ${errText(err)}` });
    return;
  }

  // spawn と error はどちらか片方だけが必ず来る。両方待てば起動の成否が確定する。
  // 実行ファイルが無いときは同期では投げず、error にだけ来る
  let settled = false;
  child.once('spawn', () => {
    if (settled) return;
    settled = true;
    sendJson(res, 202, { ok: true, state: 'applying', pid: child.pid ?? null });
  });
  child.once('error', (err) => {
    if (settled) return;
    settled = true;
    applyGuardUntil = 0;
    sendJson(res, 500, { ok: false, reason: `更新を始められませんでした: ${errText(err)}` });
  });
}

/* ------------------------------------------ 実行（画面から起こすセッション） */

/** 実行の速報を受け取っている窓。一覧の `clients` とは別に持つ。 */
const runClients = new Set();
/** 前回配った台帳の姿。同じなら配らない（一覧の差分判定と同じ作法）。 */
let lastRunRows = '';

/**
 * 実行の SSE を、つないでいる窓すべてへ配る。
 *
 * @param {string} event イベント名
 * @param {object} data 中身
 * @returns {void}
 */
function runBroadcast(event, data) {
  if (runClients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of runClients) {
    try {
      res.write(frame);
    } catch {
      runClients.delete(res);
    }
  }
}

/**
 * 台帳の姿が変わっていれば配る。
 *
 * 行は多くても3本なので毎回組んでよい。変わっていないのに配らないのは、
 * 一覧の差分判定と同じ理由（画面側の作り直しを無駄に走らせない）。
 *
 * @param {boolean} [force] 変わっていなくても配る
 * @returns {void}
 */
function pushRunRows(force = false) {
  const rows = runner.rows();
  const rate = runner.rateLimit();
  // **枠も差分に入れる。** `at`（測った時刻）が動くたびに配ることになるが、
  // これは意図。配らないと画面の「N分前」が実際より古く出る
  // （一覧の `idleMs` を差分から外してあるのとは逆の判断。あちらは毎秒動くうえ
  // 出しているのが経過時間そのものではないので、外して困らない）
  const serialized = JSON.stringify([rows, rate]);
  if (!force && serialized === lastRunRows) return;
  lastRunRows = serialized;
  runBroadcast('runs', { rows, stats: runner.stats(), rate });
}

// 購読は**サーバーに1本**だけ。窓は runClients を出入りするだけにしてある。
// 窓ごとに購読すると、閉じ忘れたぶんが listeners に静かに溜まる
runner.subscribe((events) => {
  runBroadcast('run', { events });
  pushRunRows();
});

/**
 * 起こしてよいフォルダ。
 *
 * 任意の文字列を受けない。許すのは3つだけ。
 * - 一覧に出ている cwd（＝このマシンで Claude Code が実際に動いたことのあるフォルダ）
 * - `CLAUDE_DECK_RUN_DIRS`（`;` 区切り）で明示的に足したフォルダ
 * - 設定画面から登録したフォルダ（config.json の `run.dirs`）
 *
 * **登録ぶんはそのつど紙から読む。持ち回さない。** `/api/update` と同じ理由で、
 * 抱えると裏で書き換わったときに古いまま固まる。ここを通るのは
 * 「起こすフォームを開いたとき」と「起こしたとき」だけで、毎秒の経路には乗らない。
 *
 * 書き込みの門番はブラウザ越しの攻撃を止めるが、**この機能の被害は
 * 「コードが実行される」という質の違うもの**なので、万一そこを抜けて届いても
 * 影響がその人の普段の作業フォルダに留まる形にしておく。
 * 配下かどうかの判定そのものは run/spec.mjs の resolveCwd にある。
 *
 * @returns {string[]} 許可するフォルダ
 */
function allowedRunDirs() {
  const dirs = new Set([...runDirsFromEnv(), ...registeredRunDirs()]);
  for (const row of lastPayload?.rows ?? []) {
    if (typeof row?.cwd === 'string' && row.cwd) dirs.add(row.cwd);
  }
  return [...dirs];
}

/**
 * 設定画面から登録したフォルダ。読めなければ空で進む。
 *
 * **読めないことを異常にしない。** 紙が無いのは「まだ1つも登録していない」だけで、
 * ここで投げると起こすフォームが丸ごと開かなくなる。
 *
 * @returns {string[]}
 */
function registeredRunDirs() {
  try {
    return loadRunDirs();
  } catch {
    return [];
  }
}

/**
 * 設定画面へ返す、起こしてよいフォルダの一覧。
 *
 * **セッション由来のフォルダは返さない。** あれは消せないものなので、
 * 消せる顔をして並べない（画面には但し書きを1行置く）。出すのは登録ぶんと環境変数ぶんだけで、
 * 環境変数のほうは消すボタンを出さないための印（`source`）を付けて渡す。
 *
 * @returns {object} GET と POST で同じ形を返す
 */
function runDirsPayload() {
  const env = runDirsFromEnv();
  return {
    dirs: [
      ...registeredRunDirs().map((dir) => ({ path: dir, source: 'config' })),
      ...env.map((dir) => ({ path: dir, source: 'env' })),
    ],
    max: RUN_DIRS_MAX,
  };
}

/**
 * 起こしてよいフォルダを1つ足す・消す。
 *
 * **ここは許可リストにブラウザから書き足す口。** 断る順を1箇所で決める。
 *
 *   400 形が不正（絶対パスでない・ドライブ直下・空）
 *   → 400 実在しない → 400 登録済み・上限（run/dirs.mjs の判断）
 *   → 500 書けなかった
 *
 * 本文の上限は既定の `BODY_MAX`（8KB）のまま。来るのはパス1本なので、
 * ここに大きい口を開ける理由が無い。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 */
async function handleRunDirs(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  const adding = typeof body?.add === 'string';
  const raw = adding ? body.add : body?.remove;
  if (!adding && typeof raw !== 'string') {
    sendJson(res, 400, { ok: false, reason: '足すフォルダも消すフォルダも指定されていません' });
    return;
  }

  const checked = checkRunDir(raw);
  if (!checked.ok) {
    sendJson(res, 400, { ok: false, reason: checked.reason });
    return;
  }

  // **実在しないものを許可リストに入れない。** 打ち間違いをその場で返せるし、
  // 起こそうとして初めて断られる形にもならない。消すときは見ない
  // （消えたフォルダの登録が外せなくなる）
  if (adding && !dirExists(checked.dir)) {
    sendJson(res, 400, { ok: false, reason: 'そのフォルダは見つかりません' });
    return;
  }

  const current = registeredRunDirs();
  const next = adding
    ? addRunDir(current, checked.dir)
    : removeRunDir(current, checked.dir);
  if (!next.ok) {
    sendJson(res, 400, { ok: false, reason: next.reason });
    return;
  }

  try {
    saveRunDirs(next.dirs);
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: `保存できませんでした: ${errText(err)}` });
    return;
  }

  sendJson(res, 200, { ok: true, ...runDirsPayload() });
}

/**
 * 設定画面へ返す、起こすときの既定値。
 *
 * **選択肢そのもの（語彙・候補・範囲）はここに載せない。** あれは
 * `/api/runs/options` が持っていて、起こすフォームが既に引いている。
 * 2箇所から配ると、語を1つ足した日に片方だけ古くなる。
 *
 * @returns {object} GET と POST で同じ形を返す
 */
function runDefaultsPayload() {
  return { defaults: loadRunDefaults() };
}

/**
 * 起こすときの既定値を保存する。
 *
 * **紙の値をそのまま信じない。** `applyRunDefaults` が語彙と範囲で濾すので、
 * 知らない語は `null`（指定なし）に、範囲外の数は範囲へ丸めて落ちる。
 * ここを通ったことは安全の根拠にならない（人が紙を手で書き換えられる）ので、
 * 実際に起こすときは `spec.mjs` がもう一度確かめる。
 *
 * 本文の上限は既定の `BODY_MAX`（8KB）のまま。来るのは語が3つと数が1つだけで、
 * ここに大きい口を開ける理由が無い。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 */
async function handleRunDefaults(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  const next = applyRunDefaults(loadRunDefaults(), body);
  try {
    saveRunDefaults(next);
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: `保存できませんでした: ${errText(err)}` });
    return;
  }

  // 送った値ではなく**読み直した値**を返す。濾された結果が画面へ返るので、
  // 「入れたのに効いていない」を画面がその場で映せる
  sendJson(res, 200, { ok: true, ...runDefaultsPayload() });
}

/**
 * モデルの候補の上限。増えても選ぶのが大変になるだけなので、ここで切る。
 */
const MODEL_CHOICE_MAX = 12;

/**
 * モデルの候補。
 *
 * **一覧に出ているモデルだけを返す**（＝このマシンで実際に使われたもの）。
 * `allowedRunDirs()` が cwd に対してやっているのと同じで、こちらで一覧を書き起こさない。
 * 手で書いた表は版が上がるたびに古くなるが、使った記録のほうは勝手に新しくなる。
 * 材料は一覧の行がもともと持っている `model`（会話ログの末尾から取れている）なので、
 * ここで新しく読むものは1つも無い。
 *
 * **これは許可リストではない。** `spec.mjs` の `checkModel()` は今までどおり形しか見ないし、
 * 画面にも自由入力の口を残してある。閉じた表にすると、新しいモデルが出た初日に
 * 画面からは選べない（＝古い表のほうが正しく見える）状態ができる。
 *
 * **`checkModel()` を通らない名前は落とす。** 会話ログには `claude-opus-5[1m]` のような
 * 角括弧付きが出る（実測）が、あれは `MODEL_RE` を通らず `--model` に渡すと 400 になる。
 * 押した瞬間に断られる札を並べないため、**判断は増やさず同じ関数に通す**
 * （ここで別の正規表現を書くと、緩めたときに片方だけ古くなる）。
 *
 * 並びは名前順にする。使った回数の順にすると、作業しているあいだに並びが動いて
 * 押す場所が毎回変わる（`allowedRunDirs()` を並べ直しているのと同じ理由）。
 *
 * @returns {string[]} モデル名
 */
function recentModels() {
  const names = new Set();
  for (const row of lastPayload?.rows ?? []) {
    const hit = checkModel(row?.model);
    if (hit.ok) names.add(hit.model);
  }
  const all = [...names].sort((a, b) => a.localeCompare(b));
  // **切ったことを言えるように、全体の数も返す。**
  // ここは許可リストではないので切られても詰まないが（無い名前は「自分で入力」から渡せる）、
  // 黙って落とすと「使ったはずのモデルが候補に無い」の理由が画面から読めない
  return { models: all.slice(0, MODEL_CHOICE_MAX), total: all.length };
}

/**
 * いま動いているセッションの ID。
 *
 * 続きを起こす（`--resume`）ときの門番の材料。同じセッションへ2本当てると
 * 会話ログが壊れるので、動いていないことを確かめてからでないと通さない。
 *
 * **一覧をまだ一度も読めていないときは `null` を返す。**
 * 空の Set を返すと「誰も動いていない」と読まれて、ちょうど動いている
 * セッションへ2本目が当たる。0 と不明を分けるのと同じ扱い。
 *
 * @returns {Set<string>|null} 動いているセッションの ID。分からなければ null
 */
function liveSessionIds() {
  if (!lastPayload) return null;
  const ids = new Set();
  for (const row of lastPayload.rows ?? []) {
    if (row?.alive && typeof row.sessionId === 'string' && row.sessionId) ids.add(row.sessionId);
  }
  return ids;
}

/**
 * 走っている run を動かす窓口の定型。
 *
 * `input` / `answer` / `mode` / `interrupt` の4本が完全に同型だった。
 * 違うのは**本文の上限**と、**台帳のどの口を呼ぶか**の2つだけ。
 *
 * **どの窓口でも応答の前に `pushRunRows()` を通す。** 答えれば許可待ちが消え、
 * 撃てば `switching` や `interrupting` が立つ。押した窓だけが知っている状態を作らない。
 *
 * **`start` と `switch` はここを通さない。** あちらは成功時に `runId` を返したり、
 * 起こしてよいフォルダを渡したりと固有の事情がある。畳むために引数を増やすと、
 * この関数を読んでも何が起きるか分からなくなる。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {number} limit 本文の上限（窓口ごとに違う。全体を上げない）
 * @param {(body: object) => object} call 台帳を動かす。断り方も status ごと返す
 */
async function runWrite(req, res, limit, call) {
  let body;
  try {
    body = await readJsonBody(req, limit);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  const r = call(body);
  pushRunRows();
  if (!r.ok) {
    sendJson(res, r.status, { ok: false, reason: r.reason, run: r.row ?? null });
    return;
  }
  sendJson(res, r.status, { ok: true, run: r.row });
}

/**
 * セッションを1本起こす。
 *
 * 断る理由が5つある（掴めていない 503 / 指定が不正 400 / もう動いている 409 /
 * 本数と間隔 429 / 起こせなかった 500）。**どれで断ったかは run/index.mjs が status で返す。**
 * ここで理由の文字列を見て分岐させない。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 */
async function handleRunStart(req, res) {
  let body;
  try {
    body = await readJsonBody(req, RUN_BODY_MAX);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  const r = runner.start(body, {
    allowedDirs: allowedRunDirs(),
    liveSessions: liveSessionIds(),
  });
  // 断られた場合も台帳が動いていることがある（spawn に失敗した run は failed で残る）
  pushRunRows();
  if (!r.ok) {
    sendJson(res, r.status, { ok: false, reason: r.reason, run: r.row ?? null });
    return;
  }
  sendJson(res, r.status, { ok: true, runId: r.runId, run: r.row });
}

/**
 * 動いている run に続きの指示を送る。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
function handleRunInput(req, res, runId) {
  return runWrite(req, res, RUN_BODY_MAX,
    (body) => runner.input(runId, body?.prompt ?? body?.text));
}

/**
 * 許可要求に答える。
 *
 * **本文の上限は `ANSWER_BODY_MAX`（64KB）。`RUN_BODY_MAX` を渡さない。**
 * 来るのは `requestId` と選んだ札だけで、質問の全文はサーバーが原文を持っている。
 * 長い指示を書きたいときは `/input` で送る。
 *
 * 断る番号は `run/index.mjs` が決める（理由の文字列で振り分けない）。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
function handleRunAnswer(req, res, runId) {
  return runWrite(req, res, ANSWER_BODY_MAX,
    (body) => runner.answer(runId, body?.requestId, body));
}

/**
 * 子を殺さずに権限モード・モデルを替える。
 *
 * **本文の上限は既定の `BODY_MAX`（8KB）。** 来るのは語が1〜2つだけで、指示文は来ない。
 * `/switch` と違って**指示文を要求しない**のがこの窓口の値打ちなので、
 * ここで長い本文を受ける口を開けると住み分けが崩れる。
 *
 * **202 を返す。** 撃っただけで、効いたかどうかは `control_response` が返るまで分からない。
 * 行の `switching` に載るので、画面はそれが消えるのを待つ。
 *
 * 断る番号は `run/index.mjs` が決める（理由の文字列で振り分けない）。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
function handleRunMode(req, res, runId) {
  return runWrite(req, res, BODY_MAX, (body) => runner.setLive(runId, body));
}

/**
 * いま走っているターンへ割り込む（CLI の Esc に当たる）。
 *
 * **`/stop` と分ける。** あちらは子ごと落として会話を終わらせる。
 * こちらは子を生かしたまま今の作業だけをやめさせる。
 * 取り返しの付き方が違うものを同じ窓口にすると、押し間違いが会話ごと消すことになる。
 *
 * **本文の上限は既定の `BODY_MAX`（8KB）。** 来るのは真偽が1つだけ。
 *
 * **202 を返す。** 撃っただけで届いたかは分からない（`/mode` と同じ）。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
function handleRunInterrupt(req, res, runId) {
  return runWrite(req, res, BODY_MAX, (body) => runner.interrupt(runId, body));
}

/**
 * 止める。3段階（stdin を閉じる → taskkill /T → taskkill /T /F）は os/claude.mjs の中。
 *
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
async function handleRunStop(res, runId) {
  try {
    const r = await runner.stop(runId);
    pushRunRows();
    if (!r.ok) {
      sendJson(res, r.status, { ok: false, reason: r.reason, run: r.row ?? null });
      return;
    }
    sendJson(res, r.status, { ok: true, run: r.row, closed: r.closed ?? null });
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: errText(err) });
  }
}

/**
 * モデル・思考量・権限モードを替えて続きを起こす。
 *
 * **画面から2手（停止 → 起動）にしない。** あいだが空くと、前の子がまだ畳まれないうちに
 * 次が起きて、同じ会話ログに2つのプロセスが書きうる。`run/index.mjs` の中で
 * `close` を待ってから起こすので、この窓口の1手にまとめてある。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} runId 実行の識別子
 */
async function handleRunSwitch(req, res, runId) {
  let body;
  try {
    // 切り替えにも指示文が要る（空 stdin では `system/init` すら出ない。実測）ので、
    // 入力と同じ上限を渡す
    body = await readJsonBody(req, RUN_BODY_MAX);
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: errText(err) });
    return;
  }

  try {
    const r = await runner.switch(runId, body, body?.prompt ?? body?.text);
    pushRunRows();
    if (!r.ok) {
      sendJson(res, r.status, { ok: false, reason: r.reason, run: r.row ?? null });
      return;
    }
    sendJson(res, r.status, { ok: true, run: r.row, changed: r.changed });
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: errText(err) });
  }
}

/**
 * 実行専用の SSE。
 *
 * **`/api/stream` に相乗りさせない。** あちらは全タブが常時つないでいる一覧の経路で、
 * 差分判定つき・1秒 tick 付き。1ターンで数百行出る実行の速報を混ぜると、
 * 一覧の更新が実行の量に引きずられる。性質も寿命も違う。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {number} from この `seq` より後の速報を、つないだ直後に流し直す
 */
function handleRunStream(req, res, from) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  runClients.add(res);

  // 切れていたあいだの穴は、つないだその場で埋める。
  // missed は落として渡せなかった件数。**黙って詰めない**
  const back = runner.events(from);
  try {
    res.write(`event: runs\ndata: ${JSON.stringify({
      rows: runner.rows(),
      stats: runner.stats(),
      // 枠の使用率。**行ではなく封筒に載せる**（アカウント共通の値のため）。
      // つないだ最初のフレームにも入れる。ここを抜くと、実行が1本も
      // 走っていない画面で次の押し出しまで枠が出ない
      rate: runner.rateLimit(),
      from: back.from,
      nextSeq: back.nextSeq,
      missed: back.missed,
    })}\n\n`);
    if (back.events.length > 0) {
      res.write(`event: run\ndata: ${JSON.stringify({ events: back.events })}\n\n`);
    }
  } catch { /* close 側で片付ける */ }

  // 実行が無いあいだは無言になるので、生きていることだけ伝える。
  // 一覧のような1秒 tick は要らない（経過時間をここから描かない）
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch { /* close 側で片付ける */ }
  }, 25000);

  const close = () => {
    clearInterval(ping);
    runClients.delete(res);
  };
  req.on('close', close);
  req.on('error', close);
}

/**
 * GET と HEAD 以外は、すべてここを通す。
 *
 * 127.0.0.1 で listen していても、それは守りにならない。
 * 利用者が開いた任意のページから、そのブラウザ経由でここへ POST できるため。
 * 判断は src/shared/origin.mjs に純関数で置いてある。
 *
 * @param {object} req リクエスト
 * @param {object} res レスポンス
 * @param {string} pathname パス
 * @param {URL} url クエリを読む用
 */
function handleWrite(req, res, pathname, url) {
  const gate = isTrustedWrite(req.headers, boundPort);
  if (!gate.ok) {
    sendJson(res, gate.status, { ok: false, reason: gate.reason });
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end('method not allowed');
    return;
  }

  if (pathname === '/api/focus') {
    handleFocus(res, Number(url.searchParams.get('pid')));
    return;
  }
  if (pathname === '/api/marks') {
    handleSaveMark(req, res);
    return;
  }
  if (pathname === '/api/goals') {
    handleGoal(req, res);
    return;
  }
  if (pathname === '/api/director') {
    handleDirector(res).catch((err) => sendJson(res, 500, { ok: false, reason: errText(err) }));
    return;
  }
  if (pathname === '/api/reveal') {
    handleReveal(res, url.searchParams.get('session'));
    return;
  }
  if (pathname === '/api/settings/notify') {
    handleSaveSettings(req, res);
    return;
  }
  if (pathname === '/api/settings/notify/test') {
    handleTestNotify(res);
    return;
  }
  if (pathname === '/api/settings/rundirs') {
    handleRunDirs(req, res);
    return;
  }
  if (pathname === '/api/settings/rundefaults') {
    handleRunDefaults(req, res);
    return;
  }
  if (pathname === '/api/quit') {
    handleQuit(res);
    return;
  }
  if (pathname === '/api/update/apply') {
    handleApplyUpdate(res);
    return;
  }
  if (pathname === '/api/runs') {
    handleRunStart(req, res);
    return;
  }
  // 完全一致（/api/runs）より後ろに置く。こちらのほうが具体的だが、
  // 上は同じ文字列との一致なので取り違えは起きない
  const runPost = pathname.match(
    /^\/api\/runs\/([\w-]{1,64})\/(input|stop|switch|answer|mode|interrupt)$/);
  if (runPost) {
    if (runPost[2] === 'input') handleRunInput(req, res, runPost[1]);
    else if (runPost[2] === 'switch') handleRunSwitch(req, res, runPost[1]);
    else if (runPost[2] === 'answer') handleRunAnswer(req, res, runPost[1]);
    else if (runPost[2] === 'mode') handleRunMode(req, res, runPost[1]);
    else if (runPost[2] === 'interrupt') handleRunInterrupt(req, res, runPost[1]);
    else handleRunStop(res, runPost[1]);
    return;
  }

  sendJson(res, 404, { ok: false, reason: 'そのような窓口はありません' });
}

/* ------------------------------------------------------------------ 監視 */

const watchers = [];

/**
 * 畳むときに止めるタイマ。
 *
 * **`unref()` だけでは足りない。** あれは「これが理由でプロセスを生かし続けない」
 * という意味で、止める指示ではない。`server.close()` を待っているあいだも動き続けるので、
 * 畳んでいる最中に一覧の引き直しや通知の送信が走る。
 * 窓ごとのタイマ（SSE の tick と ping）は `close` で消しているが、
 * こちらは持ち主がいないので配列に控えておく
 */
const timers = [];

/** 変更を検知したら一覧を作り直す。失敗しても致命ではない（ポーリングが残る）。 */
function watch(dir, recursive) {
  try {
    const w = fs.watch(dir, { recursive, persistent: false }, () => queueRefresh());
    w.on('error', () => {});
    watchers.push(w);
    return true;
  } catch {
    return false;
  }
}

/**
 * 監視を始める。**`fs.watch` とポーリングの二重。**
 * watch が効かない環境（ネットワーク越しの置き場所など）でもポーリングで動く。
 *
 * @returns {{okSessions:boolean, okProjects:boolean}} watch が張れたかどうか
 */
function startWatching() {
  const okSessions = watch(sessionsDir, false);
  const okProjects = watch(projectsDir, true);
  // **刻みは IDLE_POLL_MS ぶん細かく打ち、要るときだけ実際に引く。**
  // `setInterval` を張り替える形にすると、切り替わる瞬間の取りこぼしを
  // 自分で面倒みることになる（張り替えた直後に1回打つのか、次まで待つのか）
  const poll = setInterval(pollTick, POLL_MS);
  poll.unref?.();
  timers.push(poll);
  return { okSessions, okProjects };
}

/**
 * ポーリングの1打ち。**誰も見ていなくて通知も要らないなら、間隔を落とす。**
 *
 * この画面はログオン時の自動起動で常駐するのが主な使い方なので、
 * **ブラウザを1枚も開いていない時間のほうが長い。** それでも今までは
 * 2秒ごとに `listSessions()`（登録簿の全読み ＋ 索引 ＋ 行ごとの `readTail`）が
 * 走り切っていた ―― `broadcast()` は `clients.size === 0` で即 return するが、
 * それは**読み終わったあと**の話で、ディスクはもう舐めている。
 *
 * **通知が有効なら落とさない。** あれは「返事待ちに気づけない」を埋めるための
 * 仕組みで、遅らせると鳴るのが遅れる（`settleMs` は既定20秒なので、
 * 30秒間隔だと落ち着き待ちの判定そのものが粗くなる）。
 *
 * **実行中の子がいるときも落とさない。** 台帳の行は SSE で押し出しているが、
 * 会話ログ側の状態はこの経路でしか拾えない。
 */
function pollTick() {
  // 子がいるかは `livePids()` で見る。**台帳の状態で判定しない** ――
  // 終端の見方が2つある（`isRunOver` と `isChildDone`）ので、
  // ここで選ぶと `run/` の判断をサーバー側へ書き写すことになる
  // 通知は Slack と Windows の通知のどちらか一方でも生きていれば落とさない
  // （settings().enabled は Slack だけを見るので、Windows の通知だけの人が最大 30 秒遅れる）
  const busy = clients.size > 0
    || notifier.active()
    || runner.livePids().length > 0;
  if (busy) {
    idleTicks = 0;
    queueRefresh(0);
    return;
  }

  // 誰も見ていない。IDLE_POLL_MS に1回だけ引く
  idleTicks += 1;
  if (idleTicks * POLL_MS < IDLE_POLL_MS) return;
  idleTicks = 0;
  queueRefresh(0);
}

/* ------------------------------------------------------------------ 起動 */

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const { pathname } = url;

  // 読み取り以外はすべて門番を通す。窓の前面化も設定の保存も同じ扱いにする
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    handleWrite(req, res, pathname, url);
    return;
  }

  // 読み取りも、宛名（Host）が自分でなければ返さない（DNS 再バインド対策）。
  // 他所のページが自分のドメインの向き先を 127.0.0.1 に変えると、ブラウザからは同じ出どころに見え、
  // 会話の一覧も詳細も読めてしまう（実測で `Host: evil.example:4317` に一覧を丸ごと返していた）
  if (!isLocalAuthority(req.headers.host, boundPort)) {
    sendJson(res, 403, { ok: false, reason: 'host が一致しません' });
    return;
  }

  if (pathname === '/api/sessions') {
    // SSE と同じものを返す。ここで合流を通さないと、押し出しでは実行中に見えるのに
    // 1回引いたときだけ「返信待ち」に見える、という食い違いが生まれる
    serveAsync(res, computeSessions().then(withRuns));
    return;
  }

  // 書庫。一覧と違って毎秒引かれるものではないので、その場で作って返す（push はしない）
  if (pathname === '/api/archive') {
    // 索引を追いつかせにいく。**待たない。**
    // 待つと、立ち上げ直後の1回だけ 6 秒かかる窓口になる（`skillIndex()` が
    // 作りに行かないのと同じ理由）。この応答には間に合わなくてよく、
    // 次に引いたときに新しいセッションが候補へ出ればそれで足りる
    touchSkillIndex();
    // 同じ絞り込みが重なったら相乗りする（`deep=1` はログを開くので重い）。
    // 鍵はクエリそのもの。**並べ替えてから使う** ―― 同じ絞り込みでも
    // キーの順が違うだけで別物に見えると、合流の意味が薄れる
    const q = [...url.searchParams].sort().map(([k, v]) => `${k}=${v}`).join('&');
    serveAsync(res, coalesce(`archive:${q}`, () => listArchive(parseArchiveQuery(url.searchParams))));
    return;
  }

  // セッションを跨いだ数値。書庫と同じくその場で作って返す（push はしない）。
  //
  // ログを全文読むので、一番重い窓口。上限（USAGE_SCAN_MAX）で切って、
  // 切ったことは meta.scanLimited で正直に返す
  if (pathname === '/api/usage') {
    const q = [...url.searchParams].sort().map(([k, v]) => `${k}=${v}`).join('&');
    serveAsync(res, coalesce(`usage:${q}`, () => listUsage(parseUsageQuery(url.searchParams))));
    return;
  }

  // まとめ役の最後の答え。**ここでは呼ばない**（枠を使うのは POST だけ）
  if (pathname === '/api/director') {
    sendJson(res, 200, { ok: true, ...directorState });
    return;
  }

  // ゴール。小さい紙を1枚読むだけ（会話ログは開かない）
  if (pathname === '/api/goals') {
    sendJson(res, 200, goalsPayload());
    return;
  }

  // 今日のまとめ。その日に動いたログを全文読むので、数値と同じく重い窓口として合流させる。
  // 鍵は丸めたあとの日数（`?ago=abc` と `?ago=0` は同じもの）
  if (pathname === '/api/today') {
    const q = parseTodayQuery(url.searchParams);
    serveAsync(res, coalesce(`today:${q.ago}`, () => listToday(q)));
    return;
  }

  // 原文の1行。詳細より露出量が多いので、entry.mjs 側で鍵らしい値を伏せて長さを切る。
  // 下の detailMatch は末尾 $ で閉じていて / を含まないので構造上ぶつからないが、
  // 読み手が順序を気にしないで済むよう、具体的なほうを手前に置く
  const entryMatch = /^\/api\/sessions\/([\w.-]{1,80})\/entry\/([\w-]{1,80})$/.exec(pathname);
  if (entryMatch) {
    serveAsync(
      res,
      getRawEntry(entryMatch[1], entryMatch[2], { agentId: url.searchParams.get('agent') }),
      'その行が見つかりません',
    );
    return;
  }

  // サブエージェント1件の記録。これも detailMatch より手前に置く（具体的なほうから）。
  //
  // ここの [\w-]{1,64} は入口の粗いふるいであって、安全の根拠ではない。
  // 開くファイルは readdir が返した名前だけで、リクエストの文字列をパスに連結しない。
  // 理由は view/subagent.mjs の getSubagentDetail の JSDoc に書いてある
  const agentMatch = /^\/api\/sessions\/([\w.-]{1,80})\/subagents\/([\w-]{1,64})$/.exec(pathname);
  if (agentMatch) {
    serveAsync(res, getSubagentDetail(agentMatch[1], agentMatch[2]), 'その記録が見つかりません');
    return;
  }

  // いつもと比べてどうか。usage より手前に置く（長いほうから並べる、この並びの決まり）。
  //
  // 数値そのものと分けてある。こちらは直近24本を全文 parse するので実測 400〜700ms 掛かり、
  // 混ぜると数値の表示そのものが遅くなる。画面は先に数値を出し、遅れて差を書き足す
  const baselineMatch = /^\/api\/sessions\/([\w.-]{1,80})\/usage\/baseline$/.exec(pathname);
  if (baselineMatch) {
    serveAsync(
      res,
      coalesce(`baseline:${baselineMatch[1]}`, () => getSessionBaseline(baselineMatch[1])),
      'そのセッションが見つかりません',
    );
    return;
  }

  // そのセッションが何にトークンを使ったか。これも detailMatch より手前（具体的なほうから）。
  //
  // 詳細の応答に混ぜず別立てにしてある。/api/sessions/:id はセッションを開くたび毎回走るので、
  // ここに集計を足すと、数値を見ない人まで詳細を開く速度が落ちる
  const usageMatch = /^\/api\/sessions\/([\w.-]{1,80})\/usage$/.exec(pathname);
  if (usageMatch) {
    serveAsync(res, getSessionUsage(usageMatch[1]), 'そのセッションが見つかりません');
    return;
  }

  // 次のセッションへ引き継ぐ下書きの材料。窓を開いたときだけ引く
  const handoffMatch = /^\/api\/sessions\/([\w.-]{1,80})\/handoff$/.exec(pathname);
  if (handoffMatch) {
    serveAsync(res, getHandoff(handoffMatch[1]), 'そのセッションの会話ログが見つかりません');
    return;
  }

  const detailMatch = /^\/api\/sessions\/([\w.-]{1,80})$/.exec(pathname);
  if (detailMatch) {
    serveAsync(res, getSessionDetail(detailMatch[1]), 'そのセッションが見つかりません');
    return;
  }

  if (pathname === '/api/stream') {
    handleStream(req, res);
    return;
  }

  // 画面から起こしたぶんの台帳。まだ会話ログが無い時期でも、ここには最初から出ている
  if (pathname === '/api/runs') {
    sendJson(res, 200, { rows: runner.rows(), stats: runner.stats(), rate: runner.rateLimit() });
    return;
  }

  // 取りこぼしの穴埋め。SSE が切れているあいだに出た速報をここで拾う。
  // 完全一致なので、下の runMatch（:id）とはぶつからない
  if (pathname === '/api/runs/events') {
    sendJson(res, 200, runner.events(Number(url.searchParams.get('from'))));
    return;
  }

  // 実行専用の SSE。/api/stream には相乗りさせない（理由は handleRunStream に）
  if (pathname === '/api/runs/stream') {
    handleRunStream(req, res, Number(url.searchParams.get('from')));
    return;
  }

  // 起こすフォームが開いたときに1回だけ引く。ここを毎秒更新しない。
  //
  // **完全一致なので runMatch より手前に置く。** 下の正規表現は
  // `/api/runs/options` にも当たるので、順番を入れ替えると
  // 「そんな実行はありません」と 404 を返すようになる。
  //
  if (pathname === '/api/runs/options') {
    // **そのつど紙を読む。** 抱えると、設定モーダルで変えたのに
    // 起こすフォームが古い既定のまま開く（`run.dirs` を毎回読み直すのと同じ理由）
    const runDefaults = loadRunDefaults();
    sendJson(res, 200, {
      // 並べ直してから返す。allowedRunDirs() は Set の挿入順なので、
      // 一覧の並びが変わるたびに選択肢の順が動く（押す場所が毎回変わって使いにくい）
      cwds: allowedRunDirs().sort((a, b) => a.localeCompare(b)),
      // 語彙は spec.mjs のものをそのまま渡す。日本語も向こうに持たせてあるので、
      // 語を1つ増やすときに直すのは spec.mjs だけで済む（STATE_LABELS と同じ方針）。
      // bypassPermissions は CLAUDE_DECK_RUN_ALLOW_BYPASS が立っているときだけ混ざる
      modes: allowedModes().map((value) => ({
        value,
        label: PERMISSION_MODE_LABELS[value] ?? value,
        danger: value === BYPASS_MODE,
      })),
      // 設定で選んであればそれ、無ければ spec.mjs の既定。
      // **紙の値をそのまま信じない**（`parseRunDefaults` が語彙で濾したうえで来る）
      defaultMode: runDefaults.permissionMode ?? DEFAULT_PERMISSION_MODE,
      // **選ぶための材料であって、許可リストではない。** 中身は実際に使われたモデルで、
      // ここに無い名前も画面の自由入力から渡せる（recentModels の説明を見ること）
      ...(() => {
        const m = recentModels();
        // 切られたぶんの数だけ渡す。**0 のときも出す**（0 と不明を分ける）
        return { models: m.models, modelsOmitted: Math.max(0, m.total - m.models.length) };
      })(),
      // 設定で選んだモデル。候補（`models`）に無いこともあるので、画面はこれを別に見る
      defaultModel: runDefaults.model,
      efforts: EFFORTS,
      defaultEffort: runDefaults.effort,
      // `default` が null なら「上限なし」。**0 を入れない**（0 と不明を分ける）
      budget: {
        default: runDefaults.budgetUsd ?? DEFAULT_BUDGET_USD,
        min: BUDGET_MIN_USD,
        max: BUDGET_MAX_USD,
      },
      promptMax: PROMPT_MAX,
      // 掴めていなければフォームの時点で分かるようにする。押してから 503 で断るより早い。
      // **path と source は載せない。** 画面に出す用が無いのに、あると
      // ブラウザの履歴やスクリーンショットにローカルのパスが乗る
      claude: (({ ok, state, label, version, reason }) => (
        { ok, state, label, version, reason }
      ))(claudeInfo()),
      // 上限に達していれば、押す前に分かる
      runs: runner.stats(),
    });
    return;
  }

  const runMatch = /^\/api\/runs\/([\w-]{1,64})$/.exec(pathname);
  if (runMatch) {
    const run = runner.get(runMatch[1]);
    if (!run) sendJson(res, 404, { ok: false, reason: 'その実行は見つかりません' });
    else sendJson(res, 200, run);
    return;
  }

  // 設定モーダルが開いたときに1回だけ引く。生の Webhook URL は入らない
  if (pathname === '/api/settings/notify') {
    sendJson(res, 200, notifier.settings());
    return;
  }

  // 起こしてよいフォルダ。**セッション由来のぶんは入らない**（runDirsPayload を見よ）
  if (pathname === '/api/settings/rundirs') {
    sendJson(res, 200, runDirsPayload());
    return;
  }

  // 起こすときの既定値。選択肢そのもの（語彙・候補・範囲）は
  // `/api/runs/options` が持っているので、ここは**選んである値だけ**を返す
  if (pathname === '/api/settings/rundefaults') {
    sendJson(res, 200, runDefaultsPayload());
    return;
  }

  // 更新の状態。画面が読み込み時と30分ごとに引く。
  // そのつど紙を読み直してよい程度の頻度なので、起動時に1回だけ持つ形にはしない
  // （持つと、ランチャが裏で書き換えても画面が古いまま固まる）
  if (pathname === '/api/update') {
    // canApply だけは紙の中身ではなく、いまの起動のされ方の話。
    // だから parseUpdateState には持たせず、ここで足す。
    // これが無いと画面は押してみるまで分からず、押せない場所に更新ボタンが出る
    sendJson(res, 200, { ...readUpdate(), canApply: Boolean(launcherPath()) });
    return;
  }

  if (pathname === '/api/health') {
    // 自動起動されたサーバーの設定を確かめる唯一の手段。
    // notify.target はマスク済みしか入っていない（notify/index.mjs の health）
    const update = readUpdate();
    sendJson(res, 200, {
      ok: true, version: VERSION, configDir, clients: clients.size, notify: notifier.health(),
      // どう立ったか。ランチャがこれを見て「相乗りしてよい相手か」を決める。
      // 版だけでは分からない（開発リポジトリと入れた版の版が同じ日がある。実測で踏んだ）
      startedBy: startedBy(),
      // 画面からセッションを起こすための土台。掴めていなければここで分かる。
      // 起動直後は state:'checking'（ok は null。0 と不明を分けるのと同じ扱い）
      claude: claudeInfo(),
      // 数だけ。行そのものは /api/runs。裏で立っているサーバーが何本抱えているかを
      // ここから確かめられるようにしておく（自動起動されたぶんは画面が無くても動く）
      runs: runner.stats(),
      // 短い形だけ載せる。全部入りは /api/update
      update: { state: update.state, available: update.available },
      // こちらは丸ごと。自動起動には専用の窓口が無いので、短くすると見る手段が消える。
      // 設定の画面もここから1行を組む
      startup: readStartup(),
      // スキルの索引。**裏で走るものは見えるようにしておく。**
      // 書庫の画面は /api/archive の meta から同じものを読むが、
      // 画面を開かずに「索引ができているか」を確かめる手段がここしか無い
      skillIndex: skillIndexState(),
    });
    return;
  }

  // 他の非同期の窓口と同じく、失敗の受け皿を必ず付ける。
  // async 関数の拒否を拾わないと unhandled rejection になり、Node がプロセスを殺す
  serveStatic(res, pathname).catch(() => {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('server error');
  });
});

/**
 * そのポートを使っているのが ClaudeDeck 自身かどうかを尋ねる。
 *
 * @param {number} port 確かめるポート
 */
async function askRunning(port) {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok ? body : null;
  } catch {
    // 別のものが使っている、または応答しない
    return null;
  }
}

/**
 * 最後に listen を試した番号。
 *
 * 立ち上がりの知らせは `listen()` の外で1回だけ受ける（理由はそちらに書いた）ので、
 * 実ポートが取れなかったときの控えをここに置く。
 */
let lastTriedPort = 0;

/** ポートが埋まっていたら少しずつずらして探す。 */
function listen(port, attemptsLeft = 12) {
  lastTriedPort = port;
  server.once('error', async (err) => {
    if (err.code === 'EADDRINUSE') {
      // 自動起動でもう動いていることがある。二重に立てても監視が二重になるだけなので、
      // 相手が ClaudeDeck なら画面を開くだけにする。
      //
      // ただし**必ず譲るわけではない**。相手が手で立てた server.mjs で、
      // こちらがランチャ経由なら、譲るとランチャの窓が開発サーバーを映してしまう
      // （更新ボタンが死ぬ。理由は shared/portclaim.mjs に書いた）。判断はそちらに寄せる
      const running = await askRunning(port);
      if (running) {
        const theirs = typeof running.startedBy === 'string' ? running.startedBy : null;
        if (decidePortClash({ mine: startedBy(), theirs }) === 'yield') {
          const url = `http://${HOST}:${port}/`;
          console.log('ClaudeDeck はすでに起動しています');
          console.log(`  ${url}`);
          if (!noOpen) openBrowser(url);
          process.exit(0);
        }
        // ずらす側へ落ちる。何番になったかは下の listen が出す
        console.log(`ポート ${port} は手で立てた ClaudeDeck が使っています。番号をずらします`);
      }

      if (attemptsLeft > 0) {
        listen(port + 1, attemptsLeft - 1);
        return;
      }
    }
    console.error(`起動できませんでした: ${err.message}`);
    process.exit(1);
  });

  server.listen(port, HOST);
}

/*
 * 立ち上がったときの1回。**`listen()` の中に置かない。**
 *
 * `server.listen(port, host, cb)` の cb は listening の一度きりの受け手として積まれるが、
 * 発火しなかったぶんは外れずに残る。だから番号をずらすたびに1つ増え、
 * 最後に立ったときへ**まとめて**降ってくる。
 *
 * 実測（4400 が埋まっていて 4401 へずれた回）では、監視とフラッシュのタイマが2セット立ち、
 * コンソールには古い番号の URL が出た。12 回ずらせば12セットになる。
 * 受ける口を外に1つ置けば、何回ずれても1回で済む。
 */
server.once('listening', () => {
  // 書き込みの門番が host と origin を照合するのに要る。決まってから入れる
  boundPort = server.address()?.port ?? lastTriedPort;
  const url = `http://${HOST}:${boundPort}/`;

  // 実ポートが決まってから置く。外から 4317 決め打ちで探されないように。
  // 書けなくてもサーバーは動くべきなので、失敗を致命扱いにしない
  let portFileError = null;
  if (writesPortFile) {
    try {
      writePortFile(portFile, {
        port: boundPort,
        pid: process.pid,
        url: `http://${HOST}:${boundPort}/`,
        version: VERSION,
        startedAt: Date.now(),
      });
    } catch (err) {
      portFileError = errText(err);
    }
  }

  const w = startWatching();
  console.log('ClaudeDeck');
  console.log(`  ${url}`);
  console.log(`  読み取り元: ${configDir}`);
  if (!w.okProjects) console.log('  （ファイル監視が使えないため定期確認のみで動きます）');
  if (portFileError) console.log(`  （実ポートを書き出せませんでした: ${portFileError}）`);
  // 通知の行は有効なときと、書き間違えているときだけ出る。設定していなければ黙る
  const notifyLine = notifier.banner();
  if (notifyLine) console.log(`  ${notifyLine}`);
  console.log('  終了するには Ctrl+C');

  // 深いリンクに使う。ポートはずれることがあるので、決まってから渡す
  notifier.setBaseUrl(url);
  // 送信は refresh() とは別の時計で回す。flush は refresh を呼ばず、待たない
  const flush = setInterval(() => { notifier.flush(); }, FLUSH_MS);
  flush.unref();
  timers.push(flush);

  // claude CLI を1回だけ探して版を読む。結果は /api/health の claude に出る。
  // 掴めなくてもダッシュボードとしては動くので、待たないし致命扱いにもしない。
  // probeClaude は必ず解決するが、約束どおり受け皿は付けておく
  probeClaude().catch(() => {});

  // スキルの索引を裏で作る。**待たない。** 全ログを1回舐めるので実測 6 秒かかり、
  // ここで待つと画面が出るまで固まる。できるまでのあいだ書庫はスキルで絞れないが、
  // そのことは /api/archive の meta.skillIndex で画面へ伝わる。
  // 2回目以降は、大きさと更新時刻が変わったものだけ読み直す（ふつうは一瞬）
  buildSkillIndex().catch(() => {});

  refresh(true);
  if (!noOpen) openBrowser(url);
});

/**
 * 既定のブラウザで開く。**開けなくても落とさない**（URL は先に表示してある）。
 *
 * @param {string} url 開く先
 */
function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* 開けなくても URL は表示済み */
  }
}

/*
 * 最後の受け皿。「未知の形で落ちない」を、拾い漏らした例外にも効かせる。
 *
 * Node 18 以降は拾われなかった例外・拒否でプロセスが終わる。
 * このアプリでそれが起きると、画面が死ぬだけでなく通知も黙って止まる。
 * 「返事待ちに気づけない」を埋めるための道具が、気づけないまま止まるのがいちばん困る。
 *
 * 一般には「状態が壊れたまま走らせるな」で終了が正しい。
 * ここで生かすほうを選べるのは、読み取り専用のローカル画面で、
 * 壊れて困る書き込み中の状態を持たないため（設定の保存だけが例外で、
 * そちらは一時ファイルへ書いてから rename している）。
 */
for (const [event, label] of [['uncaughtException', '想定外の例外'], ['unhandledRejection', '拾われなかった失敗']]) {
  process.on(event, (err) => {
    console.error(`${label}: ${err?.stack ?? err}`);
    console.error('  （落とさずに続けます）');
  });
}

const port = Number(process.env.CLAUDE_DECK_PORT) || DEFAULT_PORT;
listen(port);

/** 畳んでいる最中かどうか。Ctrl+C の連打や、quit と signal の重なりで二重に走らせない。 */
let shuttingDown = false;

/**
 * 行儀よく畳む。
 *
 * 入口は3つ（Ctrl+C・SIGTERM・POST /api/quit）あるが、やることは同じなのでここに寄せる。
 *
 * @param {number} [code] 終了コード
 */
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const w of watchers) {
    try { w.close(); } catch { /* すでに閉じている */ }
  }
  for (const t of timers) clearInterval(t);

  // 起こした子を畳みにいく。**待たない。**
  // `stopClaude` の3段（stdin を閉じる → taskkill /T → taskkill /T /F）は最長5秒かかるが、
  // 下の 500ms より長く待つと Ctrl+C がすぐ効かなくなる。
  // 1段目の stdin を閉じるところまでは同期で始まり、行儀のよい相手はそれで終わる（実測 close code=0）。
  // 5秒に間に合わなかったぶんは、下の process.on('exit') が木ごと落とす
  runner.shutdown().catch(() => { /* 畳む途中の失敗は見送る */ });
  director.shutdown().catch(() => { /* 同じ */ });

  // 助言として置いた紙なので、畳めるときは消しておく。
  // 消し損ねても読む側は /api/health で裏を取る作りなので、そこは致命にならない。
  // 自分が置いたときだけ消す。置いていない紙は他のサーバーのものなので触らない
  if (writesPortFile) removePortFile(portFile);

  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 500);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => shutdown(0));
}

/**
 * 最後の後始末。畳みきれなかった子を、木ごと落とす。
 *
 * ここは**同期しか走らない。** `runner.shutdown()` は `await` を含むので、
 * このハンドラから呼んでも何もしないまま終わる。だから PID だけ受け取って
 * `killTreeSync`（`taskkill /T /F` の同期版）に任せる。
 *
 * 行儀を捨てるのは、ここへ来る時点でサーバーの寿命が尽きているため。
 * 上の `shutdown()` で 500ms 以内に畳めた子は `livePids()` に残らないので、
 * ここに残るのは Bash などを掴んだまま応じなかった子だけになる（実測でその子は3段目まで要った）。
 *
 * **`claude.exe` は孫を作る**（Bash ツール）。`child.kill()` では親しか落ちず、
 * 孫が画面にもタスクマネージャの見えるところにも出ないまま走り続ける。
 */
process.on('exit', () => {
  let pids;
  try { pids = [...runner.livePids(), ...director.livePids()]; } catch { return; }
  for (const pid of pids) {
    try { killTreeSync(pid); } catch { /* もう居ない・権限が足りない */ }
  }
});
