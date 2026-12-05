#!/usr/bin/env node
'use strict';
// Cross-host UserPromptSubmit hook and Codex Stop check for prompt-optimizer.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOST = (process.argv[2] || 'claude').toLowerCase();
const STATE_ROOT = process.env.PROMPT_OPTIMIZER_STATE_DIR || path.join(os.homedir(), '.agents', 'hooks-state', 'prompt-optimizer');
const DEFAULT_NEXT_MODE = 'on';
const DEFAULT_SKILL = HOST === 'codex'
  ? path.join(os.homedir(), '.codex', 'skills', 'prompt-optimizer', 'SKILL.md')
  : path.join(os.homedir(), '.claude', 'skills', 'prompt-optimizer', 'SKILL.md');
const SKILL_PATH = process.env.PROMPT_OPTIMIZER_SKILL_PATH || DEFAULT_SKILL;

const BYPASS_PREFIX_RE = /^(?:(?:raw|原文|直接)\s*[:：]|(?:不优化|跳过优化)(?:\s*[:：]|\s|$))/i;
const PURE_ACK_RE = /^(?:同意|确认|好的?|好了|可以|可以了|行|行了|嗯|是的?|对|收到|明白|知道了|了解|懂了|没事了|不用改了|弄好了|搞定了|完成了|做完了|登好了|登录好了|绑好了|谢谢|感谢|没问题|按这个来?|就这样|发吧|执行|按原话|跳过优化|跳过|不用了|取消|算了|停止|ok|okay|yes|no|y|n|lgtm|looks\s+good|选\s*\d+|第\s*\d+\s*[个项条]?|sí|si|vale|gracias|oui|merci|ja|danke|はい|了解です?|ありがとう|네|좋아요|감사합니다|да|спасибо|[a-d1-4])$/i;
const ACTION_ACK_RE = /^(?:继续|go|continue|proceed)$/i;
const ACK_LEAD_RE = /^(?:同意|确认|好的|好了|弄好了|搞定了|继续|可以|没问题|按这个来?|就这样|发吧|执行|按原话|跳过优化)(?:[，,。.！!\s]+|$)/i;
const SHORT_DELEGATION_TAIL_RE = /^(?:(?:那就|那|请)?(?:你来帮我|你来|你帮我|帮我|直接|先)?(?:继续|弄|绑|搞|跑|试|查|看|修|改|发|推|提|建|装|配|同步|部署|上线|验证|测试|处理)(?:一下|吧|呗)?)$/;
const SHORT_FOLLOWUP_RE = /^(?:(?:下面|接下来|下一步|然后|后面)(?:该|要)?(?:做什么|怎么做|干什么|呢)|下一步(?:呢)?|继续吧|然后呢)[？?！!。.]*$/i;
const CONTEXT_ONLY_RE = /^(?:you decide|up to you|your call|do what you (?:recommend|suggest)|go ahead|do it|(?:fix|deploy|ship|publish|commit|push)(?: it)?|你(?:自己|来)?(?:决定|定吧?|看着办|安排吧?)|听你的|按照?你(?:的)?(?:推荐|建议|说|方案|计划)的?(?:做|来|办|改)?(?:吧)?|(?:那就)?(?:修复|修吧|改吧|部署|部署上线|上线|发布|提交|推送|开始|开始吧|开干|做吧|干吧|去做吧)(?:吧)?)$/i;
const PROSE_WORDS_RE = /\b(?:is|are|was|were|has|have|had|does|do|did|can|could|should|would|will|keeps?|makes?|please|help|fix|optimize|redesign|investigate|explain|why|how|what|when|where|our|my|the|this|that|website|page|app|module|workflow)\b/i;
const SINGLE_LINE_CMD_RE = /^(?:pwd|git\s+(?:status|diff|log|branch|checkout|switch|pull|push|fetch|add|commit|stash|rebase|merge|reset|restore|show|tag|remote|clone|init|rev-parse|cherry-pick|worktree)(?:\s+.*)?|(?:npm|pnpm|yarn|bun)\s+(?:run|test|install|i|add|remove|rm|build|dev|start|lint|exec|dlx|ci|update|outdated|audit|ls|list|pack|publish|-v|--version)(?:\s+.*)?|(?:pytest|vitest|jest)(?:\s+(?:-[\w-]+|[\w./:=*?-]+))*|(?:ls|cd|cat|rg|grep)(?:\s+(?:-[\w-]+|['"][^'"]+['"]|[^\s,;?!]+)){0,4})$/;
// Skip bare single-token /skill, @mention, $skill calls and built-in host control commands,
// but let `/skill <task body>` or `@file <task body>` pass through to the router.
const CONTROL_CMD_RE = /^\/(?:compact|clear|plan|goal|schedule|browser|grill-me|teamwork|learn|boost|hooks?|help|status|model|models|config|permissions|mcp|memory|plugins?|login|logout|resume|rewind|rename|cost|doctor|init|exit|quit|ponytail(?:[:：][\w-]+)?)(?:\s|$)/i;
const MACHINE_RE = /^\s*(?:<\\?~?(?:hook_prompt|system-reminder|task-notification|cross-session-message|side-sessions-event|ci-monitor-event|send_user_message_question_reply)\b|\[(?:KROUTER_PROACTIVE|LMEMORY_PROACTIVE|PROMPT-OPTIMIZER)\b)/i;
const OMIT_NEXT_RE = /(?:不要|不用|无需|不必|禁止)(?:再)?(?:给出?|提供|附上?|添加|写|输出)\s*(?:任何\s*)?(?:下一步|后续)(?:的)?(?:建议|指令|提示词)|\b(?:no|omit|skip|(?:do not|don['’]t) (?:add|include|give|provide))\s+(?:any\s+)?(?:next[ -]step|follow[ -]up)(?:\s+(?:suggestions?|prompts?))?\b/i;
const OPTIMIZER_HEADING_RE = /^#{2,4}\s*(?:优化后的提问|优化后的提示词|Optimized Prompt)(?:$|[\s:：\-—(（])/i;
const SKILL_META_RE = /(?:(?:这个|该|当前|本|此)\s*(?:skill|技能|hook|钩子|扩展|插件|脚本|提示词优化器)|SKILL\.md|\b(?:this|the)\s+(?:skill|hook|extension|plugin|script|repo|readme|prompt-optimizer)\b|^(?:(?:还有|有|存在|哪里有)(?:什么|啥)?问题|为什么(?:没触发|不触发|会触发|没生效|不生效|老是|总是)|(?:怎么|如何)(?:用|安装|配置|工作|触发|关闭|开启|修复|优化)|(?:审查|检查|修复|优化|改进|重构|调试)(?:一下)?(?:这个|该|当前|本)?\s*(?:skill|技能|hook|钩子|扩展|插件|脚本)|what(?:'s| is) wrong|any (?:issues?|bugs?|problems?)|how does (?:this|it) work|why (?:didn't|did|doesn't|isn't) (?:this|it)|(?:review|audit|inspect|debug|fix|edit|update|refactor|improve)\s+(?:this|the|your|its)?\s*(?:skill|hook|extension|plugin|script|prompt-optimizer)\b))/i;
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

function isSingleLineCliCommand(text) {
  if (!text || text.includes('\n')) return false;
  if (/[,?!。，？！\u4e00-\u9fff]/.test(text)) return false;
  if (PROSE_WORDS_RE.test(text.replace(/(['"]).*?\1/g, ''))) return false;
  return SINGLE_LINE_CMD_RE.test(text);
}

function stripCodeFences(text) {
  const lines = String(text || '').split(/\r?\n/);
  const kept = [];
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const open = trimmed.match(/^(`{3,}|~{3,})/);
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      kept.push(line);
    } else {
      const close = trimmed.match(/^(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return kept.join('\n').trim();
}

// Language-neutral: a short reply made of a heading immediately followed by a blockquote (and confirmation line) is the optimized prompt.
function looksLikeOptimizedPrompt(text) {
  const t = stripCodeFences(text);
  if (!t || t.length > 3000) return false;
  if (/(?:^|\n)---+\s*(?:\n|$)/.test(t)) return false;
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (!/^#{2,4}\s+\S/.test(lines[0])) return false;
  if (lines.slice(1).some((l) => /^#{1,6}\s+\S/.test(l))) return false;
  if (!/^>\s*\S/.test(lines[1])) return false;
  let idx = 1;
  while (idx < lines.length && /^>/.test(lines[idx])) idx++;
  const trailing = lines.slice(idx);
  if (trailing.length > 2) return false;
  if (OPTIMIZER_HEADING_RE.test(lines[0])) return true;
  if (t.length > 2000 || lines.length > 12 || trailing.length === 0) return false;
  if (/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[1])) return false;
  return true;
}

function unwrapHarnessPrompt(text) {
  const s = String(text || '').trim();
  if (!s || !s.includes('<user_request>')) return s;
  const m = s.match(/^(?:<(?:t3_code_instructions|runtime_info)\b[^>]*>[\s\S]*?<\/(?:t3_code_instructions|runtime_info)>\s*)*<user_request>([\s\S]*)<\/user_request>(?:\s*<(?:t3_code_instructions|runtime_info)\b[^>]*>[\s\S]*?<\/(?:t3_code_instructions|runtime_info)>)*\s*$/);
  return m ? m[1].trim() : s;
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

function writeDefaultMode(mode) {
  try {
    atomicWrite(defaultModeFile(), mode);
  } catch (_) {}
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

function writeNextDefaultMode(mode) {
  try {
    atomicWrite(nextDefaultModeFile(), mode);
  } catch (_) {}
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

function writeSession(sessionId, state) {
  try {
    atomicWrite(sessionFile(sessionId), JSON.stringify({
      mode: state.mode === 'on' || state.mode === 'off' ? state.mode : null,
      nextMode: state.nextMode === 'on' || state.nextMode === 'off' ? state.nextMode : null,
      ...(state.confirmedOptimizerReply ? { confirmedOptimizerReply: true } : {}),
      ...(state.explicitRewrite ? { explicitRewrite: true } : {}),
      ...(state.confirmationTurn ? { confirmationTurn: state.confirmationTurn } : {}),
      ...(state.suppressNext ? { suppressNext: true } : {}),
    }));
    maybePruneStateDir(STATE_ROOT);
  } catch (_) {}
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

function gateInstruction(isExplicit, optimizeOnly = false, isFollowUp = false) {
  const format = optimizeOnly
    ? 'Output only the optimized prompt as plain text: no heading, blockquote, confirmation line, or next-step suggestion.'
    : 'Use only the localized heading, one blockquote paragraph, and one confirmation line (approve / edit / use original). If explicitly asked to optimize without executing, output plain prompt text only, with no heading, blockquote, confirmation line, or next-step suggestion. A business task that first asks for a restatement or confirmation is not an optimize-only request.';
  const skillSyntaxHint = HOST === 'codex' ? '`$skill-name`' : '`/skill-name`';
  const summary = [
    '- Preserve 100% of intent, ambition, scope, deliverable, constraints and exact identifiers; cut only irrelevant material and retain IDs needed for copying.',
    '- Separate the goal from the current flow or workaround without dropping required methods. When relevant, name pass/fail checks and first-hand evidence (actual run output, measured comparisons or screenshots).',
    '- Go deeper in scope without expanding it: elevate colloquial feel/symptoms into precise domain and cross-domain practitioner terms (adding canonical English terms in parentheses for non-English prompts when they anchor the exact mechanism, without buzzword stuffing), framing open candidate mechanisms as options to evaluate. Do not invent requirements, causes, or a stack.',
    `- Check the session's installed skills and prefer naming the single best-fitting skill (when the user did not already name one) if one clearly matches the task's current maturity (rough/ambiguous requirements → clarification/discussion; concrete feature/refactor → implementation; bugs → debugging; UI polish → design; review/testing → review/test), using ${skillSyntaxHint} (or the exact backticked skill name when copying elsewhere) while keeping the concrete goal, domain terms and verification criteria explicit. Still optional: omit when no installed skill genuinely fits or two equally valid skills truly conflict (do not drop a clear stage-appropriate skill just because adjacent-stage skills exist), and never invent uninstalled skills, force an unrelated skill, or override a user-specified skill.`,
    '- For coding and bug fixes, ask for the minimal complete change in engineering implementation without sacrificing stated product positioning or interaction design just to reuse existing views; for bugs, reproduce on the real path, fix the verified root cause rather than opting for a minimal band-aid, and verify on that path.',
    '- For a narrated workflow or consequential ambiguity, ask the executor to restate the goal and workflow in plain language and wait; ask one focused question if a blocking decision is missing.',
    "- Write one dense natural paragraph in the user's language (1–3 sentences for simple asks; expand cleanly as needed for domain-heavy asks without sub-headings or `---` dividers), keeping each target page/view/state scope explicit when merging multiple requests so conditions do not bleed together, with no boilerplate or implementation micromanagement.",
  ];
  if (isExplicit) {
    return [
      '[PROMPT-OPTIMIZER EXPLICIT]',
      `The user explicitly requested a prompt rewrite. Skip the REWRITE/SKIP routing and follow ${SKILL_PATH} (sections 2 and 3) directly.`,
      ...summary,
      format,
      'Do not execute the task or modify files.',
    ].join('\n');
  }
  const leadLines = isFollowUp
    ? [
        'NEW USER TURN (follow-up in an ongoing conversation): this overrides any prior turn\'s "do not re-run prompt rewriting" reminder. STOP—before calling ANY tool (including memory lookups, codebase reads, or web searches) or planning—and explicitly decide REWRITE or SKIP for this new message first.',
        '- Do NOT auto-SKIP a follow-up just because the repo, topic, or prior task is already in context: if this follow-up adds a new goal/constraint, complains about speed/behavior, shifts direction, reports another bug, or gives a broad task after `/skill` without explicit scope, acceptance criteria, and verification, you MUST choose REWRITE (grounded in established context).',
      ]
    : [
        "FIRST—before calling tools (including memory lookups, codebase reads, or web searches) or planning—silently decide from context whether the user's latest message is worth rewriting: REWRITE or SKIP (for both Turn 1 and follow-up turns). An explicit request to rewrite a prompt goes straight to rewriting; naming this skill in a question does not.",
      ];
  return [
    '[PROMPT-OPTIMIZER ROUTER]',
    ...leadLines,
    '- REWRITE for substantive work that is vague, subjective, colloquial or lacks clear scope, criteria, method or verification (including follow-up changes, pasted errors or screenshots with broad instructions). A list or screenshot alone does not establish clear acceptance; when unsure on substantive work, prefer REWRITE. Ground follow-ups in established context.',
    "- SKIP for non-actionable venting or chat; pure confirmations, choices, delegations or nudges; a clear one-step edit or single-fact lookup; pure meta questions about this tool's current status, issues or workings with no new build/design/fix work; a fully concrete request; or a bare/concrete skill or command call (vague tasks after `/skill`, `$skill`, or `@file` still evaluate for REWRITE with the reference kept intact). A vague request to modify or improve the skill itself still evaluates for REWRITE. On SKIP: do not read SKILL.md or mention routing; act normally.",
    `- On REWRITE, do not investigate the codebase or call other tools first. Read ${SKILL_PATH} and follow it. Do not execute the task or modify files.`,
    ...summary,
    format,
  ].join('\n');
}

function nextStepInstruction() {
  return [
    '[PROMPT-OPTIMIZER NEXT-STEP]',
    'Before ending your final reply (even after long tool runs, plan-to-execution handoffs, or context compaction), check whether an obvious, high-value next prompt grounded in context and loaded session memory/rules exists: (a) after substantive work with concrete remaining verification, unverified risks, uncommitted/unpushed changes, or natural follow-up steps, or (b) after handing the user a concrete offline/external action to complete and return with results (draft the exact return prompt naming items, counts, and next action). When it exists, ALWAYS append this block at the very end—AFTER any closing risk/skipped-check notes (such as Ponytail summaries)—and never let a closing note replace it or bury it in prose.',
    '- Omit completely (stay silent, never suggest just for the sake of suggesting) only when the task is truly self-contained with no remaining checks, risks, or natural follow-up, during optimized-prompt confirmation turns, when asking open-ended clarifying questions, when blocked on login/payment, or for chit-chat/config/trivial Q&A.',
    '- Output **exactly 1** single highest-value next-step prompt—NEVER give 2 or more options or a bulleted choice list. If multiple directions exist, commit to the single highest-leverage next step grounded in context (e.g. closing unverified risks before committing/deploying).',
    '- Draft that single prompt using the same quality bar as prompt rewriting (section 2 of SKILL.md): carry over confirmed targets, exact paths/symbols/counts, environments, real samples, and authorization boundaries; elevate vague follow-ups into precise domain/cross-domain practitioner terms (with canonical English terms in parentheses for non-English prompts when they anchor the mechanism, without buzzword stuffing); name an observable pass/fail check and concrete first-hand evidence to return; and keep coding/debugging rigor (real-path root cause, minimal complete change, non-regression baseline proof) without inventing requirements or unconfirmed stacks.',
    `- When a clearly matching installed skill listed in the current session adds value for the pending stage, prefer naming that single skill in the next-step prompt (using ${HOST === 'codex' ? '`$skill-name`' : '`/skill-name`'}, or the exact backticked skill name if unclear; never invent skills, force a weak match, or enumerate internal sub-skills for playbook skills like \`/poteto-mode\`) while keeping the concrete action, target and expected check explicit.`,
    "- Format: `---` and one short bold localized label, followed by **1 single** dense plain-text paragraph in the user's language and voice (ready to copy and send as-is). Plain text only—no `- ` option lists, no `###`, `>`, or code fences.",
  ].join('\n');
}

function nextStepRefreshInstruction(afterCompaction) {
  const lead = afterCompaction
    ? 'Context was compacted—restoring the active end-of-turn next-step reminder (for this in-progress turn only—resume prompt routing on the next user message):'
    : 'Long-turn reminder (keep this active when you write your final reply; for this in-progress turn only—resume prompt routing on the next user message):';
  return `${lead}\n${nextStepInstruction()}`;
}

function composeInstruction(primary, includeNext, routerLast = false) {
  if (routerLast && includeNext && primary) {
    return [nextStepInstruction(), primary].join('\n\n');
  }
  return [primary, includeNext ? nextStepInstruction() : ''].filter(Boolean).join('\n\n');
}

function codexNextTurnFile({ session_id, turn_id }, phase = 'injected') {
  if (HOST !== 'codex' || !session_id || !turn_id) return null;
  const identity = JSON.stringify(['codex-next', session_id, turn_id, phase]);
  return path.join(STATE_ROOT, 'turn-' + hashId(identity) + '.json');
}

function outputUserPrompt(payload, primary, includeNext, routerLast = false) {
  const mark = includeNext && codexNextTurnFile(payload);
  if (mark) {
    try {
      atomicWrite(mark, '{}');
      maybePruneStateDir(STATE_ROOT);
    } catch (_) {}
  }
  return out(wrapContext(composeInstruction(primary, includeNext, routerLast)));
}

function batchSections(text) {
  const references = [...text.matchAll(/(?:批次(?:编号)?\s*(?:是|为|[:：#])?\s*|\bbatch(?:\s+id)?\s*[:#]?\s*)`?([0-9]+)`?/gi)];
  const sections = new Map();
  for (const [index, reference] of references.entries()) {
    const id = reference[1];
    const part = text.slice(index === 0 ? 0 : reference.index, references[index + 1]?.index);
    sections.set(id, (sections.get(id) || '') + '\n' + part);
  }
  return sections.size > 1 ? [...sections.values()] : [text];
}

function rememberRewriteTurn(payload, session) {
  const confirmationTurn = HOST === 'codex' ? String(payload.turn_id || '') : '';
  writeSession(String(payload.session_id || 'default'), { ...session, explicitRewrite: true, confirmationTurn });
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
  const mark = codexNextTurnFile(payload);
  if (!mark) return;
  // Consume the current turn's marker before deciding whether to request a continuation.
  try {
    fs.unlinkSync(mark);
  } catch (_) {
    return;
  }
  if (payload.stop_hook_active || session.suppressNext || !resolveModes(session).nextEnabled) return;

  const text = stripCodeFences(String(payload.last_assistant_message || ''));
  if (!text || looksLikeOptimizedPrompt(text) || /^\s*[{[]/.test(text)) return;
  if (/(?:^|\n)---\s*\n\s*\*\*[^\n]+\*\*/.test(text) || /[?？]$/.test(text)) return;
  const knownInputs = /\b[1-9]\d{0,8}\s*(?:个|条|项|份)\s*(?:提示词|抓取明细|记录|输入|样本)|\b[1-9]\d{0,8}\s+(?:source\s+)?(?:prompts|records|rows|inputs|samples)\b/i;
  const emptyResult = /(?:显示|返回|结果为)\s*[「“"'\x60]?(?:暂无数据|无数据|无结果|空列表)|(?:shows?|returns?)\s+(?:an?\s+empty\s+(?:list|state)|no\s+(?:data|results))/i;
  const explainedResult = /已(?:经)?[^。！？\n]{0,28}逐(?:条|项|个)(?:核对|确认|排除)|(?:空结果|空态|无数据|暂无数据)\s*符合预期|(?:均|都|全部)\s*(?:已)?(?:被(?:过滤|排除)|已推荐|有提及)|\b(?:all items (?:were )?(?:checked|reconciled|filtered out|excluded)|empty (?:result|state) (?:is |was )?expected)\b/i;
  const userGate = /(?:需要|请)(?:你)?先(?:登录|付款|验证身份)|未(?:登录|付款)|(?:登录|付款|验证身份)后才能|\b(?:(?:must|need to) (?:sign in|log in|pay)|not (?:signed|logged) in|(?:sign in|log in|pay) to continue)\b/i;
  if (userGate.test(text)) return;
  const missingExplanation = batchSections(text).some((part) =>
    knownInputs.test(part) && emptyResult.test(part) && !explainedResult.test(part)
  );
  if (!missingExplanation) return;

  // An exclusive claim also covers a repeated submit event that recreates the marker.
  try {
    fs.writeFileSync(codexNextTurnFile(payload, 'continued'), '{}', { flag: 'wx' });
  } catch (_) {
    return;
  }

  return out({
    decision: 'block',
    reason: [
      '[PROMPT-OPTIMIZER NEXT-STEP CHECK]',
      'The completed reply reports known inputs and an empty result without an item-by-item explanation.',
      "Output only the missing next-step block in the user's language and voice: a horizontal rule, a short bold label, and a copy-ready request of one or two sentences.",
      'Preserve the exact source, batch identifiers and counts. Ask to check the relevant states and filtering conditions item by item. For an empty list fed by captured prompts, name the capture and recommendation status checks for each prompt on the applicable platforms.',
      'Keep the request focused on explaining the empty result. Treat unknown states as questions and leave other completed checks out.',
      'Draft text only. Preserve all scope and approval boundaries. Do not call tools, perform any action, repeat the completed reply, or report unverified results.',
    ].join('\n'),
  });
}

function pendingReplyInstruction() {
  return [
    '[PROMPT-OPTIMIZER PENDING-REPLY]',
    'The user is replying to the optimized prompt you showed in the previous turn. Handle it as follows:',
    '1. If they approve (optionally adding details): execute the original task with the final optimized prompt right away; do not optimize again.',
    '2. If they ask for the original wording ("use original", "raw", "skip"): execute the task exactly as originally written.',
    '3. If they request edits and want to review again: output the revised optimized prompt in the same format and wait (if they say "edit and just run it", run it directly).',
    `4. If they clearly start an unrelated new task: apply [PROMPT-OPTIMIZER ROUTER] to it silently; read ${SKILL_PATH} only if it is worth rewriting, otherwise just handle it.`,
  ].join('\n');
}

function classifyNonTask(text) {
  if (BYPASS_PREFIX_RE.test(text)) return 'silent';
  if (isSingleLineCliCommand(text)) return 'silent';
  if (text.length > 240) return 'task';
  const stripped = text.replace(/^[\s"'`“”‘’（(【\[]+/, '').replace(/[\s"'`“”‘’）)】\]。，,！!？?；;：:.]+$/, '');
  if (!stripped || PURE_ACK_RE.test(stripped)) return 'silent';
  if (ACTION_ACK_RE.test(stripped) || SHORT_FOLLOWUP_RE.test(stripped) || CONTEXT_ONLY_RE.test(stripped)) return 'actionable';
  if (ACK_LEAD_RE.test(stripped)) {
    const tail = stripped.replace(ACK_LEAD_RE, '').trim();
    if (!tail) return 'silent';
    if (
      PURE_ACK_RE.test(tail) ||
      ACTION_ACK_RE.test(tail) ||
      SHORT_FOLLOWUP_RE.test(tail) ||
      CONTEXT_ONLY_RE.test(tail) ||
      SHORT_DELEGATION_TAIL_RE.test(tail)
    ) {
      return 'actionable';
    }
  }
  return 'task';
}

function handleCommand(payload, previous, argText, optimizeOnly) {
  const sessionId = String(payload.session_id || 'default');
  const trimmed = argText.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    const preservedNextMode = previous.nextMode === 'off' ? 'off' : null;
    writeSession(sessionId, { mode: 'off', nextMode: preservedNextMode, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '', suppressNext: false });
    return out(wrapContext('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.'));
  }
  if (lower === 'on') {
    writeSession(sessionId, { ...previous, mode: 'on', confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' });
    return out(wrapContext('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.'));
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    writeDefaultMode(nextDefault);
    return out(wrapContext(`[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    writeSession(sessionId, { ...previous, nextMode, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '' });
    return out(wrapContext(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    writeNextDefaultMode(nextDefault);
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
    const nextSuppress = HOST === 'codex' ? true : previous.suppressNext;
    if (previous.confirmedOptimizerReply || previous.explicitRewrite || previous.confirmationTurn || previous.suppressNext !== nextSuppress) {
      writeSession(sessionId, { ...previous, confirmedOptimizerReply: false, explicitRewrite: false, confirmationTurn: '', suppressNext: nextSuppress });
    }
  }
  return out(wrapContext(gateInstruction(true, optimizeOnly)));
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
    ...(HOST === 'codex' ? { suppressNext: optimizeOnly || OMIT_NEXT_RE.test(prompt) || isBypass } : {}),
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
    return out(wrapContext(gateInstruction(true, true)));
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
    return outputUserPrompt(payload, pendingReplyInstruction(), nextEnabled);
  }

  if (!rewriteEnabled && !nextEnabled) {
    syncSession();
    return;
  }

  const kind = classifyNonTask(prompt);
  if (kind === 'silent') {
    syncSession();
    return;
  }

  if (kind === 'actionable' || !rewriteEnabled) {
    syncSession();
    if (!nextEnabled) return;
    return outputUserPrompt(payload, '', nextEnabled);
  }

  syncSession({ confirmationTurn: HOST === 'codex' ? String(payload.turn_id || '') : '' });
  return outputUserPrompt(payload, gateInstruction(false, false, tx.hasTranscriptTruth), nextEnabled, true);
}

try {
  main();
} catch (_) {}
