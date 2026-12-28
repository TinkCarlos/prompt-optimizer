'use strict';
// Pi coding agent extension for prompt-optimizer.
// Works both as a standalone file in ~/.pi/agent/extensions/prompt-optimizer.js
// and as a Pi package entry via package.json (`"extensions": ["./hooks/prompt-optimizer-pi.js"]`).

const crypto = require('crypto');
const fs = require('fs');
const {
  shouldOmitNext, isSkillMetaRequest, isOptimizeOnly, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction,
  nextStepInstruction, composeInstruction, pendingReplyInstruction, nextReason,
} = require('./prompt-optimizer-policy.cjs');
const os = require('os');
const path = require('path');

const BYPASS_PREFIX_RE = /^(?:(?:raw|原文|直接)\s*[:：]|(?:不优化|跳过优化)(?:\s*[:：]|\s|$))/i;
// Skip bare single-token /skill, @mention, $skill calls and built-in host/Pi control commands,
// but let `/skill:name <task body>`, `/skill <task body>` or `@file <task body>` pass through.
const CONTROL_CMD_RE = /^\/(?:compact|clear|hooks?|help|status|model|models|config|permissions|mcp|memory|plugins?|login|logout|resume|rewind|rename|cost|doctor|init|exit|quit|ponytail(?:[:：][\w-]+)?(?=\s+(?:lite|full|ultra|off|status)\s*$)|reload|settings|tree|fork|clone|new|name|export|share|session|hotkeys|changelog|copy|thinking|theme|scoped-models|debug)(?:\s|$)/i;
const MACHINE_RE = /^\s*(?:<\\?~?(?:hook_prompt|system-reminder|task-notification|cross-session-message|side-sessions-event|ci-monitor-event|send_user_message_question_reply)\b|\[(?:KROUTER_PROACTIVE|LMEMORY_PROACTIVE|PROMPT-OPTIMIZER)\b)/i;
const BARE_SKILL_BLOCK_RE = /^<skill\b[^>]*>[\s\S]*?<\/skill>\s*$/i;
const RAW_INPUT_TTL_MS = 30000;
const MAX_PENDING_EXPLICIT = 20;
const SECTION_KEY = 'prompt_optimizer';
const ENTRY_TYPE = 'prompt-optimizer-mode';

function getStateRoot() {
  return process.env.PROMPT_OPTIMIZER_STATE_DIR || path.join(os.homedir(), '.agents', 'hooks-state', 'prompt-optimizer');
}

function defaultModeFile() {
  return path.join(getStateRoot(), 'default-mode.txt');
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch (cleanupErr) {
      if (cleanupErr && cleanupErr.code !== 'ENOENT') {
        process.stderr.write(`prompt-optimizer: could not clean temp file (${cleanupErr.code || cleanupErr.name})\n`);
      }
    }
    throw error;
  }
}

function readModeFile(file) {
  try {
    const mode = fs.readFileSync(file, 'utf8').trim().toLowerCase();
    if (mode === 'on' || mode === 'off') return mode;
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      process.stderr.write(`prompt-optimizer: could not read settings (${error.code || error.name})\n`);
    }
  }
  return 'on';
}

function readDefaultMode() {
  return readModeFile(defaultModeFile());
}

function writeDefaultMode(mode) {
  const normalized = mode === 'off' ? 'off' : 'on';
  atomicWrite(defaultModeFile(), normalized);
  return normalized;
}

function nextDefaultModeFile() {
  return path.join(getStateRoot(), 'pi-next-default-mode.txt');
}

function readNextDefaultMode() {
  return readModeFile(nextDefaultModeFile());
}

function writeNextDefaultMode(mode) {
  const normalized = mode === 'off' ? 'off' : 'on';
  atomicWrite(nextDefaultModeFile(), normalized);
  return normalized;
}

function isControlCommand(text) {
  return /^[/@$][^\s]+$/.test(text) || CONTROL_CMD_RE.test(text);
}

function classifyNonTask(text) {
  return BYPASS_PREFIX_RE.test(text) ? 'silent' : 'task';
}

function shouldSkipNonTask(text) {
  return classifyNonTask(text) !== 'task';
}

function resolveSkillPath(event) {
  const envPath = String(process.env.PROMPT_OPTIMIZER_SKILL_PATH || '').trim();
  if (envPath) return envPath;

  const skills = event && event.systemPromptOptions && Array.isArray(event.systemPromptOptions.skills)
    ? event.systemPromptOptions.skills
    : null;
  if (skills) {
    const found = skills.find((s) => s && s.name === 'prompt-optimizer' && typeof s.filePath === 'string' && s.filePath.trim());
    if (found) return found.filePath.trim();
  }

  const candidates = [
    path.join(os.homedir(), '.pi', 'agent', 'skills', 'prompt-optimizer', 'SKILL.md'),
    path.join(os.homedir(), '.agents', 'skills', 'prompt-optimizer', 'SKILL.md'),
    path.resolve(__dirname, '..', 'SKILL.md'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return path.join(os.homedir(), '.agents', 'skills', 'prompt-optimizer', 'SKILL.md');
}

function resolveSessionState(entries) {
  let mode = null;
  let nextMode = null;
  let hasModeOverride = false;
  let hasNextOverride = false;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || entry.type !== 'custom' || entry.customType !== ENTRY_TYPE || !entry.data || typeof entry.data !== 'object') continue;
      if (entry.data.mode === 'on' || entry.data.mode === 'off') {
        mode = entry.data.mode;
        hasModeOverride = true;
      }
      if ('nextMode' in entry.data) {
        if (entry.data.nextMode === 'on' || entry.data.nextMode === 'off') {
          nextMode = entry.data.nextMode;
          hasNextOverride = true;
        } else if (entry.data.nextMode === null) {
          nextMode = null;
          hasNextOverride = false;
        }
      }
    }
  }
  return { mode, nextMode, hasModeOverride, hasNextOverride };
}

function resolveSessionMode(entries, fallbackMode) {
  const fallback = fallbackMode === 'off' ? 'off' : 'on';
  const state = resolveSessionState(entries);
  return state.mode || fallback;
}

function hasExplicitSessionMode(entries) {
  return resolveSessionState(entries).hasModeOverride;
}

function resolveEffectiveModes(entries) {
  const state = resolveSessionState(entries);
  const defMode = readDefaultMode();
  const defNext = readNextDefaultMode();
  const rewriteMode = state.mode || defMode;
  const rewriteEnabled = rewriteMode === 'on';
  let nextEnabled;
  if (state.nextMode === 'on' || state.nextMode === 'off') {
    nextEnabled = state.nextMode === 'on';
  } else if (!rewriteEnabled) {
    nextEnabled = false;
  } else {
    nextEnabled = defNext === 'on';
  }
  return { state, defMode, defNext, rewriteMode, rewriteEnabled, nextEnabled };
}

function extractMessageText(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content.trim();
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((block) => (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractAssistantText(message) {
  if (!message || message.role !== 'assistant') return '';
  return extractMessageText(message);
}

function getLastAssistantText(entries, currentPrompt) {
  if (!Array.isArray(entries)) return '';
  const normalizedCur = unwrapHarnessPrompt(currentPrompt);
  let skippedCurrentUser = false;
  let sawPostUserActivity = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.type === 'compaction') return '';
    if (entry.type !== 'message' || !entry.message) continue;
    const role = entry.message.role;
    if (role === 'assistant') {
      const text = extractAssistantText(entry.message);
      if (text) return text;
      sawPostUserActivity = true;
      continue;
    }
    if (role === 'user') {
      const uText = unwrapHarnessPrompt(extractMessageText(entry.message));
      if (!uText) {
        sawPostUserActivity = true;
        continue;
      }
      if (!skippedCurrentUser && !sawPostUserActivity && normalizedCur && uText === normalizedCur) {
        skippedCurrentUser = true;
        continue;
      }
      // Hit an earlier user turn before finding any assistant text (e.g., tool-only or interrupted turn).
      return '';
    }
    if (role === 'toolResult') {
      sawPostUserActivity = true;
    }
  }
  return '';
}

function completePromptOptimizerArgs(prefix) {
  const typed = String(prefix || '').trimStart().toLowerCase();
  const values = ['on', 'off', 'status', 'default on', 'default off', 'next on', 'next off', 'next default on', 'next default off']
    .filter((v) => v.startsWith(typed));
  return values.length ? values.map((value) => ({ value, label: value })) : null;
}

function clearSection(event) {
  const sections = event && event.systemPromptOptions && event.systemPromptOptions.sections;
  if (sections && typeof sections === 'object') {
    delete sections[SECTION_KEY];
  }
}

function injectSection(event, text) {
  const sections = event && event.systemPromptOptions && event.systemPromptOptions.sections;
  if (sections && typeof sections === 'object') {
    sections[SECTION_KEY] = text;
    return undefined;
  }
  if (Array.isArray(event && event.systemPrompt)) {
    return { systemPrompt: [...event.systemPrompt, text] };
  }
  const base = event && event.systemPrompt ? `${event.systemPrompt}\n\n` : '';
  return { systemPrompt: `${base}${text}` };
}

function parsePromptOptimizerCmd(text) {
  return String(text || '').match(/^(?:\/skill:|[/@$])prompt-optimizer(?:[:：]prompt-optimizer)?(?:\s+([\s\S]*))?$/i);
}

function isConfigArg(argText) {
  const lower = String(argText || '').trim().toLowerCase();
  return !lower || lower === 'on' || lower === 'off' || lower === 'status' ||
    lower === 'default on' || lower === 'default off' ||
    lower === 'next on' || lower === 'next off' ||
    lower === 'next default on' || lower === 'next default off';
}

function formatConfigInstruction(argText, effective) {
  const trimmed = String(argText || '').trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    return '[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.';
  }
  if (lower === 'on') {
    return '[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.';
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    return `[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`;
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    return `[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`;
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    return `[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions for new sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`;
  }

  const curRewrite = effective.state.hasModeOverride ? effective.rewriteMode : `${effective.defMode} (inherited default)`;
  const curNext = effective.state.hasNextOverride
    ? effective.state.nextMode
    : (!effective.rewriteEnabled ? 'off (follows rewrite off)' : `${effective.defNext} (inherited default)`);
  return (
    `[PROMPT-OPTIMIZER CONFIG] Rewrite: ${curRewrite} (default: ${effective.defMode}); Next-step suggestions: ${curNext} (default: ${effective.defNext}). ` +
    'Commands: `/prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off`, or `/prompt-optimizer <prompt to optimize>`; prefix a message with `raw:` to bypass once. Reply to the user with a brief summary.'
  );
}

function promptOptimizerExtension(pi) {
  let pendingExplicitPrompts = [];
  let explicitConfirmChain = false;
  let pendingRawInput = null;
  let nextCheckSkillPath = null;
  let supplementingNextStep = false;
  const supplementType = 'prompt-optimizer-next-step';

  function injectTurnSection(event, text, skillPath) {
    if (text.includes('[PROMPT-OPTIMIZER NEXT-STEP]')) nextCheckSkillPath = skillPath;
    return injectSection(event, text);
  }

  function consumePendingExplicit(rawText, expanded) {
    const idx = pendingExplicitPrompts.findIndex((p) => p === rawText || p === expanded);
    if (idx === -1) return null;
    return pendingExplicitPrompts.splice(idx, 1)[0];
  }

  function getEntries(ctx) {
    return ctx && ctx.sessionManager
      ? (ctx.sessionManager.getBranch ? ctx.sessionManager.getBranch() : (ctx.sessionManager.getEntries ? ctx.sessionManager.getEntries() : []))
      : [];
  }

  function saveConfig(lower, ctx) {
    const mode = lower.endsWith('on') ? 'on' : 'off';
    try {
      if (lower.startsWith('next default ')) {
        writeNextDefaultMode(mode);
      } else if (lower.startsWith('default ')) {
        writeDefaultMode(mode);
      } else if (lower.startsWith('next ')) {
        pi.appendEntry(ENTRY_TYPE, { nextMode: mode });
      } else if (lower === 'off') {
        const state = resolveSessionState(getEntries(ctx));
        pi.appendEntry(ENTRY_TYPE, { mode, nextMode: state.nextMode === 'off' ? 'off' : null });
        pendingExplicitPrompts = [];
        explicitConfirmChain = false;
      } else if (lower === 'on') {
        pi.appendEntry(ENTRY_TYPE, { mode });
      }
    } catch (error) {
      return `Could not save settings (${(error && (error.code || error.name)) || 'Error'}).`;
    }
  }

  for (const eventName of ['session_start', 'session_tree', 'session_switch', 'session_compact']) {
    pi.on(eventName, () => {
      pendingExplicitPrompts = [];
      explicitConfirmChain = false;
      pendingRawInput = null;
    });
  }

  pi.registerCommand('prompt-optimizer', {
    description: 'Configure or invoke prompt-optimizer (on | off | status | default on | default off | next on | next off | next default on | next default off | <text>)',
    getArgumentCompletions: (prefix) => completePromptOptimizerArgs(prefix),
    handler: async (args, ctx) => {
      const trimmed = String(args || '').trim();
      const lower = trimmed.toLowerCase();

      if (isConfigArg(lower)) {
        const failure = saveConfig(lower, ctx);
        if (failure) return ctx?.ui?.notify?.('Prompt optimizer: ' + failure, 'error');
      }
      if (lower === 'off') {
        ctx?.ui?.notify?.('Prompt optimizer: OFF for this session (use /prompt-optimizer on, or /prompt-optimizer next on for suggestions only).', 'info');
        return;
      }
      if (lower === 'on') {
        ctx?.ui?.notify?.('Prompt optimizer: ON for this session.', 'info');
        return;
      }
      if (lower === 'default on' || lower === 'default off') {
        const nextDefault = lower.endsWith('on') ? 'on' : 'off';
        ctx?.ui?.notify?.(`Prompt optimizer: default for new sessions set to ${nextDefault}.`, 'info');
        return;
      }
      if (lower === 'next on' || lower === 'next off') {
        const nextMode = lower.endsWith('on') ? 'on' : 'off';
        ctx?.ui?.notify?.(`Prompt optimizer next-step suggestions: ${nextMode.toUpperCase()} for this session.`, 'info');
        return;
      }
      if (lower === 'next default on' || lower === 'next default off') {
        const nextDefault = lower.endsWith('on') ? 'on' : 'off';
        ctx?.ui?.notify?.(`Prompt optimizer next-step suggestions: default for new sessions set to ${nextDefault}.`, 'info');
        return;
      }
      if (lower === 'status' || !trimmed) {
        const effective = resolveEffectiveModes(getEntries(ctx));
        const curMode = effective.state.hasModeOverride ? effective.rewriteMode : `${effective.defMode} (inherited default)`;
        const curNext = effective.state.hasNextOverride
          ? effective.state.nextMode
          : (!effective.rewriteEnabled ? 'off (follows rewrite off)' : `${effective.defNext} (inherited default)`);
        ctx?.ui?.notify?.(
          `Prompt optimizer — rewrite: ${curMode} (default: ${effective.defMode}); next-step: ${curNext} (default: ${effective.defNext}). Commands: /prompt-optimizer on|off|status|default on|default off|next on|next off|next default on|next default off|<text>; prefix "raw:" to bypass once.`,
          'info'
        );
        return;
      }

      if (isOptimizeOnly(trimmed, true) || !isSkillMetaRequest(trimmed)) {
        pendingExplicitPrompts.push(trimmed);
        if (pendingExplicitPrompts.length > MAX_PENDING_EXPLICIT) {
          pendingExplicitPrompts.shift();
        }
      }
      const options = ctx?.isIdle?.() === false ? { deliverAs: 'followUp' } : undefined;
      pi.sendUserMessage(trimmed, options);
    },
  });

  pi.on('input', (event) => {
    if (event && event.source === 'extension') {
      return { action: 'continue' };
    }
    pendingRawInput = { text: String((event && event.text) || '').trim(), ts: Date.now() };
    return { action: 'continue' };
  });

  pi.on('agent_before_settle', (event, ctx) => {
    if (!nextCheckSkillPath || event.outcome !== 'completed' || event.continue || event.context.pendingMessages.length ||
        !resolveEffectiveModes(getEntries(ctx)).nextEnabled) return;
    const last = event.context.contextMessages.at(-1);
    const reply = extractAssistantText(last);
    if (last?.stopReason !== 'stop') return;
    const reason = nextReason(reply);
    if (!reason) return;

    supplementingNextStep = true;
    nextCheckSkillPath = null;
    return {
      entries: [...event.entries, {
        type: 'custom_message', customType: supplementType, display: false,
        content: reason,
      }],
      continue: true,
    };
  });

  pi.on('context', (event) => {
    const active = supplementingNextStep && event.messages.findLast(message => message.customType === supplementType);
    const messages = event.messages.filter(message => message.customType !== supplementType || message === active);
    if (messages.length !== event.messages.length) return { messages };
  });

  pi.on('tool_call', () => {
    if (supplementingNextStep) return { block: true, reason: 'Only write the next-step footer; do not run tools.' };
  });

  pi.on('message_start', (event) => {
    if (event.message.role === 'user') supplementingNextStep = false;
  });
  pi.on('agent_settled', () => {
    supplementingNextStep = false;
    nextCheckSkillPath = null;
  });

  pi.on('before_agent_start', (event, ctx) => {
    nextCheckSkillPath = null;
    supplementingNextStep = false;
    if (event && event.messageType && event.messageType !== 'user') {
      clearSection(event);
      return;
    }

    const expanded = unwrapHarnessPrompt(String((event && event.prompt) || '').trim());
    let rawText = expanded;
    const rawSnap = pendingRawInput;
    pendingRawInput = null;
    if (rawSnap && typeof rawSnap.text === 'string' && Date.now() - rawSnap.ts < RAW_INPUT_TTL_MS) {
      const unwrappedSnap = unwrapHarnessPrompt(rawSnap.text);
      if (unwrappedSnap === expanded || /^\/skill:/i.test(unwrappedSnap) || unwrappedSnap.startsWith('/')) {
        rawText = unwrappedSnap;
      }
    }

    const hasImages = Array.isArray(event && event.images) && event.images.length > 0;
    if ((!rawText && !hasImages) || (rawText && MACHINE_RE.test(rawText))) {
      clearSection(event);
      return;
    }

    const skillPath = resolveSkillPath(event);

    const matchedExplicit = consumePendingExplicit(rawText, expanded);
    if (matchedExplicit !== null) {
      const optimizeOnly = isOptimizeOnly(matchedExplicit, true);
      explicitConfirmChain = !optimizeOnly;
      return injectSection(event, gateInstruction(true, skillPath, optimizeOnly));
    }

    const cmdMatch = rawText ? parsePromptOptimizerCmd(rawText) : null;
    if (cmdMatch) {
      const argText = (cmdMatch[1] || '').trim();
      if (isConfigArg(argText)) {
        const failure = saveConfig(argText.toLowerCase(), ctx);
        if (failure) return injectSection(event, '[PROMPT-OPTIMIZER CONFIG] ' + failure + ' Report the failure and do nothing else.');
        return injectSection(event, formatConfigInstruction(argText, resolveEffectiveModes(getEntries(ctx))));
      }
      const optimizeOnly = isOptimizeOnly(argText, true);
      if (optimizeOnly || !isSkillMetaRequest(argText)) {
        explicitConfirmChain = !optimizeOnly;
        return injectSection(event, gateInstruction(true, skillPath, optimizeOnly));
      }
    }

    if (rawText && !hasImages && (isControlCommand(rawText) || BARE_SKILL_BLOCK_RE.test(rawText))) {
      explicitConfirmChain = false;
      clearSection(event);
      return;
    }

    const entries = getEntries(ctx);
    const { rewriteEnabled, nextEnabled: nextMode } = resolveEffectiveModes(entries);
    const nextEnabled = nextMode && !shouldOmitNext(rawText);

    if (rewriteEnabled && rawText && !BYPASS_PREFIX_RE.test(rawText) && isOptimizeOnly(rawText)) {
      explicitConfirmChain = false;
      return injectSection(event, gateInstruction(true, skillPath, true));
    }

    const lastAssistant = getLastAssistantText(entries, rawText);
    const isAwaiting = Boolean((rewriteEnabled || explicitConfirmChain) && lastAssistant && looksLikeOptimizedPrompt(lastAssistant));
    if (isAwaiting) {
      if (rawText && BYPASS_PREFIX_RE.test(rawText)) {
        explicitConfirmChain = false;
        clearSection(event);
        return;
      }
      explicitConfirmChain = explicitConfirmChain && !rewriteEnabled;
      return injectTurnSection(event, composeInstruction(pendingReplyInstruction(skillPath), nextEnabled, false, skillPath), skillPath);
    }

    explicitConfirmChain = false;
    if (!rewriteEnabled && !nextEnabled) {
      clearSection(event);
      return;
    }

    if (shouldSkipNonTask(rawText)) {
      clearSection(event);
      return;
    }

    if (!rewriteEnabled) {
      if (!nextEnabled) {
        clearSection(event);
        return;
      }
      return injectTurnSection(event, nextStepInstruction(skillPath), skillPath);
    }

    const isFollowUp = Boolean(lastAssistant);
    return injectTurnSection(event, composeInstruction(gateInstruction(false, skillPath, false, isFollowUp), nextEnabled, true, skillPath), skillPath);
  });
}

Object.assign(promptOptimizerExtension, {
  default: promptOptimizerExtension,
  SECTION_KEY,
  ENTRY_TYPE,
  readDefaultMode,
  writeDefaultMode,
  readNextDefaultMode,
  writeNextDefaultMode,
  resolveSkillPath,
  resolveSessionState,
  resolveSessionMode,
  getLastAssistantText,
  looksLikeOptimizedPrompt,
  classifyNonTask,
  shouldSkipNonTask,
  isControlCommand,
  gateInstruction: (explicit, skill = resolveSkillPath(), ...args) => gateInstruction(explicit, skill, ...args),
  nextStepInstruction: (skill = resolveSkillPath()) => nextStepInstruction(skill),
  pendingReplyInstruction: (skill = resolveSkillPath()) => pendingReplyInstruction(skill),
  completePromptOptimizerArgs,
});

module.exports = promptOptimizerExtension;
