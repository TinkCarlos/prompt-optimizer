#!/usr/bin/env node
'use strict';
// Cross-host UserPromptSubmit hook and Stop check for prompt-optimizer.

const crypto = require('crypto');
const fs = require('fs');
const {
  shouldOmitNext, isSkillMetaRequest, isOptimizeOnly, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction,
  nextStepInstruction, composeInstruction, pendingReplyInstruction, nextReason,
} = require('./prompt-optimizer-policy.cjs');
const os = require('os');
const path = require('path');

const HOST = (process.argv[2] || 'claude').toLowerCase();
const STATE_ROOT = process.env.PROMPT_OPTIMIZER_STATE_DIR || path.join(os.homedir(), '.agents', 'hooks-state', 'prompt-optimizer');
const DEFAULT_NEXT_MODE = 'on';
const DEFAULT_SKILL = path.join(os.homedir(), '.' + HOST, 'skills', 'prompt-optimizer', 'SKILL.md');
const SKILL_PATH = process.env.PROMPT_OPTIMIZER_SKILL_PATH || DEFAULT_SKILL;

const BYPASS_PREFIX_RE = /^(?:(?:raw|原文|直接)\s*[:：]|(?:不优化|跳过优化)(?:\s*[:：]|\s|$))/i;
// Skip bare single-token /skill, @mention, $skill calls and built-in host control commands,
// but let `/skill <task body>` or `@file <task body>` pass through to the router.
const CONTROL_CMD_RE = /^\/(?:compact|clear|hooks?|help|status|model|models|config|permissions|mcp|memory|plugins?|login|logout|resume|rewind|rename|cost|doctor|init|exit|quit|ponytail(?:[:：][\w-]+)?(?=\s+(?:lite|full|ultra|off|status)\s*$))(?:\s|$)/i;
const MACHINE_RE = /^\s*(?:<\\?~?(?:hook_prompt|system-reminder|task-notification|cross-session-message|side-sessions-event|ci-monitor-event|send_user_message_question_reply)\b|\[(?:KROUTER_PROACTIVE|LMEMORY_PROACTIVE|PROMPT-OPTIMIZER)\b)/i;
const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_TRANSCRIPT_SCAN_BYTES = 64 * 1024 * 1024;
const TRANSCRIPT_CHUNK_BYTES = 4 * 1024 * 1024;

function isControlCommand(text) {
  return /^[/@$][^\s]+$/.test(text) || CONTROL_CMD_RE.test(text);
}

function isConfigArg(argText) {
  const lower = String(argText || '').trim().toLowerCase();
  return !lower || lower === 'on' || lower === 'off' || lower === 'status' ||
    lower === 'default on' || lower === 'default off' ||
    lower === 'next on' || lower === 'next off' ||
    lower === 'next default on' || lower === 'next default off';
}

function out(obj) {
  if (obj) process.stdout.write(JSON.stringify(obj) + '\n');
}

function hashId(id) {
  return crypto.createHash('sha256').update(String(id || 'default')).digest('hex').slice(0, 16);
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function maybePruneStateDir(dir) {
  try {
    const marker = path.join(dir, '.last-prune');
    const now = Date.now();
    try {
      const st = fs.statSync(marker);
      if (now - st.mtimeMs < PRUNE_INTERVAL_MS) return;
    } catch (_) {}
    atomicWrite(marker, String(now));
    for (const name of fs.readdirSync(dir)) {
      if (!/^(?:(?:[a-z]+-)?session-|turn-)[0-9a-f]+\.json(?:\.tmp-\d+)?$/i.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > STATE_TTL_MS) fs.unlinkSync(full);
      } catch (_) {}
    }
  } catch (_) {}
}

function defaultModeFile() {
  return path.join(STATE_ROOT, 'default-mode.txt');
}

function readDefaultMode() {
  try {
    const m = fs.readFileSync(defaultModeFile(), 'utf8').trim().toLowerCase();
    if (m === 'on' || m === 'off') return m;
  } catch (_) {}
  return 'on';
}

function nextDefaultModeFile() {
  return path.join(STATE_ROOT, HOST + '-next-default-mode.txt');
}

function readNextDefaultMode() {
  try {
    const m = fs.readFileSync(nextDefaultModeFile(), 'utf8').trim().toLowerCase();
    if (m === 'on' || m === 'off') return m;
  } catch (_) {}
  return DEFAULT_NEXT_MODE;
}

function sessionFile(sessionId) {
  return path.join(STATE_ROOT, HOST + '-session-' + hashId(sessionId) + '.json');
}

function readSession(sessionId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionFile(sessionId), 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const mode = parsed.mode === 'on' || parsed.mode === 'off' ? parsed.mode : null;
      const nextMode = parsed.nextMode === 'on' || parsed.nextMode === 'off' ? parsed.nextMode : null;
      return {
        mode, nextMode, suppressNext: parsed.suppressNext === true,
        explicitRewrite: parsed.explicitRewrite === true,
        confirmationTurn: parsed.confirmationTurn || '',
        confirmedOptimizerReply: parsed.confirmedOptimizerReply === true,
      };
    }
  } catch (_) {}
  return { mode: null, nextMode: null, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '', suppressNext: false };
}

function writeConfig(file, content) {
  try {
    atomicWrite(file, content);
    return true;
  } catch (error) {
    process.stderr.write('prompt-optimizer: could not save settings (' + (error.code || error.name) + ')\n');
    return false;
  }
}

function writeSession(sessionId, state) {
  const saved = writeConfig(sessionFile(sessionId), JSON.stringify({
    mode: state.mode === 'on' || state.mode === 'off' ? state.mode : null,
    nextMode: state.nextMode === 'on' || state.nextMode === 'off' ? state.nextMode : null,
    ...(state.confirmedOptimizerReply ? { confirmedOptimizerReply: true } : {}),
    ...(state.explicitRewrite ? { explicitRewrite: true } : {}),
    ...(state.confirmationTurn ? { confirmationTurn: state.confirmationTurn } : {}),
    ...(state.suppressNext ? { suppressNext: true } : {}),
  }));
  if (saved) maybePruneStateDir(STATE_ROOT);
  return saved;
}

function resolveModes(session) {
  const rewriteEnabled = (session.mode || readDefaultMode()) === 'on';
  let nextEnabled;
  if (session.nextMode === 'on' || session.nextMode === 'off') {
    nextEnabled = session.nextMode === 'on';
  } else if (!rewriteEnabled) {
    nextEnabled = false;
  } else {
    nextEnabled = readNextDefaultMode() === 'on';
  }
  return { rewriteEnabled, nextEnabled };
}

function extractClaudeCodexText(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.content === 'string') return entry.content;
  const msg = entry.message;
  if (msg && typeof msg.content === 'string') return msg.content;
  const parts = Array.isArray(msg && msg.content) ? msg.content : (Array.isArray(entry.content) ? entry.content : null);
  if (parts) {
    return parts.map((p) => (p && typeof p === 'object' && p.type === 'text' ? String(p.text || '') : '')).filter(Boolean).join('\n');
  }
  const payload = entry.payload;
  if (payload && payload.type === 'message' && Array.isArray(payload.content)) {
    return payload.content.map((p) => (p && typeof p === 'object' && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  }
  return '';
}

function getEntryRole(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.type === 'user' || entry.role === 'user') return 'user';
  if (entry.type === 'assistant' || entry.role === 'assistant') return 'assistant';
  if (entry.message && (entry.message.role === 'user' || entry.message.role === 'assistant')) return entry.message.role;
  if (entry.type === 'response_item' && entry.payload && entry.payload.type === 'message') {
    if (entry.payload.role === 'user' || entry.payload.role === 'assistant') return entry.payload.role;
  }
  return null;
}

function isCompactionEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.type === 'compacted' || entry.isCompactSummary) return true;
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') return true;
  if (entry.payload && typeof entry.payload === 'object' &&
      (entry.payload.type === 'compacted' || entry.payload.type === 'context_compacted')) {
    return true;
  }
  return false;
}

function readHostTranscriptSlice(fd, start, end) {
  const len = end - start;
  if (len <= 0) return { rows: [], firstCompleteOffset: start };
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, start);
  let firstCompleteOffset = start;
  let contentBuf = buf;
  if (start > 0) {
    const nlIdx = buf.indexOf(0x0a);
    if (nlIdx === -1) {
      return { rows: [], firstCompleteOffset: end };
    }
    firstCompleteOffset = start + nlIdx + 1;
    contentBuf = buf.subarray(nlIdx + 1);
  }
  const lines = contentBuf.toString('utf8').split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    if (!line) continue;
    try {
      const d = JSON.parse(line);
      if (d && typeof d === 'object') rows.push(d);
    } catch (_) {}
  }
  return { rows, firstCompleteOffset };
}

function scanHostRows(rows, normalizedCur, state) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const entry = rows[i];
    if (isCompactionEntry(entry)) {
      return { hasTranscriptTruth: true, lastReplyWasOptimizerPrompt: false };
    }
    const role = getEntryRole(entry);
    if (role === 'assistant') {
      const text = extractClaudeCodexText(entry).trim();
      if (!text) {
        state.sawPostUserActivity = true;
        continue;
      }
      return { hasTranscriptTruth: true, lastReplyWasOptimizerPrompt: looksLikeOptimizedPrompt(text) };
    }
    if (role === 'user') {
      const uText = unwrapHarnessPrompt(extractClaudeCodexText(entry));
      // Tool results in Claude Code appear as role='user' with empty text; do not treat as a human turn boundary.
      if (!uText) {
        state.sawPostUserActivity = true;
        continue;
      }
      if (!state.skippedCurrentUser && !state.sawPostUserActivity && normalizedCur && uText === normalizedCur) {
        state.skippedCurrentUser = true;
        continue;
      }
      // Hit an earlier user turn before any assistant text reply (e.g., tool-only or interrupted turn).
      return { hasTranscriptTruth: true, lastReplyWasOptimizerPrompt: false };
    }
  }
  return null;
}

function inspectHostTranscript(tpath, curPrompt) {
  const result = { hasTranscriptTruth: false, lastReplyWasOptimizerPrompt: false };
  if (!tpath) return result;
  const normalizedCur = unwrapHarnessPrompt(curPrompt);
  let fd = null;
  try {
    const size = fs.statSync(tpath).size;
    fd = fs.openSync(tpath, 'r');
    let tailFirstComplete = size;
    let tailState = { skippedCurrentUser: false, sawPostUserActivity: false };
    for (const maxBytes of [256 * 1024, 1024 * 1024, 4 * 1024 * 1024]) {
      const start = Math.max(0, size - maxBytes);
      const slice = readHostTranscriptSlice(fd, start, size);
      tailFirstComplete = slice.firstCompleteOffset;
      tailState = { skippedCurrentUser: false, sawPostUserActivity: false };
      const found = scanHostRows(slice.rows, normalizedCur, tailState);
      if (found) return found;
      if (start === 0) return result;
    }
    if (size > 4 * 1024 * 1024) {
      const floor = Math.max(0, size - MAX_TRANSCRIPT_SCAN_BYTES);
      let cursor = size - 4 * 1024 * 1024;
      let chunkEnd = tailFirstComplete;
      while (cursor > floor) {
        const nextStart = Math.max(floor, cursor - TRANSCRIPT_CHUNK_BYTES);
        const slice = readHostTranscriptSlice(fd, nextStart, chunkEnd);
        const found = scanHostRows(slice.rows, normalizedCur, tailState);
        if (found) return found;
        chunkEnd = slice.firstCompleteOffset;
        cursor = nextStart;
      }
    }
  } catch (_) {
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
  return result;
}

function wrapContext(text, eventName) {
  return {
    hookSpecificOutput: {
      hookEventName: eventName || 'UserPromptSubmit',
      additionalContext: text,
    },
  };
}

function nextStepRefreshInstruction(afterCompaction) {
  const lead = afterCompaction
    ? 'Context was compacted (this turn only; resume prompt routing on the next user message):'
    : 'Long-turn reminder (this turn only; resume prompt routing on the next user message):';
  return `${lead}\n${nextStepInstruction(SKILL_PATH)}`;
}

function nextTurnFile({ session_id, turn_id }, phase = 'injected') {
  if (!session_id || (HOST === 'codex' && !turn_id)) return null;
  const identity = JSON.stringify([HOST + '-next', session_id, turn_id || '', phase]);
  return path.join(STATE_ROOT, 'turn-' + hashId(identity) + '.json');
}

function outputUserPrompt(payload, primary, includeNext, routerLast = false) {
  const mark = includeNext && nextTurnFile(payload);
  if (mark) {
    try {
      const turn = payload.turn_id ? {} : {
        prompt: hashId(unwrapHarnessPrompt(payload.prompt)),
        generation: crypto.randomUUID(),
      };
      atomicWrite(mark, JSON.stringify(turn));
      maybePruneStateDir(STATE_ROOT);
    } catch (error) {
      process.stderr.write('prompt-optimizer: cannot record turn (' + (error.code || error.name) + ')\n');
    }
  }
  return out(wrapContext(composeInstruction(primary, includeNext, routerLast, SKILL_PATH)));
}

function rememberRewriteTurn(payload, session) {
  const confirmationTurn = HOST === 'codex' ? String(payload.turn_id || '') : '';
  writeSession(String(payload.session_id || 'default'), { ...session, explicitRewrite: true, confirmationTurn });
}

function stopEvidence(payload, turn) {
  if (!payload.transcript_path || !fs.existsSync(payload.transcript_path)) return { preserveResult: HOST === 'codex' };
  const fd = fs.openSync(payload.transcript_path, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const { rows } = readHostTranscriptSlice(fd, Math.max(0, size - 1024 * 1024), size);
    if (turn.prompt) {
      const idx = rows.findLastIndex(row => getEntryRole(row) === 'user' && extractClaudeCodexText(row));
      const user = rows[idx];
      if (user && hashId(unwrapHarnessPrompt(extractClaudeCodexText(user))) !== turn.prompt) return null;
      const reply = rows.slice(idx + 1).findLast(row => getEntryRole(row) === 'assistant' && extractClaudeCodexText(row));
      if (!reply || extractClaudeCodexText(reply).trim() !== payload.last_assistant_message.trim()) return null;
    }
    const meta = HOST === 'codex' && (size <= 1024 * 1024 ? rows[0] : readHostTranscriptSlice(fd, 0, 256 * 1024).rows[0]);
    const source = meta?.type === 'session_meta' && meta.payload?.source;
    return { preserveResult: HOST === 'codex' && (!source || source === 'exec') };
  } finally {
    fs.closeSync(fd);
  }
}

function checkCodexStop(payload, session) {
  if (HOST === 'codex' && payload.session_id && session.confirmationTurn &&
      session.confirmationTurn === String(payload.turn_id || '')) {
    const confirmed = looksLikeOptimizedPrompt(payload.last_assistant_message);
    writeSession(String(payload.session_id), {
      ...session,
      confirmationTurn: '',
      confirmedOptimizerReply: confirmed,
      explicitRewrite: confirmed ? session.explicitRewrite : false,
    });
  }
  const mark = nextTurnFile(payload);
  if (!mark || !fs.existsSync(mark)) return;
  // Only resume a peer hook's continuation after observing this turn's initial Stop.
  const turn = JSON.parse(fs.readFileSync(mark, 'utf8'));
  if (payload.stop_hook_active && !turn.seen) return;
  if (session.suppressNext || !resolveModes(session).nextEnabled ||
      payload.agent_id || payload.error || ['aborted', 'error'].includes(payload.status)) return;
  const reason = !payload.background_tasks?.length && nextReason(payload.last_assistant_message);
  const evidence = reason && stopEvidence(payload, turn);
  if (evidence === null) return;
  if (!turn.seen) atomicWrite(mark, JSON.stringify({ ...turn, seen: true }));
  if (!reason) return;
  // Peer hooks may revise the reply or use tools. The budget belongs to the user turn.
  const claim = nextTurnFile(payload, ['continued', turn.generation, '']);
  try {
    fs.writeFileSync(claim, '{}', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return;
  }
  // codex exec exports only the last assistant message, including when no transcript is saved.
  const exportNote = evidence.preserveResult
    ? '\nThis client requires the full answer. Preserve the preceding full answer verbatim. Output only that answer followed by the missing footer if allowed.'
    : '';
  return out({ decision: 'block', reason: reason + exportNote });
}

function saveFailed() {
  return out(wrapContext('[PROMPT-OPTIMIZER CONFIG] Could not save settings. Report the failure and do nothing else.'));
}

function handleCommand(payload, previous, argText, optimizeOnly) {
  const sessionId = String(payload.session_id || 'default');
  const trimmed = argText.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    const preservedNextMode = previous.nextMode === 'off' ? 'off' : null;
    if (!writeSession(sessionId, { mode: 'off', nextMode: preservedNextMode, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '', suppressNext: false })) return saveFailed();
    return out(wrapContext('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.'));
  }
  if (lower === 'on') {
    if (!writeSession(sessionId, { ...previous, mode: 'on', confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' })) return saveFailed();
    return out(wrapContext('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.'));
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (!writeConfig(defaultModeFile(), nextDefault)) return saveFailed();
    return out(wrapContext(`[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    if (!writeSession(sessionId, { ...previous, nextMode, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' })) return saveFailed();
    return out(wrapContext(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (!writeConfig(nextDefaultModeFile(), nextDefault)) return saveFailed();
    return out(wrapContext(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions for new ${HOST} sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'status' || trimmed === '') {
    const defMode = readDefaultMode();
    const defNext = readNextDefaultMode();
    const curMode = previous.mode || `${defMode} (inherited default)`;
    const effective = resolveModes(previous);
    const curNext = previous.nextMode
      ? previous.nextMode
      : (!effective.rewriteEnabled ? 'off (follows rewrite off)' : `${defNext} (inherited default)`);
    return out(wrapContext(
      `[PROMPT-OPTIMIZER CONFIG] Rewrite: ${curMode} (default: ${defMode}); Next-step suggestions: ${curNext} (default: ${defNext}). ` +
      'Commands: `/prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off`, or `/prompt-optimizer <prompt to optimize>`; prefix a message with `raw:` to bypass once. Reply to the user with a brief summary.'
    ));
  }

  // Explicit invocation with a payload works even when auto mode is off.
  if (!optimizeOnly) {
    rememberRewriteTurn(payload, { ...previous, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' });
  } else {
    const nextSuppress = true;
    if (previous.confirmedOptimizerReply || previous.explicitRewrite || previous.confirmationTurn || previous.suppressNext !== nextSuppress) {
      writeSession(sessionId, { ...previous, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '', suppressNext: nextSuppress });
    }
  }
  return out(wrapContext(gateInstruction(true, SKILL_PATH, optimizeOnly)));
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
  } catch (_) {
    return;
  }
  let payload;
  try {
    payload = JSON.parse(raw || '{}');
  } catch (_) {
    return;
  }
  if (!payload || typeof payload !== 'object') return;

  const sessionId = String(payload.session_id || 'default');
  const previous = readSession(sessionId);

  const hookEvent = String(payload.hook_event_name || '');
  const source = String(payload.source || '').toLowerCase();
  if (hookEvent === 'Stop') return checkCodexStop(payload, previous);
  if (hookEvent === 'SessionStart' || (!payload.prompt && source === 'compact')) {
    const cleared = { ...previous, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' };
    if (previous.confirmedOptimizerReply || previous.explicitRewrite || previous.confirmationTurn) writeSession(sessionId, cleared);
    if (source === 'compact') {
      const { nextEnabled } = resolveModes(cleared);
      if (nextEnabled && !cleared.suppressNext) {
        return out(wrapContext(nextStepRefreshInstruction(true), 'SessionStart'));
      }
    }
    return;
  }

  const rawPrompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
  if (!rawPrompt || MACHINE_RE.test(rawPrompt)) return;
  const prompt = unwrapHarnessPrompt(rawPrompt);
  if (!prompt || MACHINE_RE.test(prompt) || /^A1:\s/.test(prompt)) return;

  const cmdMatch = prompt.match(/^[/@$]prompt-optimizer(?:[:：]prompt-optimizer)?(?:\s+([\s\S]*))?$/i);
  const cmdArg = cmdMatch ? (cmdMatch[1] || '').trim() : '';
  // Claude-compatible hosts identify turns by session only. Retire the last marker on a real new input.
  if (payload.session_id && !payload.turn_id && HOST !== 'codex') {
    try {
      fs.rmSync(nextTurnFile(payload), { force: true });
    } catch (error) {
      if (cmdMatch && isConfigArg(cmdArg) && cmdArg && cmdArg.toLowerCase() !== 'status') return saveFailed();
      throw error;
    }
  }
  const { rewriteEnabled, nextEnabled: nextModeEnabled } = resolveModes(previous);
  const isBypass = BYPASS_PREFIX_RE.test(prompt);
  const optimizeOnly = cmdMatch
    ? isOptimizeOnly(cmdArg, true)
    : (rewriteEnabled && !isBypass && isOptimizeOnly(prompt, false));
  const isMetaCmd = Boolean(cmdMatch && cmdArg && !optimizeOnly && !isConfigArg(cmdArg) && isSkillMetaRequest(cmdArg));

  if (cmdMatch && !isMetaCmd) return handleCommand(payload, previous, cmdArg, optimizeOnly);

  const nextState = {
    ...previous,
    confirmedOptimizerReply: false,
    explicitRewrite: false,
    confirmationTurn: '',
    suppressNext: optimizeOnly || shouldOmitNext(prompt) || isBypass,
  };
  const syncSession = (overrides) => {
    const finalState = overrides ? { ...nextState, ...overrides } : nextState;
    if (
      previous.confirmedOptimizerReply !== finalState.confirmedOptimizerReply ||
      previous.explicitRewrite !== finalState.explicitRewrite ||
      previous.confirmationTurn !== finalState.confirmationTurn ||
      previous.suppressNext !== finalState.suppressNext
    ) {
      writeSession(sessionId, finalState);
    }
  };

  if (optimizeOnly) {
    syncSession();
    return out(wrapContext(gateInstruction(true, SKILL_PATH, true)));
  }
  if (isControlCommand(prompt)) {
    if (previous.confirmedOptimizerReply || previous.explicitRewrite || previous.confirmationTurn) {
      writeSession(sessionId, { ...previous, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' });
    }
    return;
  }

  const nextEnabled = nextModeEnabled && !nextState.suppressNext;
  const allowConfirm = rewriteEnabled || previous.explicitRewrite || previous.confirmedOptimizerReply;
  if (!allowConfirm && !nextEnabled) {
    syncSession();
    return;
  }

  const tx = inspectHostTranscript(String(payload.transcript_path || ''), prompt);
  const isAwaiting = allowConfirm && (tx.hasTranscriptTruth ? tx.lastReplyWasOptimizerPrompt : previous.confirmedOptimizerReply);
  if (isAwaiting) {
    if (isBypass) {
      syncSession();
      return;
    }
    syncSession({
      explicitRewrite: !rewriteEnabled,
      confirmationTurn: HOST === 'codex' ? String(payload.turn_id || '') : '',
    });
    return outputUserPrompt(payload, pendingReplyInstruction(SKILL_PATH), nextEnabled);
  }

  if (!rewriteEnabled && !nextEnabled) {
    syncSession();
    return;
  }

  if (isBypass) {
    syncSession();
    return;
  }

  if (!rewriteEnabled) {
    syncSession();
    if (!nextEnabled) return;
    return outputUserPrompt(payload, '', nextEnabled);
  }

  syncSession({ confirmationTurn: HOST === 'codex' ? String(payload.turn_id || '') : '' });
  return outputUserPrompt(payload, gateInstruction(false, SKILL_PATH, false, tx.hasTranscriptTruth), nextEnabled, true);
}

try {
  main();
} catch (error) {
  process.stderr.write('prompt-optimizer: ' + (error.code || error.name) + '\n');
}
