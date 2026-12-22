'use strict';
// Pi coding agent extension for prompt-optimizer.
// Works both as a standalone file in ~/.pi/agent/extensions/prompt-optimizer.js
// and as a Pi package entry via package.json (`"extensions": ["./hooks/prompt-optimizer-pi.js"]`).

const fs = require('fs');
const {
  OMIT_NEXT_RE, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction,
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
const SKILL_META_RE = /(?:(?:这个|该|当前|本|此)\s*(?:skill|技能|hook|钩子|扩展|插件|脚本|提示词优化器)|SKILL\.md|\b(?:this|the)\s+(?:skill|hook|extension|plugin|script|repo|readme|prompt-optimizer)\b|^(?:(?:还有|有|存在|哪里有)(?:什么|啥)?问题|为什么(?:没触发|不触发|会触发|没生效|不生效|老是|总是)|(?:怎么|如何)(?:用|安装|配置|工作|触发|关闭|开启|修复|优化)|(?:审查|检查|修复|优化|改进|重构|调试)(?:一下)?(?:这个|该|当前|本)?\s*(?:skill|技能|hook|钩子|扩展|插件|脚本)|what(?:'s| is) wrong|any (?:issues?|bugs?|problems?)|how does (?:this|it) work|why (?:didn't|did|doesn't|isn't) (?:this|it)|(?:review|audit|inspect|debug|fix|edit|update|refactor|improve)\s+(?:this|the|your|its)?\s*(?:skill|hook|extension|plugin|script|prompt-optimizer)\b))/i;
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
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function readDefaultMode() {
  try {
    const mode = fs.readFileSync(defaultModeFile(), 'utf8').trim().toLowerCase();
    if (mode === 'on' || mode === 'off') return mode;
  } catch (_) {}
  return 'on';
}

function writeDefaultMode(mode) {
  const normalized = mode === 'off' ? 'off' : 'on';
  try {
    atomicWrite(defaultModeFile(), normalized);
  } catch (_) {}
  return normalized;
}

function nextDefaultModeFile() {
  return path.join(getStateRoot(), 'pi-next-default-mode.txt');
}

function readNextDefaultMode() {
  try {
    const mode = fs.readFileSync(nextDefaultModeFile(), 'utf8').trim().toLowerCase();
    if (mode === 'on' || mode === 'off') return mode;
  } catch (_) {}
  return 'on';
}

function writeNextDefaultMode(mode) {
  const normalized = mode === 'off' ? 'off' : 'on';
  try {
    atomicWrite(nextDefaultModeFile(), normalized);
  } catch (_) {}
  return normalized;
}

function isControlCommand(text) {
  return /^[/@$][^\s]+$/.test(text) || CONTROL_CMD_RE.test(text);
}

function isSkillMetaRequest(argText) {
  return SKILL_META_RE.test(String(argText || '').trim());
}

const PROMPT_ARTIFACT_TAIL_RE = /^(?:[-_./]|的?\s*(?:模块|模板|脚本|函数|组件|文件|路由|逻辑|代码|工程|系统|流程|管线|仓库|目录|技能|插件|扩展|钩子|工具|接口|配置|样式|页面|优化器|生成器|构建器|解析器|里|中)|\s+(?:optimizer|builder|template|router|hook|skill|file|function|module|logic|system|pipeline|component|script|code|workflow|handler|helper|parser|config|schema|engine|generator|extension|plugin|in\s+(?:[`'"./~]|[\w-]+\/|\S+\.\w{1,6}\b|the\s+(?:repo|codebase|file|module|hook|skill|script))|at\b|from\b|under\b|inside\b))/i;

function isOptimizeOnly(text, explicit = false) {
  const head = String(text || '').slice(0, 260);
  const sepMatch = /[:：\r\n]/.exec(head);
  const leadBeforePastedPrompt = (sepMatch ? head.slice(0, sepMatch.index) : head).trim();
  const hasBodyAfterSep = Boolean(sepMatch && String(text || '').slice(sepMatch.index + sepMatch[0].length).trim());
  if (!leadBeforePastedPrompt || leadBeforePastedPrompt.length > 240) return false;
  if (!explicit && !hasBodyAfterSep) return false;

  const rewrittenOutputOnly = /^(?:(?:但|并|且|然后|同时)?\s*)?(?:(?:请|麻烦)?\s*(?:只|仅)(?:需|需要)?(?:要|给(?:我|出)?|输出|返回|提供)\s*(?:优化|改写|重写|润色)后(?:的)?\s*(?:提示词|prompt)(?:\s*(?:纯正文|正文|文本|内容))?(?:即可|就行|就好)?|(?:please\s+)?(?:(?:but|and)\s+)?(?:(?:just|only)\s+(?:give(?:\s+me)?|return|output|provide)|(?:give(?:\s+me)?|return|output|provide)\s+only)\s+(?:the\s+)?(?:rewritten|optimized|revised|polished)\s+prompt(?:\s+(?:text|body))?(?:\s+only)?|(?:please\s+)?(?:(?:but|and)\s+)?(?:give(?:\s+me)?|return|output|provide)\s+(?:the\s+)?(?:rewritten|optimized|revised|polished)\s+prompt(?:\s+(?:text|body))?\s+only)$/i;
  const inContextOutputOnly = /^(?:(?:但|并|且|然后|同时)?\s*)?(?:(?:请|麻烦)?\s*(?:只|仅)(?:需|需要)?(?:要|给(?:我|出)?|输出|返回|提供)\s*(?:(?:优化|改写|重写|润色)后(?:的)?\s*)?(?:提示词|prompt|纯正文|正文|文本)(?:即可|就行|就好)?|(?:please\s+)?(?:(?:but|and)\s+)?(?:(?:just|only)\s+(?:give(?:\s+me)?|return|output|provide)|(?:give(?:\s+me)?|return|output|provide)\s+only)\s+(?:the\s+)?(?:(?:rewritten|optimized|revised|polished)\s+)?prompt(?:\s+(?:text|body))?(?:\s+only)?|(?:please\s+)?(?:(?:but|and)\s+)?(?:give(?:\s+me)?|return|output|provide)\s+(?:the\s+)?(?:(?:rewritten|optimized|revised|polished)\s+)?prompt(?:\s+(?:text|body))?\s+only)$/i;
  const standaloneOnly = /^(?:(?:请|麻烦)?(?:帮我)?\s*(?:只|仅)(?:优化|改写|重写|润色)(?:一下)?\s*(?:[，,、]\s*)?(?:但|并)?(?:不|别|不要|不用|无需)(?:去|实际)?执行|(?:please\s+)?(?:(?:optimi[sz]e|rewrite)-only|(?:just|only)\s+(?:optimi[sz]e|rewrite)\s*[，,]\s*(?:do not|don['’]t|without|no)\s+(?:actually\s+)?(?:execut(?:e|ing|ion)|run(?:ning)?)))$/i;
  const explicitClauseOnly = /^(?:(?:请|麻烦)?(?:帮我)?\s*(?:只|仅)(?:优化|改写|重写|润色)(?:一下)?|(?:optimi[sz]e|rewrite)(?:[ -]only)?)$/i;
  const noExecution = /^(?:(?:但|并|且|然后|同时)?\s*(?:(?:先)?(?:不要|不必|不用|无需|不|别)(?:去|实际)?执行)(?:\s*(?:它|这个任务|任何操作|任务))?|(?:(?:but|and)\s+)?(?:(?:do not|don['’]t|never|without|no)\s+(?:actually\s+)?(?:execut(?:e|ing|ion)|run(?:ning)?|carry(?:ing)?\s+(?:it\s+)?out|act(?:ing)?\s+on)|(?:for\s+me|(?:just\s+|only\s+)?(?:return|output|give(?:\s+me)?|provide|show)\s+(?:it|(?:the\s+)?(?:(?:optimized|rewritten|revised|polished)\s+)*prompt(?:\s+text)?))\s+without\s+(?:actually\s+)?(?:execut(?:e|ing)|run(?:ning)?))(?:\s+(?:it|this|that|anything|the\s+(?:task|prompt)))?)$/i;

  if (rewrittenOutputOnly.test(leadBeforePastedPrompt)) return true;
  if (explicit && hasBodyAfterSep && inContextOutputOnly.test(leadBeforePastedPrompt)) return true;
  if (standaloneOnly.test(leadBeforePastedPrompt)) return true;
  const splitClauses = (s) => s.trim().split(/[，,。.!！;；()（）]/).map((part) => part.trim()).filter(Boolean);
  const leadClauses = splitClauses(leadBeforePastedPrompt);
  const leadOutputOnly = explicit ? inContextOutputOnly : rewrittenOutputOnly;
  if (leadClauses.length >= 2 && noExecution.test(leadClauses[0]) && leadOutputOnly.test(leadClauses[1]) && leadClauses.slice(2).every((part) => noExecution.test(part) || leadOutputOnly.test(part) || explicitClauseOnly.test(part))) return true;
  if (explicit && (
    leadClauses.some((part) => /^(?:optimi[sz]e|rewrite)[ -]only$/i.test(part) || standaloneOnly.test(part)) ||
    (leadClauses.some((part) => explicitClauseOnly.test(part)) && leadClauses.some((part) => noExecution.test(part)))
  )) return true;

  const zhRewrite = /^(?:(?:请|麻烦|能否|能不能)\s*)?(?:帮我\s*)?(?:只|仅)?(?:需|需要)?\s*(?:(?:优化|改写|重写|润色)(?:一下|一遍)?\s*(?:我(?:们)?[的这]|下面(?:的)?|以下(?:的)?|这[段条个份句则]?|原)?\s*(?:提示词|prompt)|[把将]\s*(?:我(?:们)?[的这]|下面(?:的)?|以下(?:的)?|这[段条个份句则]?|原)?\s*(?:提示词|prompt)\s*(?:优化|改写|重写|润色)(?:一下|一遍)?)(?=$|[，,。.!！;；()（）\s])/i;
  const enRewrite = /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:help me\s+)?(?:just|only)?\s*(?:(?:optimi[sz]e|rewrite|rephrase|polish|refine|improve|edit)\s+(?:(?:this|that|the|my|our|following|given)\s+)*prompt)(?=$|[，,。.!！;；()（）\s])/i;

  let rewrite = zhRewrite.exec(leadBeforePastedPrompt) || enRewrite.exec(leadBeforePastedPrompt);
  if (rewrite) {
    const tail = leadBeforePastedPrompt.slice(rewrite[0].length);
    if (PROMPT_ARTIFACT_TAIL_RE.test(tail) || /^\s+(?:for|to|so|that|which|when|where|while|if)\b/i.test(tail)) {
      rewrite = null;
    }
  }
  if (!rewrite) return false;

  const rem = leadBeforePastedPrompt.slice(rewrite[0].length).replace(/^\s*(?:(?:一下|一遍|的内容|的文字)\s*)+/, '').trim();
  const remClauses = splitClauses(rem);
  return remClauses.length > 0 && remClauses.every((part) => noExecution.test(part) || inContextOutputOnly.test(part) || explicitClauseOnly.test(part));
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

function formatConfigInstruction(argText, effective, applyChange) {
  const trimmed = String(argText || '').trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    if (applyChange) applyChange('session', 'off');
    return '[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.';
  }
  if (lower === 'on') {
    if (applyChange) applyChange('session', 'on');
    return '[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.';
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (applyChange) applyChange('default', nextDefault);
    return `[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`;
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    if (applyChange) applyChange('nextSession', nextMode);
    return `[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`;
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    if (applyChange) applyChange('nextDefault', nextDefault);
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
  let currentMode = readDefaultMode();
  let currentNextMode = null;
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

  function restoreSessionMode(ctx) {
    const entries = getEntries(ctx);
    const state = resolveSessionState(entries);
    currentMode = state.mode || readDefaultMode();
    currentNextMode = state.nextMode;
  }

  function setSessionMode(mode) {
    const normalized = mode === 'off' ? 'off' : 'on';
    currentMode = normalized;
    const preservedNextMode = currentNextMode === 'off' ? 'off' : null;
    const data = normalized === 'off' ? { mode: normalized, nextMode: preservedNextMode } : { mode: normalized };
    if (normalized === 'off') currentNextMode = preservedNextMode;
    if (typeof pi.appendEntry === 'function') {
      pi.appendEntry(ENTRY_TYPE, data);
    }
  }

  function setSessionNextMode(mode) {
    const normalized = mode === 'off' ? 'off' : 'on';
    currentNextMode = normalized;
    if (typeof pi.appendEntry === 'function') {
      pi.appendEntry(ENTRY_TYPE, { nextMode: normalized });
    }
  }

  pi.on('session_start', (_event, ctx) => {
    pendingExplicitPrompts = [];
    explicitConfirmChain = false;
    pendingRawInput = null;
    restoreSessionMode(ctx);
  });

  for (const eventName of ['session_tree', 'session_switch', 'session_branch', 'session_compact']) {
    pi.on(eventName, (_event, ctx) => {
      if (eventName !== 'session_branch') {
        pendingExplicitPrompts = [];
        explicitConfirmChain = false;
        pendingRawInput = null;
      }
      restoreSessionMode(ctx);
    });
  }

  pi.registerCommand('prompt-optimizer', {
    description: 'Configure or invoke prompt-optimizer (on | off | status | default on | default off | next on | next off | next default on | next default off | <text>)',
    getArgumentCompletions: (prefix) => completePromptOptimizerArgs(prefix),
    handler: async (args, ctx) => {
      const trimmed = String(args || '').trim();
      const lower = trimmed.toLowerCase();

      if (lower === 'off') {
        setSessionMode('off');
        pendingExplicitPrompts = [];
        explicitConfirmChain = false;
        ctx?.ui?.notify?.('Prompt optimizer: OFF for this session (use /prompt-optimizer on, or /prompt-optimizer next on for suggestions only).', 'info');
        return;
      }
      if (lower === 'on') {
        setSessionMode('on');
        ctx?.ui?.notify?.('Prompt optimizer: ON for this session.', 'info');
        return;
      }
      if (lower === 'default on' || lower === 'default off') {
        const nextDefault = lower.endsWith('on') ? 'on' : 'off';
        const written = writeDefaultMode(nextDefault);
        restoreSessionMode(ctx);
        ctx?.ui?.notify?.(`Prompt optimizer: default for new sessions set to ${written}.`, 'info');
        return;
      }
      if (lower === 'next on' || lower === 'next off') {
        const nextMode = lower.endsWith('on') ? 'on' : 'off';
        setSessionNextMode(nextMode);
        ctx?.ui?.notify?.(`Prompt optimizer next-step suggestions: ${nextMode.toUpperCase()} for this session.`, 'info');
        return;
      }
      if (lower === 'next default on' || lower === 'next default off') {
        const nextDefault = lower.endsWith('on') ? 'on' : 'off';
        const written = writeNextDefaultMode(nextDefault);
        restoreSessionMode(ctx);
        ctx?.ui?.notify?.(`Prompt optimizer next-step suggestions: default for new sessions set to ${written}.`, 'info');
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
        const effective = resolveEffectiveModes(getEntries(ctx));
        const cfg = formatConfigInstruction(argText, effective, (kind, val) => {
          if (kind === 'session') {
            setSessionMode(val);
            if (val === 'off') {
              pendingExplicitPrompts = [];
              explicitConfirmChain = false;
            }
          } else if (kind === 'default') {
            writeDefaultMode(val);
            restoreSessionMode(ctx);
          } else if (kind === 'nextSession') {
            setSessionNextMode(val);
          } else if (kind === 'nextDefault') {
            writeNextDefaultMode(val);
            restoreSessionMode(ctx);
          }
        });
        return injectSection(event, cfg);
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
    const nextEnabled = nextMode && !OMIT_NEXT_RE.test(rawText);
    currentMode = rewriteEnabled ? 'on' : 'off';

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
