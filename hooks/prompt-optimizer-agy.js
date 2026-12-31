#!/usr/bin/env node
'use strict';
// Antigravity PreInvocation and Stop hooks for prompt-optimizer.

const crypto = require('crypto');
const fs = require('fs');
const {
  BYPASS_PREFIX_RE, isControlCommand, isConfigArg, parseReframeArg, atomicWrite, readModeFile, writeConfig, maybePruneStateDir,
  shouldOmitNext, isSkillMetaRequest, isOptimizeOnly, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction,
  nextStepInstruction, composeInstruction, pendingReplyInstruction, nextReason, hasValidSuggestion,
} = require('./prompt-optimizer-policy.cjs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const STATE_ROOT = process.env.AGY_HOOK_STATE_DIR || path.join(os.homedir(), '.gemini', 'config', 'hooks', 'state');
const STATE_DIR = path.join(STATE_ROOT, 'prompt-optimizer');
const SKILL_PATH = process.env.PROMPT_OPTIMIZER_SKILL_PATH || path.join(os.homedir(), '.gemini', 'config', 'skills', 'prompt-optimizer', 'SKILL.md');

const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const NEXT_STEP_REFRESH_STEPS = Math.max(1, Number.parseInt(process.env.PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS || '16', 10) || 16);
const MAX_TRANSCRIPT_SCAN_BYTES = 64 * 1024 * 1024;
const TRANSCRIPT_CHUNK_BYTES = 4 * 1024 * 1024;

function out(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function hashId(id) {
  return crypto.createHash('sha256').update(String(id || 'default')).digest('hex').slice(0, 16);
}

const BLOCK_TAG_RE = /<(\/?)(USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/g;

function isAllWhitespace(s, start, end) {
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i);
    if (c !== 32 && c !== 10 && c !== 13 && c !== 9 && c !== 12 && c !== 11 && c !== 160 && !/\s/.test(s[i])) {
      return false;
    }
  }
  return true;
}

function parseTopLevelBlocks(raw) {
  const s = String(raw || '');
  const tokens = [];
  BLOCK_TAG_RE.lastIndex = 0;
  let m;
  while ((m = BLOCK_TAG_RE.exec(s)) !== null) {
    tokens.push({ index: m.index, end: m.index + m[0].length, isClose: Boolean(m[1]), tag: m[2] });
  }
  const k = tokens.length;
  if (!k) return { text: unwrapHarnessPrompt(s), outerMeta: '' };

  const validTailAfter = new Uint8Array(k);
  const blockCloseIdx = new Int32Array(k).fill(-1);
  const firstCloseIdx = new Int32Array(k).fill(-1);
  const unmatchedClose = { ADDITIONAL_METADATA: [], USER_SETTINGS_CHANGE: [] };
  const unmatchedValidClose = { ADDITIONAL_METADATA: [], USER_SETTINGS_CHANGE: [] };
  const unclosedFallback = { ADDITIONAL_METADATA: -1, USER_SETTINGS_CHANGE: -1 };
  const nextClose = { ADDITIONAL_METADATA: -1, USER_SETTINGS_CHANGE: -1 };
  let nearestValidUrClose = -1;
  let lastValidUrClose = -1;
  let lastUrClose = -1;

  for (let i = k - 1; i >= 0; i--) {
    const tok = tokens[i];
    if (tok.isClose) {
      const nextStart = i + 1 < k ? tokens[i + 1].index : s.length;
      const nextIsBlock = i + 1 < k && !tokens[i + 1].isClose && blockCloseIdx[i + 1] !== -1;
      const canFollow = i + 1 === k || (nextIsBlock && (tok.tag !== 'USER_REQUEST' || tokens[i + 1].tag !== 'USER_REQUEST'));
      const tailOk = isAllWhitespace(s, tok.end, nextStart) && canFollow;
      if (tailOk) validTailAfter[i] = 1;
      if (tok.tag === 'USER_REQUEST') {
        if (lastUrClose === -1) lastUrClose = i;
        if (tailOk) {
          nearestValidUrClose = i;
          if (lastValidUrClose === -1) lastValidUrClose = i;
          unclosedFallback.ADDITIONAL_METADATA = -1;
          unclosedFallback.USER_SETTINGS_CHANGE = -1;
        }
      } else {
        unmatchedClose[tok.tag].push(i);
        if (tailOk) {
          unmatchedValidClose[tok.tag].push(i);
          unclosedFallback[tok.tag] = i;
        } else if (unclosedFallback[tok.tag] === -1) {
          unclosedFallback[tok.tag] = i;
        }
        nextClose[tok.tag] = i;
      }
    } else if (tok.tag === 'USER_REQUEST') {
      if (nearestValidUrClose !== -1) blockCloseIdx[i] = nearestValidUrClose;
    } else {
      const stack = unmatchedClose[tok.tag];
      const validStack = unmatchedValidClose[tok.tag];
      let c = -1;
      if (validStack.length) {
        c = validStack.pop();
        while (stack.length && stack.pop() !== c) {}
      } else if (stack.length) {
        c = stack.pop();
      } else {
        c = unclosedFallback[tok.tag];
      }
      firstCloseIdx[i] = c !== -1 ? c : nextClose[tok.tag];
      if (c !== -1 && validTailAfter[c]) blockCloseIdx[i] = c;
    }
  }

  const userRequests = [];
  const outerMetas = [];
  const unwrappedParts = [];
  let hasUserRequest = false;
  let outsideStart = 0;

  for (let i = 0; i < k; i++) {
    const tok = tokens[i];
    if (tok.isClose) continue;
    if (tok.tag === 'USER_REQUEST') {
      let closeIdx = -1;
      if (lastValidUrClose > i) {
        let depth = 1;
        let firstBoundary = -1;
        for (let j = i + 1; j <= lastValidUrClose; j++) {
          if (tokens[j].tag !== 'USER_REQUEST') continue;
          if (tokens[j].isClose) {
            depth--;
            if (validTailAfter[j] && firstBoundary === -1) firstBoundary = j;
            if (depth === 0) {
              if (validTailAfter[j]) { closeIdx = j; break; }
              depth = 1;
            }
          } else {
            depth++;
          }
        }
        if (closeIdx === -1) closeIdx = firstBoundary;
      } else if (lastUrClose > i) {
        closeIdx = lastUrClose;
      }
      if (closeIdx === -1) continue;
      hasUserRequest = true;
      const body = s.slice(tok.end, tokens[closeIdx].index).trim();
      if (body) userRequests.push(body);
      i = closeIdx;
    } else {
      const closeIdx = blockCloseIdx[i] !== -1 ? blockCloseIdx[i] : firstCloseIdx[i];
      if (closeIdx === -1) continue;
      unwrappedParts.push(s.slice(outsideStart, tok.index));
      outsideStart = tokens[closeIdx].end;
      if (tok.tag === 'ADDITIONAL_METADATA') {
        const body = s.slice(tok.end, tokens[closeIdx].index).trim();
        if (body) outerMetas.push(body);
      }
      i = closeIdx;
    }
  }
  unwrappedParts.push(s.slice(outsideStart));
  return {
    text: unwrapHarnessPrompt(hasUserRequest ? userRequests.join('\n') : unwrappedParts.join('').trim()),
    outerMeta: outerMetas.join('\n'),
  };
}

function extractUserText(raw) {
  return parseTopLevelBlocks(raw).text;
}

function digestText(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 16);
}

function isMachinePrompt(raw) {
  const s = String(raw || '');
  return !s.trim() || /^\s*(?:\[plan review(?:\s+due)?\]|<(?:hook_prompt|system-reminder|task-notification)\b)/i.test(s);
}

function isExplicitUserInput(d) {
  return Boolean(d && d.type === 'USER_INPUT' && (d.source === 'USER_EXPLICIT' || d.source == null));
}

function sameUserMessage(row, curText) {
  if (!row || !curText) return false;
  const rowText = extractUserText(row.content);
  if (!rowText) return false;
  if (rowText === curText) return true;
  if (Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content')) {
    const prefix = rowText.replace(/^<USER_REQUEST>\s*/, '').slice(0, 80);
    return prefix.length >= 20 && curText.startsWith(prefix);
  }
  return false;
}

function readTranscriptSliceRows(fd, start, end) {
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

function updateTranscriptSignals(rows, result, minStep) {
  for (let i = 0; i < rows.length; i++) {
    const d = rows[i];
    const si = d.step_index != null ? Number(d.step_index) : null;
    if (si != null && (result.latestTailStep == null || si > result.latestTailStep)) {
      result.latestTailStep = si;
    }
    if (minStep != null && si != null && si < minStep) continue;
    if (d.type === 'CHECKPOINT') {
      const ckStep = si != null ? si : (result.latestTailStep != null ? result.latestTailStep : 0);
      if (result.latestCheckpointStep == null || ckStep > result.latestCheckpointStep) {
        result.latestCheckpointStep = ckStep;
      }
    } else if (d.type === 'SYSTEM_MESSAGE' && String(d.content || '').includes('[PROMPT-OPTIMIZER NEXT-STEP]')) {
      const nsStep = si != null ? si : (result.latestTailStep != null ? result.latestTailStep : 0);
      if (result.latestNextStepInjectStep == null || nsStep > result.latestNextStepInjectStep) {
        result.latestNextStepInjectStep = nsStep;
      }
    }
  }
}

function inspectTailFinishAndTruth(rows, fromIdx) {
  const pendingTaskIds = new Set();
  let hasAnonRunningAfterSys = false;
  for (let i = fromIdx; i < rows.length; i++) {
    const r = rows[i];
    const c = String(r.content || '');
    if (r.type === 'SYSTEM_MESSAGE' && (r.source === 'SYSTEM' || r.source == null)) {
      const hasMessageEnvelope = /(?:^|\n)\[Message\](?:\s|$)/i.test(c);
      const senderMatch = hasMessageEnvelope
        ? c.match(/(?:^|\n)\[Message\](?:(?!\bcontent=)[^\n])*?\bsender=([^\s]+)/i)
        : null;
      const taskMatch = hasMessageEnvelope
        ? null
        : c.match(/(?:^|\n)(?:Background notification:\s*)?Task id "([^"]+)"\s+finished\b/i);
      const completedId = (senderMatch && senderMatch[1]) || (taskMatch && taskMatch[1]) || null;
      if (completedId) pendingTaskIds.delete(completedId);
      else if (!hasMessageEnvelope) hasAnonRunningAfterSys = false;
    } else if (r.type === 'GENERIC' && r.status === 'DONE') {
      // DONE acknowledges creation. The result arrives later as a message from this conversation.
      const child = c.match(/(?:^|\n)Created the following subagent:\s*\{\s*"conversationId"\s*:\s*"([^"\s]+)"/);
      if (child) pendingTaskIds.add(child[1]);
    } else if (r.status === 'RUNNING') {
      const tm = c.match(/task id:\s*([^\s"'`.,;]+)/i);
      if (tm) pendingTaskIds.add(tm[1]);
      else hasAnonRunningAfterSys = true;
    }
  }
  const hasUnresolvedRunning = pendingTaskIds.size > 0 || hasAnonRunningAfterSys;
  let finished = false;
  if (!hasUnresolvedRunning) {
    for (let i = rows.length - 1; i >= fromIdx; i--) {
      const d = rows[i];
      if (d.type === 'PLANNER_RESPONSE' && !String(d.content || '').trim() && !(Array.isArray(d.tool_calls) && d.tool_calls.length > 0)) {
        continue;
      }
      finished = Boolean(
        d.type === 'PLANNER_RESPONSE' &&
        String(d.content || '').trim() &&
        !(Array.isArray(d.tool_calls) && d.tool_calls.length > 0)
      );
      break;
    }
  }
  let truth = null;
  for (let i = rows.length - 1; i >= fromIdx; i--) {
    const d = rows[i];
    if (d.type === 'CHECKPOINT') {
      truth = { kind: 'checkpoint', isOptimizerPrompt: false };
      break;
    }
    if (d.type === 'PLANNER_RESPONSE') {
      const content = String(d.content || '').trim();
      if (!content) continue;
      truth = { kind: 'reply', isOptimizerPrompt: looksLikeOptimizedPrompt(content) };
      break;
    }
  }
  return { finished, truth };
}

function isSettledPlannerReply(row) {
  return Boolean(
    row &&
    row.type === 'PLANNER_RESPONSE' &&
    !(Array.isArray(row.tool_calls) && row.tool_calls.length > 0) &&
    (!row.status || row.status === 'DONE')
  );
}

function readTranscriptTailRows(file, maxBytes = 1024 * 1024) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    return readTranscriptSliceRows(fd, Math.max(0, size - maxBytes), size).rows;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      process.stderr.write(`prompt-optimizer: tail read failed (${(err && (err.code || err.name)) || 'Error'})\n`);
    }
    return [];
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        if (!closeErr || closeErr.code !== 'EBADF') {
          process.stderr.write(`prompt-optimizer: close failed (${(closeErr && (closeErr.code || closeErr.name)) || 'Error'})\n`);
        }
      }
    }
  }
}

function createFullRowResolver(transcriptPath, scanBytes = 16 * 1024 * 1024) {
  let fullMap = null;
  return (row) => {
    if (!row || !Array.isArray(row.truncated_fields) || !row.truncated_fields.includes('content')) {
      return row ? row.content : '';
    }
    if (!fullMap) {
      fullMap = new Map();
      const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
      if (fullPath !== transcriptPath) {
        const fullRows = readTranscriptTailRows(fullPath, scanBytes);
        for (const r of fullRows) {
          if (r && r.step_index != null) fullMap.set(Number(r.step_index), r);
        }
      }
    }
    const si = row.step_index != null ? Number(row.step_index) : null;
    const full = si != null ? fullMap.get(si) : null;
    if (
      full &&
      full.type === row.type &&
      full.created_at === row.created_at &&
      (!Array.isArray(full.truncated_fields) || !full.truncated_fields.includes('content'))
    ) {
      return full.content;
    }
    return row.content || '';
  };
}

function findSuggestionStepInRows(rows, startIdx, minStep, resolveContent) {
  let latest = null;
  for (let i = Math.max(0, startIdx); i < rows.length; i++) {
    const d = rows[i];
    if (!isSettledPlannerReply(d)) continue;
    const si = d.step_index != null ? Number(d.step_index) : null;
    if (minStep != null) {
      if (si == null && startIdx <= 0) continue;
      if (si != null && si < minStep) continue;
    }
    const content = resolveContent ? resolveContent(d) : d.content;
    if (hasValidSuggestion(content)) {
      const step = si != null ? si : 0;
      if (latest == null || step > latest) latest = step;
    }
  }
  return latest;
}

function turnStartStepOf(state) {
  if (state.stepNum != null) return state.stepNum + 1;
  if (state.initialNumSteps != null) return state.initialNumSteps;
  return null;
}

function inspectTranscript(payload, curBlocks, digest) {
  const result = {
    stepKey: null,
    stepNum: null,
    hasTranscriptTruth: false,
    lastReplyWasOptimizerPrompt: false,
    sawPriorTurn: false,
    latestCheckpointStep: null,
    latestNextStepInjectStep: null,
    latestTailStep: null,
    latestSuggestionStep: null,
    currentTurnHasSuggestion: false,
  };
  const tpath = String(payload.transcriptPath || '');
  if (!tpath) return result;
  const blocks = curBlocks || parseTopLevelBlocks(payload.lastUserInput);
  const curText = blocks.text;
  const curOuterMeta = blocks.outerMeta;
  const curDigest = digest != null ? digest : digestText(curText);
  let fd = null;
  try {
    // Long or repeatedly compacted turns can exceed any fixed tail window, so widen
    // and then step backwards in bounded chunks until the latest user input and prior reply are visible.
    const size = fs.statSync(tpath).size;
    fd = fs.openSync(tpath, 'r');
    const resolveContent = createFullRowResolver(tpath);
    let tailFirstComplete = size;
    let lastTailRows = [];
    let lastTailUserIdx = -1;
    let lastTailCurrentFlushed = false;
    for (const maxBytes of [256 * 1024, 1024 * 1024, 4 * 1024 * 1024, 16 * 1024 * 1024]) {
      const start = Math.max(0, size - maxBytes);
      const slice = readTranscriptSliceRows(fd, start, size);
      const rows = slice.rows;
      tailFirstComplete = slice.firstCompleteOffset;
      lastTailRows = rows;

      let latestUserIdx = -1;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (isExplicitUserInput(rows[i])) {
          latestUserIdx = i;
          break;
        }
      }
      lastTailUserIdx = latestUserIdx;

      const turnMinStep = latestUserIdx >= 0 && rows[latestUserIdx].step_index != null
        ? Number(rows[latestUserIdx].step_index)
        : null;
      updateTranscriptSignals(rows, result, turnMinStep);

      const latestTurnFinished = latestUserIdx >= 0 ? inspectTailFinishAndTruth(rows, latestUserIdx + 1).finished : false;

      const rowOuterMeta = latestUserIdx >= 0 ? parseTopLevelBlocks(rows[latestUserIdx].content).outerMeta : '';
      const sameOuterMeta = Boolean(curOuterMeta && rowOuterMeta && curOuterMeta === rowOuterMeta);
      // If the transcript has not yet flushed the current queued/new USER_INPUT,
      // latestUserIdx still points to the previous turn; scan from the tail for its reply.
      // shortcut: a cancelled turn with no text PLANNER_RESPONSE is indistinguishable from an active tool loop before the next USER_INPUT flushes; requires host turnId to disambiguate
      const currentFlushed = latestUserIdx >= 0 && (!latestTurnFinished || sameOuterMeta) && (!curText || sameUserMessage(rows[latestUserIdx], curText));
      lastTailCurrentFlushed = currentFlushed;
      const scanFrom = currentFlushed ? latestUserIdx - 1 : rows.length - 1;

      let decided = false;
      let replyIsPrompt = false;
      if (latestUserIdx >= 0 || start === 0) {
        for (let i = scanFrom; i >= 0; i--) {
          const d = rows[i];
          if (d.type === 'CHECKPOINT' || isExplicitUserInput(d)) {
            result.sawPriorTurn = true;
            decided = true;
            break;
          }
          if (d.type === 'PLANNER_RESPONSE') {
            const content = String(d.content || '').trim();
            if (!content) continue;
            result.sawPriorTurn = true;
            decided = true;
            replyIsPrompt = looksLikeOptimizedPrompt(content);
            break;
          }
        }
        if (start === 0) decided = true;
      }

      if ((latestUserIdx >= 0 || start === 0) && decided) {
        if (currentFlushed && rows[latestUserIdx].step_index != null) {
          result.stepNum = Number(rows[latestUserIdx].step_index);
          result.stepKey = 'step:' + result.stepNum + ':' + curDigest;
        }
        result.hasTranscriptTruth = true;
        result.lastReplyWasOptimizerPrompt = replyIsPrompt;
        break;
      }
      if (start === 0) break;
    }

    if (lastTailUserIdx >= 0 && lastTailCurrentFlushed) {
      const suggStep = findSuggestionStepInRows(lastTailRows, lastTailUserIdx + 1, null, resolveContent);
      if (suggStep != null) {
        result.latestSuggestionStep = suggStep;
        result.currentTurnHasSuggestion = true;
      }
    } else if (lastTailUserIdx === -1) {
      const suggStep = findSuggestionStepInRows(lastTailRows, 0, null, resolveContent);
      if (suggStep != null) {
        result.latestSuggestionStep = suggStep;
      }
    }

    // For >16MB multi-compaction transcripts where the tail window had only tool/checkpoint rows,
    // preserve tail user/reply signals and step backwards in bounded 4MB chunks up to 64MB,
    // overlapping the single line straddling each boundary.
    if (!result.hasTranscriptTruth && size > 16 * 1024 * 1024) {
      if (lastTailUserIdx >= 0 && lastTailCurrentFlushed && lastTailRows[lastTailUserIdx].step_index != null) {
        result.stepNum = Number(lastTailRows[lastTailUserIdx].step_index);
        result.stepKey = 'step:' + result.stepNum + ':' + curDigest;
      }
      const tailSummary = lastTailUserIdx === -1 ? inspectTailFinishAndTruth(lastTailRows, 0) : { finished: false, truth: null };
      if (tailSummary.truth && tailSummary.truth.kind === 'checkpoint') {
        result.sawPriorTurn = true;
        result.hasTranscriptTruth = true;
        result.lastReplyWasOptimizerPrompt = false;
      }

      const floor = Math.max(0, size - MAX_TRANSCRIPT_SCAN_BYTES);
      let cursor = size - 16 * 1024 * 1024;
      let chunkEnd = tailFirstComplete;
      let sawLatestUser = lastTailUserIdx >= 0;
      while (cursor > floor) {
        const nextStart = Math.max(floor, cursor - TRANSCRIPT_CHUNK_BYTES);
        const slice = readTranscriptSliceRows(fd, nextStart, chunkEnd);
        const rows = slice.rows;
        updateTranscriptSignals(rows, result, null);
        for (let i = rows.length - 1; i >= 0; i--) {
          const d = rows[i];
          if (d.type === 'CHECKPOINT') {
            if (!result.hasTranscriptTruth && (sawLatestUser || !tailSummary.truth)) {
              result.sawPriorTurn = true;
              result.hasTranscriptTruth = true;
              result.lastReplyWasOptimizerPrompt = false;
            }
            if (result.hasTranscriptTruth && (result.stepKey || sawLatestUser)) return result;
            continue;
          }
          if (isExplicitUserInput(d)) {
            if (!sawLatestUser) {
              sawLatestUser = true;
              const rowMeta = parseTopLevelBlocks(d.content).outerMeta;
              const sameMeta = Boolean(curOuterMeta && rowMeta && curOuterMeta === rowMeta);
              const isCur = (!tailSummary.finished || sameMeta) && (!curText || sameUserMessage(d, curText));
              if (isCur) {
                if (d.step_index != null) {
                  result.stepNum = Number(d.step_index);
                  result.stepKey = 'step:' + result.stepNum + ':' + curDigest;
                }
                if (result.hasTranscriptTruth) return result;
                continue;
              }
              result.sawPriorTurn = true;
              if (tailSummary.truth) {
                result.hasTranscriptTruth = true;
                result.lastReplyWasOptimizerPrompt = tailSummary.truth.isOptimizerPrompt;
                return result;
              }
              if (!result.hasTranscriptTruth) {
                result.hasTranscriptTruth = true;
                result.lastReplyWasOptimizerPrompt = false;
              }
              return result;
            }
            // Already passed the current turn's USER_INPUT; any earlier USER_INPUT ends the search cleanly.
            result.sawPriorTurn = true;
            if (!result.hasTranscriptTruth) {
              result.hasTranscriptTruth = true;
              result.lastReplyWasOptimizerPrompt = false;
            }
            return result;
          }
          if (d.type === 'PLANNER_RESPONSE') {
            if (!sawLatestUser && result.latestSuggestionStep == null && isSettledPlannerReply(d)) {
              const suggContent = resolveContent(d);
              if (hasValidSuggestion(suggContent)) {
                result.latestSuggestionStep = d.step_index != null ? Number(d.step_index) : 0;
              }
            }
            const content = String(d.content || '').trim();
            if (!content) continue;
            if (!sawLatestUser && tailSummary.truth) continue;
            result.sawPriorTurn = true;
            if (!result.hasTranscriptTruth) {
              result.hasTranscriptTruth = true;
              result.lastReplyWasOptimizerPrompt = looksLikeOptimizedPrompt(content);
            }
            if (sawLatestUser) return result;
          }
        }
        chunkEnd = slice.firstCompleteOffset;
        cursor = nextStart;
      }
      if (!result.hasTranscriptTruth) {
        if (!sawLatestUser && tailSummary.truth) {
          result.sawPriorTurn = true;
          result.hasTranscriptTruth = true;
          result.lastReplyWasOptimizerPrompt = tailSummary.truth.isOptimizerPrompt;
        } else if (floor === 0) {
          result.hasTranscriptTruth = true;
          result.lastReplyWasOptimizerPrompt = false;
        }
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

function turnKeys(payload, tx, precomputedDigest, outerMeta) {
  const digest = precomputedDigest != null ? precomputedDigest : digestText(extractUserText(payload.lastUserInput));
  const outerMetaDigest = outerMeta ? digestText(outerMeta) : null;
  const initialNumSteps = payload.initialNumSteps != null ? Number(payload.initialNumSteps) : null;
  const initKey = initialNumSteps != null ? 'init:' + String(initialNumSteps) + ':' + digest : null;
  const stepKey = tx && tx.stepKey ? tx.stepKey : null;
  const stepNum = tx && tx.stepNum != null ? tx.stepNum : null;
  const fallbackKey = stepKey || initKey || 'raw:' + digest;
  return { stepKey, stepNum, initKey, digest, outerMetaDigest, initialNumSteps, fallbackKey };
}

const LOCK_WAIT_MS = 1000;
const LOCK_STALE_MS = 5000;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function withTurnLock(convId, fn, onTimeout) {
  const lockFile = path.join(STATE_DIR, 'turn-' + hashId(convId) + '.lock');
  let acquired = false;
  let acquiredIno = null;
  let timedOut = false;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const deadline = performance.now() + LOCK_WAIT_MS;
    while (true) {
      try {
        const fd = fs.openSync(lockFile, 'wx');
        acquired = true;
        try {
          fs.writeSync(fd, String(process.pid));
          acquiredIno = fs.fstatSync(fd).ino;
        } finally {
          fs.closeSync(fd);
        }
        break;
      } catch (err) {
        if (!err || err.code !== 'EEXIST') break;
        if (performance.now() >= deadline) {
          timedOut = true;
          break;
        }
        let retryNow = false;
        try {
          const st = fs.statSync(lockFile);
          if (performance.now() >= deadline) {
            timedOut = true;
            break;
          }
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            // shortcut: path-based stale unlink has a microsecond TOCTOU under simultaneous crash recovery; switch to flock if crash contention occurs
            fs.unlinkSync(lockFile);
            retryNow = true;
          }
        } catch (e) {
          if (e && e.code === 'ENOENT') retryNow = true;
          else break;
        }
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          timedOut = true;
          break;
        }
        if (!retryNow) {
          Atomics.wait(SLEEP_BUF, 0, 0, Math.min(10, Math.ceil(remaining)));
          if (performance.now() >= deadline) {
            timedOut = true;
            break;
          }
        }
      }
    }
  } catch (_) {}

  if (!acquired && timedOut) return onTimeout;

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        const st = fs.statSync(lockFile);
        if (acquiredIno == null || st.ino === acquiredIno) {
          fs.unlinkSync(lockFile);
        }
      } catch (_) {}
    }
  }
}

function currentStepOf(cur, tx) {
  if (cur.initialNumSteps != null) return cur.initialNumSteps;
  if (tx && tx.latestTailStep != null) return tx.latestTailStep;
  return null;
}

function claimTurnOrRefresh(convId, payload, tx, digest, outerMeta, nextEnabled, nextEligible) {
  const cur = turnKeys(payload, tx, digest, outerMeta);
  const curStep = currentStepOf(cur, tx);
  const curCkpt = tx && tx.latestCheckpointStep != null ? tx.latestCheckpointStep : -1;
  return withTurnLock(convId, () => {
    const file = path.join(STATE_DIR, 'turn-' + hashId(convId) + '.json');
    let prev = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') prev = parsed;
    } catch (_) {}

    let isSameTurn = false;
    let upgradedState = prev;
    if (prev) {
      const sameOuterMeta = Boolean(
        cur.outerMetaDigest &&
        prev.outerMetaDigest === cur.outerMetaDigest &&
        prev.digest === cur.digest &&
        (!cur.stepKey || !prev.stepKey || cur.stepKey === prev.stepKey)
      );
      if ((cur.initKey && prev.initKey === cur.initKey) ||
          (cur.stepKey && prev.stepKey === cur.stepKey) ||
          sameOuterMeta ||
          prev.fallbackKey === cur.fallbackKey) {
        isSameTurn = true;
      } else if (!prev.stepKey && cur.stepKey && prev.digest === cur.digest &&
          cur.stepNum != null && prev.initialNumSteps != null && cur.stepNum <= prev.initialNumSteps) {
        isSameTurn = true;
        upgradedState = { ...prev, ...cur };
      } else if (prev.stepKey && !cur.stepKey && prev.digest === cur.digest &&
          cur.initialNumSteps != null && prev.initialNumSteps != null && cur.initialNumSteps <= prev.initialNumSteps) {
        isSameTurn = true;
      }
    }

    if (isSameTurn) {
      const baseState = upgradedState !== prev ? upgradedState : prev;
      const turnStartStep = turnStartStepOf(baseState);
      const txSuggestionStep = (
        tx &&
        tx.latestSuggestionStep != null &&
        (tx.currentTurnHasSuggestion || (turnStartStep != null && tx.latestSuggestionStep >= turnStartStep))
      ) ? tx.latestSuggestionStep : null;
      const suggestionGivenAt = baseState.suggestionGivenAt != null ? baseState.suggestionGivenAt : txSuggestionStep;
      let stateToWrite = upgradedState !== prev ? upgradedState : null;
      if (suggestionGivenAt != null && baseState.suggestionGivenAt == null) {
        stateToWrite = { ...baseState, suggestionGivenAt };
      }
      if (nextEnabled && prev && prev.nextEligible && prev.requestedAt == null && suggestionGivenAt == null) {
        const lastNext = Math.max(
          prev.lastNextStepAt != null ? Number(prev.lastNextStepAt) : -1,
          tx && tx.latestNextStepInjectStep != null ? Number(tx.latestNextStepInjectStep) : -1
        );
        const lastCkpt = prev.lastRefreshedCheckpoint != null ? Number(prev.lastRefreshedCheckpoint) : -1;
        const hasNewCompaction = curCkpt >= 0 && curCkpt > lastNext && curCkpt > lastCkpt;
        const longTurnDue = curStep != null && lastNext >= 0 && (curStep - lastNext) >= NEXT_STEP_REFRESH_STEPS;
        if (hasNewCompaction || longTurnDue) {
          const nextState = {
            ...(stateToWrite || prev),
            lastNextStepAt: curStep != null ? curStep : (hasNewCompaction ? curCkpt : lastNext + NEXT_STEP_REFRESH_STEPS),
            lastRefreshedCheckpoint: Math.max(lastCkpt, curCkpt),
          };
          try { atomicWrite(file, JSON.stringify(nextState)); } catch (_) {}
          return { action: 'refresh-next', afterCompaction: hasNewCompaction };
        }
      }
      if (stateToWrite) {
        try { atomicWrite(file, JSON.stringify(stateToWrite)); } catch (_) {}
      }
      return { action: 'skip' };
    }

    const fresh = {
      ...cur,
      nextEligible: Boolean(nextEligible),
      lastNextStepAt: nextEligible && nextEnabled ? (curStep != null ? curStep : 0) : -1,
      lastRefreshedCheckpoint: curCkpt,
    };
    try {
      atomicWrite(file, JSON.stringify(fresh));
      maybePruneStateDir(STATE_DIR, STATE_TTL_MS, PRUNE_INTERVAL_MS);
    } catch (_) {}
    return { action: 'new', hadPriorTurn: Boolean(prev) };
  }, { action: 'skip' });
}

function defaultModeFile() {
  return path.join(STATE_DIR, 'default-mode.txt');
}

function readDefaultMode() {
  return readModeFile(defaultModeFile());
}

function nextDefaultModeFile() {
  return path.join(STATE_DIR, 'next-default-mode.txt');
}

function readNextDefaultMode() {
  return readModeFile(nextDefaultModeFile());
}

function sessionFile(convId) {
  return path.join(STATE_DIR, 'session-' + hashId(convId) + '.json');
}

function readSession(convId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionFile(convId), 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const mode = parsed.mode === 'on' || parsed.mode === 'off' ? parsed.mode : null;
      const nextMode = parsed.nextMode === 'on' || parsed.nextMode === 'off' ? parsed.nextMode : null;
      return { mode, nextMode, explicitRewrite: parsed.explicitRewrite === true };
    }
  } catch (_) {}
  return { mode: null, nextMode: null, explicitRewrite: false };
}

function writeSession(convId, state) {
  const clean = {
    mode: state.mode === 'on' || state.mode === 'off' ? state.mode : null,
    nextMode: state.nextMode === 'on' || state.nextMode === 'off' ? state.nextMode : null,
    explicitRewrite: state.explicitRewrite === true,
  };
  const saved = writeConfig(sessionFile(convId), JSON.stringify(clean));
  if (saved) maybePruneStateDir(STATE_DIR, STATE_TTL_MS, PRUNE_INTERVAL_MS);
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

function injectOutput(text) {
  return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
}

function nextStepRefreshInstruction(afterCompaction) {
  const lead = afterCompaction
    ? 'Context was compacted (this turn only; resume prompt routing on the next user message):'
    : 'Long-turn reminder (this turn only; resume prompt routing on the next user message):';
  return `${lead}\n${nextStepInstruction(SKILL_PATH)}`;
}

function saveFailed() {
  return out(injectOutput('[PROMPT-OPTIMIZER CONFIG] Could not save settings. Report the failure and do nothing else.'));
}

function handleCommand(convId, session, argText, optimizeOnly, isReframe = false) {
  const trimmed = argText.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    const preservedNextMode = session.nextMode === 'off' ? 'off' : null;
    if (!writeSession(convId, { mode: 'off', nextMode: preservedNextMode, explicitRewrite: false })) return saveFailed();
    return out(injectOutput('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.'));
  }
  if (lower === 'on') {
    if (!writeSession(convId, { ...session, mode: 'on', explicitRewrite: false })) return saveFailed();
    return out(injectOutput('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.'));
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (!writeConfig(defaultModeFile(), nextDefault)) return saveFailed();
    return out(injectOutput(`[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    if (!writeSession(convId, { ...session, nextMode, explicitRewrite: false })) return saveFailed();
    return out(injectOutput(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (!writeConfig(nextDefaultModeFile(), nextDefault)) return saveFailed();
    return out(injectOutput(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions for new sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'status' || trimmed === '') {
    const defMode = readDefaultMode();
    const defNext = readNextDefaultMode();
    const curMode = session.mode || `${defMode} (inherited default)`;
    const effective = resolveModes(session);
    const curNext = session.nextMode
      ? session.nextMode
      : (!effective.rewriteEnabled ? 'off (follows rewrite off)' : `${defNext} (inherited default)`);
    return out(injectOutput(
      `[PROMPT-OPTIMIZER CONFIG] Rewrite: ${curMode} (default: ${defMode}); Next-step suggestions: ${curNext} (default: ${defNext}). ` +
      'Commands: `/prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off`, or `/prompt-optimizer <prompt to optimize>`; prefix a message with `raw:` to bypass once. Reply to the user with a brief summary.'
    ));
  }

  // Explicit invocation with a payload works even when auto mode is off.
  writeSession(convId, { ...session, explicitRewrite: !optimizeOnly });
  return out(injectOutput(gateInstruction(true, SKILL_PATH, optimizeOnly, false, isReframe)));
}

function cmdPrompt(payload) {
  const raw = String(payload.lastUserInput || '');
  if (isMachinePrompt(raw)) return out({});

  const convId = String(payload.conversationId || '');
  const curBlocks = parseTopLevelBlocks(raw);
  const text = curBlocks.text.trim();
  if (!text) return out({});

  const session = readSession(convId);
  const cmdMatch = text.match(/^[/@$]prompt-optimizer(?:[:：]prompt-optimizer)?(?:\s+([\s\S]*))?$/i);
  const cmdArg = cmdMatch ? (cmdMatch[1] || '').trim() : '';
  const { rewriteEnabled, nextEnabled: nextMode } = resolveModes(session);
  const nextEnabled = nextMode && !shouldOmitNext(text);
  const isBypass = BYPASS_PREFIX_RE.test(text);
  const reframe = cmdMatch ? parseReframeArg(cmdArg) : { isReframe: false, body: cmdArg };
  const optimizeOnly = cmdMatch
    ? isOptimizeOnly(reframe.isReframe ? reframe.body : cmdArg, true)
    : (rewriteEnabled && !isBypass && isOptimizeOnly(text, false));
  const isMetaCmd = Boolean(cmdMatch && cmdArg && !reframe.isReframe && !optimizeOnly && !isConfigArg(cmdArg) && isSkillMetaRequest(cmdArg));

  if ((!cmdMatch || isMetaCmd) && !optimizeOnly && !rewriteEnabled && !nextEnabled && !session.explicitRewrite) {
    return out({});
  }

  const digest = digestText(curBlocks.text);
  const tx = inspectTranscript(payload, curBlocks, digest);
  const isAwaiting = (rewriteEnabled || session.explicitRewrite) && tx.hasTranscriptTruth && tx.lastReplyWasOptimizerPrompt;
  const isControl = isControlCommand(text);
  const isAnswer = /^A1:\s/.test(text);
  const willHandleCmd = Boolean(cmdMatch && !isMetaCmd);
  const nextEligible = nextEnabled && !optimizeOnly && !willHandleCmd && !isControl && !isAnswer && !isBypass;

  const claim = claimTurnOrRefresh(convId, payload, tx, digest, curBlocks.outerMeta, nextEnabled, nextEligible);
  if (claim.action === 'skip') return out({});
  if (claim.action === 'refresh-next') {
    return out(injectOutput(nextStepRefreshInstruction(claim.afterCompaction)));
  }

  if (willHandleCmd) {
    return handleCommand(convId, session, cmdArg, optimizeOnly, reframe.isReframe);
  }

  if (optimizeOnly) {
    if (session.explicitRewrite) writeSession(convId, { ...session, explicitRewrite: false });
    return out(injectOutput(gateInstruction(true, SKILL_PATH, true)));
  }

  if (isControl) {
    if (session.explicitRewrite) {
      writeSession(convId, { ...session, explicitRewrite: false });
    }
    return out({});
  }

  // ask_question structured answers (e.g., "A1: ...") start at line 1 and should never disrupt pending state.
  if (isAnswer) {
    return out({});
  }

  if (!isAwaiting && session.explicitRewrite) {
    writeSession(convId, { ...session, explicitRewrite: false });
  }

  if (isAwaiting) {
    if (isBypass) {
      writeSession(convId, { ...session, explicitRewrite: false });
      return out({});
    }
    if (rewriteEnabled && session.explicitRewrite) writeSession(convId, { ...session, explicitRewrite: false });
    return out(injectOutput(composeInstruction(pendingReplyInstruction(SKILL_PATH), nextEnabled, false, SKILL_PATH)));
  }

  if (!rewriteEnabled && !nextEnabled) return out({});

  if (isBypass) return out({});

  if (!rewriteEnabled) {
    if (!nextEnabled) return out({});
    return out(injectOutput(nextStepInstruction(SKILL_PATH)));
  }

  const isFollowUp = Boolean(tx.sawPriorTurn || claim.hadPriorTurn);
  return out(injectOutput(composeInstruction(gateInstruction(false, SKILL_PATH, false, isFollowUp), nextEnabled, true, SKILL_PATH)));
}

function stopTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    return readTranscriptSliceRows(fd, Math.max(0, size - 1024 * 1024), size).rows;
  } finally {
    fs.closeSync(fd);
  }
}

function stopRowsForTurn(transcriptPath, tailRows, turnStartStep) {
  if (
    tailRows.findLastIndex(isExplicitUserInput) !== -1 ||
    tailRows.length === 0 ||
    (turnStartStep != null && tailRows[0].step_index != null && Number(tailRows[0].step_index) <= turnStartStep)
  ) {
    return tailRows;
  }
  let fd = null;
  try {
    const size = fs.statSync(transcriptPath).size;
    fd = fs.openSync(transcriptPath, 'r');
    for (const maxBytes of [4 * 1024 * 1024, 16 * 1024 * 1024]) {
      const start = Math.max(0, size - maxBytes);
      const rows = readTranscriptSliceRows(fd, start, size).rows;
      if (
        start === 0 ||
        rows.findLastIndex(isExplicitUserInput) !== -1 ||
        (turnStartStep != null && rows.length > 0 && rows[0].step_index != null && Number(rows[0].step_index) <= turnStartStep)
      ) {
        return rows;
      }
    }
    return readTranscriptSliceRows(fd, Math.max(0, size - 16 * 1024 * 1024), size).rows;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      process.stderr.write(`prompt-optimizer: expand stop tail failed (${(err && (err.code || err.name)) || 'Error'})\n`);
    }
    return tailRows;
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        if (!closeErr || closeErr.code !== 'EBADF') {
          process.stderr.write(`prompt-optimizer: close failed (${(closeErr && (closeErr.code || closeErr.name)) || 'Error'})\n`);
        }
      }
    }
  }
}

function recordSuggestionGiven(conversationId, file, payload, rows, stepIndex) {
  const curText = extractUserText(payload.lastUserInput);
  const digest = digestText(curText);
  withTurnLock(conversationId, () => {
    try {
      const turn = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!turn.nextEligible || turn.digest !== digest || turn.lastNextStepAt < 0 ||
          !(stepIndex >= turn.lastNextStepAt)) return;
      const user = rows.findLast(isExplicitUserInput);
      if (user && (turn.stepNum != null ? turn.stepNum !== user.step_index : !sameUserMessage(user, curText))) return;
      if (turn.suggestionGivenAt != null) return;
      atomicWrite(file, JSON.stringify({ ...turn, suggestionGivenAt: stepIndex }));
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        process.stderr.write(`prompt-optimizer: record suggestion failed (${(err && (err.code || err.name)) || 'Error'})\n`);
      }
    }
  }, undefined);
}

function cmdStop(payload) {
  const { conversationId, transcriptPath, rootConversationId } = payload;
  if (!conversationId || !transcriptPath || payload.fullyIdle !== true ||
      payload.terminationReason !== 'NO_TOOL_CALL' || payload.error || ['aborted', 'error'].includes(payload.status) ||
      (rootConversationId && rootConversationId !== conversationId) ||
      !resolveModes(readSession(conversationId)).nextEnabled) return out({});

  const file = path.join(STATE_DIR, 'turn-' + hashId(conversationId) + '.json');
  const rows = stopTail(transcriptPath);
  let last = rows.at(-1);
  if (last?.truncated_fields?.includes('content')) {
    const full = stopTail(path.join(path.dirname(transcriptPath), 'transcript_full.jsonl')).at(-1);
    if (!full || full.step_index !== last.step_index || full.type !== last.type || full.created_at !== last.created_at) return out({});
    last = full;
  }
  if (last?.type !== 'PLANNER_RESPONSE' || last.tool_calls?.length || last.truncated_fields?.includes('content') ||
      (last.status && last.status !== 'DONE')) return out({});
  const reason = nextReason(last.content);
  if (!reason) {
    if (hasValidSuggestion(last.content)) {
      recordSuggestionGiven(conversationId, file, payload, rows, last.step_index);
    }
    return out({});
  }

  const curText = extractUserText(payload.lastUserInput);
  const digest = digestText(curText);
  return out(withTurnLock(conversationId, () => {
    const turn = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!turn.nextEligible || turn.digest !== digest || turn.lastNextStepAt < 0 ||
        !(last.step_index >= turn.lastNextStepAt)) return {};
    const user = rows.findLast(isExplicitUserInput);
    if (user && (turn.stepNum != null ? turn.stepNum !== user.step_index : !sameUserMessage(user, curText))) return {};
    if (turn.requestedAt != null || turn.suggestionGivenAt != null) return {};
    const turnStartStep = turnStartStepOf(turn);
    const scanRows = stopRowsForTurn(transcriptPath, rows, turnStartStep);
    const scanUserIdx = scanRows.findLastIndex(isExplicitUserInput);
    if (scanUserIdx >= 0 && !user) {
      const scanUser = scanRows[scanUserIdx];
      if (turn.stepNum != null ? turn.stepNum !== scanUser.step_index : !sameUserMessage(scanUser, curText)) return {};
    }
    const priorSuggestionStep = (scanUserIdx >= 0 || turnStartStep != null)
      ? findSuggestionStepInRows(
          scanRows.slice(0, -1),
          scanUserIdx >= 0 ? scanUserIdx + 1 : 0,
          scanUserIdx >= 0 ? null : turnStartStep,
          createFullRowResolver(transcriptPath)
        )
      : null;
    if (priorSuggestionStep != null) {
      atomicWrite(file, JSON.stringify({ ...turn, suggestionGivenAt: priorSuggestionStep }));
      return {};
    }
    atomicWrite(file, JSON.stringify({ ...turn, requestedAt: last.step_index }));
    return { decision: 'continue', reason };
  }, {}));
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (error) {
    return out({});
  }
  let payload = {};
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object') payload = parsed;
  } catch (_) {
    return out({});
  }

  try {
    const cmd = process.argv[2] || 'prompt';
    if (cmd === 'prompt') return cmdPrompt(payload);
    if (cmd === 'stop') return cmdStop(payload);
  } catch (error) {
    if (error.code !== 'ENOENT') process.stderr.write('prompt-optimizer: ' + (error.code || error.name) + '\n');
  }
  return out({});
}

main();
