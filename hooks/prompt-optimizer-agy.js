#!/usr/bin/env node
'use strict';
// Antigravity PreInvocation hook for prompt-optimizer.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const STATE_ROOT = process.env.AGY_HOOK_STATE_DIR || path.join(os.homedir(), '.gemini', 'config', 'hooks', 'state');
const STATE_DIR = path.join(STATE_ROOT, 'prompt-optimizer');
const SKILL_PATH = process.env.PROMPT_OPTIMIZER_SKILL_PATH || path.join(os.homedir(), '.gemini', 'config', 'skills', 'prompt-optimizer', 'SKILL.md');

const BYPASS_PREFIX_RE = /^(?:(?:raw|原文|直接)\s*[:：]|(?:不优化|跳过优化)(?:\s*[:：]|\s|$))/i;
const PURE_ACK_RE = /^(?:同意|确认|好的?|好了|可以|可以了|行|行了|嗯|是的?|对|收到|明白|知道了|了解|懂了|没事了|不用改了|弄好了|搞定了|完成了|做完了|登好了|登录好了|绑好了|谢谢|感谢|没问题|按这个来?|就这样|发吧|执行|按原话|跳过优化|跳过|不用了|取消|算了|停止|ok|okay|yes|no|y|n|lgtm|looks\s+good|选\s*\d+|第\s*\d+\s*[个项条]?|sí|si|vale|gracias|oui|merci|ja|danke|はい|了解です?|ありがとう|네|좋아요|감사합니다|да|спасибо|[a-d1-4])$/i;
const ACTION_ACK_RE = /^(?:继续|go|continue|proceed)$/i;
const ACK_LEAD_RE = /^(?:同意|确认|好的|好了|弄好了|搞定了|继续|可以|没问题|按这个来?|就这样|发吧|执行|按原话|跳过优化)(?:[，,。.！!\s]+|$)/i;
const SHORT_DELEGATION_TAIL_RE = /^(?:(?:那就|那|请)?(?:你来帮我|你来|你帮我|帮我|直接|先)?(?:继续|弄|绑|搞|跑|试|查|看|修|改|发|推|提|建|装|配|同步|部署|上线|验证|测试|处理)(?:一下|吧|呗)?)$/;
const SHORT_FOLLOWUP_RE = /^(?:(?:下面|接下来|下一步|然后|后面)(?:该|要)?(?:做什么|怎么做|干什么|呢)|下一步(?:呢)?|继续吧|然后呢)[？?！!。.]*$/i;
// Delegation and bare context verbs ("你自己决定", "按你推荐的做", "修复") only make sense against the previous turn.
const CONTEXT_ONLY_RE = /^(?:you decide|up to you|your call|do what you (?:recommend|suggest)|go ahead|do it|(?:fix|deploy|ship|publish|commit|push)(?: it)?|你(?:自己|来)?(?:决定|定吧?|看着办|安排吧?)|听你的|按照?你(?:的)?(?:推荐|建议|说|方案|计划)的?(?:做|来|办|改)?(?:吧)?|(?:那就)?(?:修复|修吧|改吧|部署|部署上线|上线|发布|提交|推送|开始|开始吧|开干|做吧|干吧|去做吧)(?:吧)?)$/i;
const PROSE_WORDS_RE = /\b(?:is|are|was|were|has|have|had|does|do|did|can|could|should|would|will|keeps?|makes?|please|help|fix|optimize|redesign|investigate|explain|why|how|what|when|where|our|my|the|this|that|website|page|app|module|workflow)\b/i;
const SINGLE_LINE_CMD_RE = /^(?:pwd|git\s+(?:status|diff|log|branch|checkout|switch|pull|push|fetch|add|commit|stash|rebase|merge|reset|restore|show|tag|remote|clone|init|rev-parse|cherry-pick|worktree)(?:\s+.*)?|(?:npm|pnpm|yarn|bun)\s+(?:run|test|install|i|add|remove|rm|build|dev|start|lint|exec|dlx|ci|update|outdated|audit|ls|list|pack|publish|-v|--version)(?:\s+.*)?|(?:pytest|vitest|jest)(?:\s+(?:-[\w-]+|[\w./:=*?-]+))*|(?:ls|cd|cat|rg|grep)(?:\s+(?:-[\w-]+|['"][^'"]+['"]|[^\s,;?!]+)){0,4})$/;
// Skip bare single-token /skill, @mention, $skill calls and built-in host control commands,
// but let `/skill <task body>` or `@file <task body>` pass through to the router.
const CONTROL_CMD_RE = /^\/(?:compact|clear|plan|goal|schedule|browser|grill-me|teamwork|learn|boost|hooks?|help|status|model|models|config|permissions|mcp|memory|plugins?|login|logout|resume|rewind|rename|cost|doctor|init|exit|quit|ponytail(?:[:：][\w-]+)?)(?:\s|$)/i;
const OPTIMIZER_HEADING_RE = /^#{2,4}\s*(?:优化后的提问|优化后的提示词|Optimized Prompt)(?:$|[\s:：\-—(（])/i;
const SKILL_META_RE = /(?:(?:这个|该|当前|本|此)\s*(?:skill|技能|hook|钩子|扩展|插件|脚本|提示词优化器)|SKILL\.md|\b(?:this|the)\s+(?:skill|hook|extension|plugin|script|repo|readme|prompt-optimizer)\b|^(?:(?:还有|有|存在|哪里有)(?:什么|啥)?问题|为什么(?:没触发|不触发|会触发|没生效|不生效|老是|总是)|(?:怎么|如何)(?:用|安装|配置|工作|触发|关闭|开启|修复|优化)|(?:审查|检查|修复|优化|改进|重构|调试)(?:一下)?(?:这个|该|当前|本)?\s*(?:skill|技能|hook|钩子|扩展|插件|脚本)|what(?:'s| is) wrong|any (?:issues?|bugs?|problems?)|how does (?:this|it) work|why (?:didn't|did|doesn't|isn't) (?:this|it)|(?:review|audit|inspect|debug|fix|edit|update|refactor|improve)\s+(?:this|the|your|its)?\s*(?:skill|hook|extension|plugin|script|prompt-optimizer)\b))/i;
const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const NEXT_STEP_REFRESH_STEPS = Math.max(1, Number.parseInt(process.env.PROMPT_OPTIMIZER_NEXT_REFRESH_STEPS || '16', 10) || 16);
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

function stripTruncatedUserPrefix(text) {
  let s = String(text || '').trim();
  s = s.replace(/^<USER_REQUEST>\s*/i, '');
  const t3Lead = /^(?:<(?:t3_code_instructions|runtime_info)\b[^>]*>[\s\S]*?<\/(?:t3_code_instructions|runtime_info)>\s*)*<user_request>\s*/i;
  if (t3Lead.test(s)) {
    s = s.replace(t3Lead, '');
    const closeIdx = s.search(/<\/user_request>/i);
    if (closeIdx >= 0) {
      return { text: s.slice(0, closeIdx).trim(), exact: true };
    }
  }
  return { text: s.trim(), exact: false };
}

function sameUserMessage(row, curText) {
  if (!row || !curText) return false;
  const rowText = extractUserText(row.content);
  if (!rowText) return false;
  if (rowText === curText) return true;
  if (Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content')) {
    const stripped = stripTruncatedUserPrefix(rowText);
    if (stripped.exact) return stripped.text === curText;
    const prefix = stripped.text.slice(0, 80);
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
      let stateToWrite = upgradedState !== prev ? upgradedState : null;
      if (nextEnabled && prev && prev.nextEligible) {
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
      maybePruneStateDir(STATE_DIR);
    } catch (_) {}
    return { action: 'new', hadPriorTurn: Boolean(prev) };
  }, { action: 'skip' });
}

function defaultModeFile() {
  return path.join(STATE_DIR, 'default-mode.txt');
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
  return path.join(STATE_DIR, 'next-default-mode.txt');
}

function readNextDefaultMode() {
  try {
    const m = fs.readFileSync(nextDefaultModeFile(), 'utf8').trim().toLowerCase();
    if (m === 'on' || m === 'off') return m;
  } catch (_) {}
  return 'on';
}

function writeNextDefaultMode(mode) {
  try {
    atomicWrite(nextDefaultModeFile(), mode);
  } catch (_) {}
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
  try {
    const clean = {
      mode: state.mode === 'on' || state.mode === 'off' ? state.mode : null,
      nextMode: state.nextMode === 'on' || state.nextMode === 'off' ? state.nextMode : null,
      explicitRewrite: state.explicitRewrite === true,
    };
    atomicWrite(sessionFile(convId), JSON.stringify(clean));
    maybePruneStateDir(STATE_DIR);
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

function injectOutput(text) {
  return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
}

function gateInstruction(isExplicit, optimizeOnly = false, isFollowUp = false) {
  const format = optimizeOnly
    ? 'Output only the optimized prompt as plain text: no heading, blockquote, confirmation line, or next-step suggestion.'
    : 'Use only the localized heading, one blockquote paragraph, and one confirmation line (approve / edit / use original). If explicitly asked to optimize without executing, output plain prompt text only, with no heading, blockquote, confirmation line, or next-step suggestion. A business task that first asks for a restatement or confirmation is not an optimize-only request.';
  const summary = [
    '- Preserve 100% of intent, ambition, scope, deliverable, constraints and exact identifiers; cut only irrelevant material and retain IDs needed for copying.',
    '- Separate the goal from the current flow or workaround without dropping required methods. When relevant, name pass/fail checks and first-hand evidence (actual run output, measured comparisons or screenshots).',
    '- Go deeper in scope without expanding it: elevate colloquial feel/symptoms into precise domain and cross-domain practitioner terms (adding canonical English terms in parentheses for non-English prompts when they anchor the exact mechanism, without buzzword stuffing), framing open candidate mechanisms as options to evaluate. Do not invent requirements, causes, or a stack.',
    "- Check the session's installed skills and prefer naming the single best-fitting skill (when the user did not already name one) if one clearly matches the task's current maturity (rough/ambiguous requirements → clarification/discussion; concrete feature/refactor → implementation; bugs → debugging; UI polish → design; review/testing → review/test), using `/skill-name` (or the exact backticked skill name when copying elsewhere) while keeping the concrete goal, domain terms and verification criteria explicit. Still optional: omit when no installed skill genuinely fits or two equally valid skills truly conflict (do not drop a clear stage-appropriate skill just because adjacent-stage skills exist), and never invent uninstalled skills, force an unrelated skill, or override a user-specified skill.",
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
    '- When a clearly matching installed skill listed in the current session adds value for the pending stage, prefer naming that single skill in the next-step prompt (using `/skill-name`, or the exact backticked skill name if unclear; never invent skills, force a weak match, or enumerate internal sub-skills for playbook skills like `/poteto-mode`) while keeping the concrete action, target and expected check explicit.',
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

function handleCommand(convId, session, argText, optimizeOnly) {
  const trimmed = argText.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'off') {
    const preservedNextMode = session.nextMode === 'off' ? 'off' : null;
    writeSession(convId, { mode: 'off', nextMode: preservedNextMode, explicitRewrite: false });
    return out(injectOutput('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization (rewrite and next-step suggestions) is now OFF for this session. Tell the user briefly (they can re-enable it with `/prompt-optimizer on`, or enable only next-step suggestions with `/prompt-optimizer next on`) and do nothing else.'));
  }
  if (lower === 'on') {
    writeSession(convId, { ...session, mode: 'on', explicitRewrite: false });
    return out(injectOutput('[PROMPT-OPTIMIZER CONFIG] Automatic prompt optimization is now ON for this session. Tell the user briefly and do nothing else.'));
  }
  if (lower === 'default off' || lower === 'default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    writeDefaultMode(nextDefault);
    return out(injectOutput(`[PROMPT-OPTIMIZER CONFIG] New sessions will now default to \`${nextDefault}\`. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next off' || lower === 'next on') {
    const nextMode = lower.endsWith('on') ? 'on' : 'off';
    writeSession(convId, { ...session, nextMode, explicitRewrite: false });
    return out(injectOutput(`[PROMPT-OPTIMIZER CONFIG] Post-turn next-step suggestions are now ${nextMode.toUpperCase()} for this session. Tell the user briefly and do nothing else.`));
  }
  if (lower === 'next default off' || lower === 'next default on') {
    const nextDefault = lower.endsWith('on') ? 'on' : 'off';
    writeNextDefaultMode(nextDefault);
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
  return out(injectOutput(gateInstruction(true, optimizeOnly)));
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
  const { rewriteEnabled, nextEnabled } = resolveModes(session);
  const isBypass = BYPASS_PREFIX_RE.test(text);
  const optimizeOnly = cmdMatch
    ? isOptimizeOnly(cmdArg, true)
    : (rewriteEnabled && !isBypass && isOptimizeOnly(text, false));
  const isMetaCmd = Boolean(cmdMatch && cmdArg && !optimizeOnly && !isConfigArg(cmdArg) && isSkillMetaRequest(cmdArg));

  if ((!cmdMatch || isMetaCmd) && !optimizeOnly && !rewriteEnabled && !nextEnabled && !session.explicitRewrite) {
    return out({});
  }

  const digest = digestText(curBlocks.text);
  const tx = inspectTranscript(payload, curBlocks, digest);
  const isAwaiting = (rewriteEnabled || session.explicitRewrite) && tx.hasTranscriptTruth && tx.lastReplyWasOptimizerPrompt;
  const isControl = isControlCommand(text);
  const isAnswer = /^A1:\s/.test(text);
  const kind = classifyNonTask(text);
  const willHandleCmd = Boolean(cmdMatch && !isMetaCmd);
  const nextEligible = !optimizeOnly && !willHandleCmd && !isControl && !isAnswer && (
    isAwaiting ? !isBypass : (kind !== 'silent')
  );

  const claim = claimTurnOrRefresh(convId, payload, tx, digest, curBlocks.outerMeta, nextEnabled, nextEligible);
  if (claim.action === 'skip') return out({});
  if (claim.action === 'refresh-next') {
    return out(injectOutput(nextStepRefreshInstruction(claim.afterCompaction)));
  }

  if (willHandleCmd) {
    return handleCommand(convId, session, cmdArg, optimizeOnly);
  }

  if (optimizeOnly) {
    if (session.explicitRewrite) writeSession(convId, { ...session, explicitRewrite: false });
    return out(injectOutput(gateInstruction(true, true)));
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
    return out(injectOutput(composeInstruction(pendingReplyInstruction(), nextEnabled)));
  }

  if (!rewriteEnabled && !nextEnabled) return out({});

  if (kind === 'silent') return out({});

  if (kind === 'actionable' || !rewriteEnabled) {
    if (!nextEnabled) return out({});
    return out(injectOutput(nextStepInstruction()));
  }

  const isFollowUp = Boolean(tx.sawPriorTurn || claim.hadPriorTurn);
  return out(injectOutput(composeInstruction(gateInstruction(false, false, isFollowUp), nextEnabled, true)));
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (_) {}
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
  } catch (_) {}
  return out({});
}

main();
