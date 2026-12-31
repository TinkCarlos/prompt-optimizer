'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BYPASS_PREFIX_RE = /^(?:(?:raw|原文|直接)\s*[:：]|(?:不优化|跳过优化)(?:\s*[:：]|\s|$))/i;
// Skip bare single-token /skill, @mention, $skill calls and built-in host control commands,
// but let `/skill <task body>` or `@file <task body>` pass through to the router.
const CONTROL_CMD_RE = /^\/(?:compact|clear|hooks?|help|status|model|models|config|permissions|mcp|memory|plugins?|login|logout|resume|rewind|rename|cost|doctor|init|exit|quit|ponytail(?:[:：][\w-]+)?(?=\s+(?:lite|full|ultra|off|status)\s*$))(?:\s|$)/i;

function isControlCommand(text, extraRe) {
  return /^[/@$][^\s]+$/.test(text) || CONTROL_CMD_RE.test(text) || Boolean(extraRe && extraRe.test(text));
}

function isConfigArg(argText) {
  const lower = String(argText || '').trim().toLowerCase();
  return !lower || lower === 'on' || lower === 'off' || lower === 'status' ||
    lower === 'default on' || lower === 'default off' ||
    lower === 'next on' || lower === 'next off' ||
    lower === 'next default on' || lower === 'next default off';
}

const REFRAME_PREFIX_RE = /^reframe(?:$|[\s:：]+)/i;

function parseReframeArg(argText) {
  const trimmed = String(argText || '').trim();
  const match = REFRAME_PREFIX_RE.exec(trimmed);
  if (!match) return { isReframe: false, body: trimmed };
  return { isReframe: true, body: trimmed.slice(match[0].length).trim() };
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

function readModeFile(file, fallback = 'on') {
  try {
    const mode = fs.readFileSync(file, 'utf8').trim().toLowerCase();
    if (mode === 'on' || mode === 'off') return mode;
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      process.stderr.write(`prompt-optimizer: could not read settings (${error.code || error.name})\n`);
    }
  }
  return fallback;
}

function writeConfig(file, content) {
  try {
    atomicWrite(file, content);
    return true;
  } catch (error) {
    process.stderr.write(`prompt-optimizer: could not save settings (${(error && (error.code || error.name)) || 'Error'})\n`);
    return false;
  }
}

function maybePruneStateDir(dir, stateTtlMs, pruneIntervalMs) {
  try {
    const marker = path.join(dir, '.last-prune');
    const now = Date.now();
    try {
      const st = fs.statSync(marker);
      if (now - st.mtimeMs < pruneIntervalMs) return;
    } catch (statErr) {
      if (statErr && statErr.code !== 'ENOENT') return;
    }
    atomicWrite(marker, String(now));
    for (const name of fs.readdirSync(dir)) {
      if (!/^(?:(?:[a-z]+-)?session-|turn-)[0-9a-f]+\.json(?:\.tmp-\d+(?:-[0-9a-f]+)?)?$/i.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > stateTtlMs) fs.unlinkSync(full);
      } catch (unlinkErr) {
        if (unlinkErr && unlinkErr.code !== 'ENOENT') continue;
      }
    }
  } catch (pruneErr) {
    if (pruneErr && pruneErr.code !== 'ENOENT') {
      process.stderr.write(`prompt-optimizer: could not prune state dir (${pruneErr.code || pruneErr.name})\n`);
    }
  }
}

const OMIT_NEXT_RE = /(?:不要|不用|无需|不必|不需要|禁止)再?(?:给我?|给出|提供|附上?|添加|写|输出)\s*(?:任何\s*)?(?:建议|(?:下一步|后续)的?(?:建议|指令|提示词))|\b(?:no|omit|skip|(?:do not|don['’]t) (?:add|include|give|provide))\s+(?:any\s+)?(?:suggestions?|next[ -]step|follow[ -]up)\b/i;
const STRICT_REPLY_RE = /^(?:请?(?:只|仅)(?:输出|返回|回复|回答)(?![了过的])|verdict[- ]only\b|(?:please )?(?:only (?:output|return|reply|respond)|(?:output|return|reply|respond) only)\b)/i;
const OPTIMIZER_HEADING_RE = /^#{2,4}\s*(?:优化后的提问|优化后的提示词|Optimized Prompt)(?:$|[\s:：\-—(（])/i;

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

function shouldOmitNext(text) {
  const body = stripCodeFences(text)
    .replace(/^(?:[/@$]\S+[ \t]+)+/, '')
    .replace(/^[ \t]*>.*$/gm, '')
    .replace(/“[^“”\n]*”|「[^「」\n]*」|"[^"\n]*"|\x60[^\x60\n]*\x60/g, '…');
  if (OMIT_NEXT_RE.test(body)) return true;
  // "Only returns an empty list" reports a symptom when the request is diagnostic.
  const diagnostic = /排查|异常|报错|故障|修复|怎么|为何|为什么|原因/.test(body);
  return body.split(/[，,。.!！？?；;：:\n]/).some(part => {
    const clause = part.trim();
    return STRICT_REPLY_RE.test(clause) && !(diagnostic &&
      /^(?:只|仅)返回\s*(?:空|null\b|undefined\b|错误|失败|异常)/i.test(clause));
  });
}

const CONFIRM_TRAILING_RE = /[?？]\s*$|\(\s*(?:同意|修改|按?原话)\s*\/\s*(?:同意|修改|按?原话)(?:\s*\/\s*(?:同意|修改|按?原话))?\s*\)|\(\s*approve\s*\/\s*edit(?:\s*\/\s*use original)?\s*\)|（\s*(?:同意|修改|按?原话)\s*\/\s*(?:同意|修改|按?原话)(?:\s*\/\s*(?:同意|修改|按?原话))?\s*）/i;

function isConfirmationBlock(lines, allowLocalized) {
  if (lines.length < 2) return false;
  if (!/^#{2,4}\s+\S/.test(lines[0])) return false;
  if (lines.slice(1).some((l) => /^#{1,6}\s+\S/.test(l) || /^---+$/.test(l))) return false;
  if (!/^>\s*\S/.test(lines[1])) return false;
  let idx = 1;
  while (idx < lines.length && /^>/.test(lines[idx])) idx++;
  const trailing = lines.slice(idx);
  if (trailing.length > 2) return false;
  if (OPTIMIZER_HEADING_RE.test(lines[0])) {
    if (!allowLocalized) {
      return trailing.length >= 1 && trailing.some((l) => CONFIRM_TRAILING_RE.test(l)) &&
        !/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[1]);
    }
    return true;
  }
  if (!allowLocalized) return false;
  if (lines.length > 12 || trailing.length === 0) return false;
  if (/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[1])) return false;
  return true;
}

// Language-neutral: a short reply made of a heading immediately followed by a blockquote (and confirmation line) is the optimized prompt.
// Also recognizes multi-section /prompt-optimizer reframe replies ending with an explicit optimized-prompt confirmation block.
function looksLikeOptimizedPrompt(text) {
  const t = stripCodeFences(text);
  if (!t || t.length > 20000) return false;
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (t.length <= 3000 && !/(?:^|\n)---+\s*(?:\n|$)/.test(t) && /^#{2,4}\s+\S/.test(lines[0]) && !lines.slice(1).some((l) => /^#{1,6}\s+\S/.test(l))) {
    if (!OPTIMIZER_HEADING_RE.test(lines[0]) && t.length > 2000) return false;
    return isConfirmationBlock(lines, true);
  }
  let lastHeadingIdx = -1;
  for (let i = lines.length - 1; i >= 1; i--) {
    if (/^#{1,6}\s+\S/.test(lines[i])) {
      lastHeadingIdx = i;
      break;
    }
  }
  if (lastHeadingIdx <= 0) return false;
  const tailLines = lines.slice(lastHeadingIdx);
  if (tailLines.join('\n').length > 3000) return false;
  return isConfirmationBlock(tailLines, false);
}

function unwrapHarnessPrompt(text) {
  // A menu wrapper may precede the user's own command, including raw: or a settings change.
  return String(text || '').trim()
    .replace(/^\/plan\s+(?=(?:<skill-bridge>|[/@$]prompt-optimizer\b|(?:raw|原文|直接)[:：]))/i, '')
    .replace(/^<skill-bridge>[\s\S]*?<\/skill-bridge>\s*/i, '');
}

const SKILL_META_RE = /(?:(?:这个|该|当前|本|此)\s*(?:skill|技能|hook|钩子|扩展|插件|脚本|提示词优化器)|SKILL\.md|\b(?:this|the)\s+(?:skill|hook|extension|plugin|script|repo|readme|prompt-optimizer)\b|^(?:(?:还有|有|存在|哪里有)(?:什么|啥)?问题|(?:看下|看看|看一下)?(?:是否)?还?有(?:什么|哪些)?值得(?:优化|改进)的地方|为什么(?:没触发|不触发|会触发|没生效|不生效|老是|总是)|(?:怎么|如何)(?:用|安装|配置|工作|触发|关闭|开启|修复|优化)|(?:审查|检查|修复|优化|改进|重构|调试)(?:一下)?(?:这个|该|当前|本)?\s*(?:skill|技能|hook|钩子|扩展|插件|脚本)|what(?:'s| is) wrong|any (?:issues?|bugs?|problems?)|how does (?:this|it) work|why (?:didn't|did|doesn't|isn't) (?:this|it)|(?:review|audit|inspect|debug|fix|edit|update|refactor|improve)(?:\s+(?:this|the|your|its))?\s+(?:skill|hook|extension|plugin|script|prompt-optimizer)\b))/i;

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
  const standaloneOnly = /^(?:(?:请|麻烦)?(?:帮我)?\s*(?:只|仅)(?:帮我)?(?:优化|改写|重写|润色)(?:一下)?(?:这(?:句|段)话|这(?:条|段|个)?提示词)?\s*(?:[，,、]\s*)?(?:但|并)?(?:不|别|不要|不用|无需)(?:去|实际)?执行|(?:please\s+)?(?:(?:optimi[sz]e|rewrite)-only|(?:just|only)\s+(?:optimi[sz]e|rewrite)\s*[，,]\s*(?:do not|don['’]t|without|no)\s+(?:actually\s+)?(?:execut(?:e|ing|ion)|run(?:ning)?)))$/i;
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

function gateInstruction(isExplicit, skillPath, optimizeOnly = false, isFollowUp = false, isReframe = false) {
  if (isExplicit && isReframe) {
    const reframePath = path.join(path.dirname(skillPath), 'references', 'reframe.md');
    if (optimizeOnly) {
      return `[PROMPT-OPTIMIZER EXPLICIT]\nSkip the REWRITE/SKIP routing. Read ${reframePath} and elevate the request with high-leverage expert/cross-domain terms. Output only the reframed prompt as plain text: no heading, blockquote, confirmation line, or next-step suggestion. Do not execute the task or modify files.`;
    }
    return `[PROMPT-OPTIMIZER EXPLICIT]\nSkip the REWRITE/SKIP routing. Read ${reframePath} (and ${skillPath} section 3) and output the full 1–4 reframe structure in the user's language, ending with the localized ### Optimized Prompt heading, blockquote, and approval question. Wait. Do not execute the task or modify files.`;
  }
  const format = optimizeOnly ? ' Output only the optimized prompt as plain text: no heading, blockquote, confirmation line, or next-step suggestion.' : '';
  if (isExplicit) {
    return `[PROMPT-OPTIMIZER EXPLICIT]\nSkip the REWRITE/SKIP routing. Read ${skillPath} sections 2–3. Name the operation with its precise technical term or standard acronym.${format || ' Show only the localized heading, blockquote and approval question. Wait.'} Do not execute the task or modify files.`;
  }
  const lead = isFollowUp
    ? 'NEW USER TURN (follow-up): prior context does not make a vague follow-up concrete. '
    : '';
  return [
    '[PROMPT-OPTIMIZER ROUTER]',
    `${lead}Before any tool decide (section 1 of ${skillPath}). SKIP approvals, selections, chat, simple Q&A, scoped read-only reviews and clear/pasted tasks. If exactly one blocking gap → ask that one question. Else REWRITE vague/mixed asks, symptoms or broad quality asks. Read §§2–3. Use accurate practitioner terms and trade shorthand, keep intent/limits. Only localized ### Optimized Prompt, > text and approval question. Wait.`,
  ].join('\n');
}

function nextStepInstruction(skillPath) {
  return `[PROMPT-OPTIMIZER NEXT-STEP]\nIn every settled final reply (section 5 of ${skillPath}), predict the user's next request. Give exactly one suggestion (chat too). Localize ---, **Next step**, blank line, one short prompt. Never on rewrite, pending input, strict output or duplicate. Draft only, no tools.`;
}

function composeInstruction(primary, includeNext, routerLast = false, skillPath) {
  if (routerLast && includeNext && primary) {
    return [nextStepInstruction(skillPath), primary].join('\n\n');
  }
  return [primary, includeNext ? nextStepInstruction(skillPath) : ''].filter(Boolean).join('\n\n');
}

function pendingReplyInstruction(skillPath) {
  return `[PROMPT-OPTIMIZER PENDING-REPLY]\nThe user is answering your optimized prompt: approve → run it now, no re-optimizing; original/raw → run the original; edits → show the revised prompt and wait (run it if told to); unrelated new task → route it per section 1 of ${skillPath}.`;
}

function batchSections(text) {
  const references = [...text.matchAll(/(?:批次(?:编号)?(?:\s*(?:是|为|[:：#]))?\s*|\bbatch(?:\s+id)?(?:\s*[:#])?\s*)`?([0-9]+)`?/gi)];
  const sections = new Map();
  for (const [index, reference] of references.entries()) {
    const id = reference[1];
    const part = text.slice(index === 0 ? 0 : reference.index, references[index + 1]?.index);
    sections.set(id, (sections.get(id) || '') + '\n' + part);
  }
  return sections.size > 1 ? [...sections.values()] : [text];
}

// A status can be the condition or object of a rule. Keep independent findings in the same reply.
function filterFailureMention(status, offset, text) {
  const boundary = /[，,。；;！？!?\n]|但是?|然而|\bbut\b/i;
  const before = text.slice(Math.max(0, offset - 48), offset).split(boundary).at(-1);
  const after = text.slice(offset + status.length, offset + status.length + 32).split(boundary, 1)[0];
  const conditional = /如果|假如|一旦|只要|若|\b(?:if|when|unless)\b/i.test(before) || /^(?:时|则|才会|就会)/.test(after);
  const capability = /(?:支持|用于|能够|可以|负责)(?:自动)?(?:识别|检测|处理|判断|捕获|拦截)/.test(before) ||
    /(?:可|能|会)(?:以|够)?(?:自动)?(?:触发|识别|检测|提醒|拦截)/.test(after);
  return conditional || capability ? ' ' : status;
}

function verificationProse(text) {
  // A quoted phrase can be a live status value, or just wording discussed in the report.
  const quoted = /“[^“”\n]*”|「[^「」\n]*」|‘[^‘’\n]*’|"[^"\n]*"|\x60[^\x60\n]*\x60|'[^'\n]*'/g;
  return text.replace(/^[ \t]*>.*$/gm, '')
    .replace(/按(?:要求|约定)未(?:验证|实测)/g, ' ')
    .replace(/(?:原|历史|以往)(?:验收|测试|检查)?的?\s*\d+\s*(?:条|项|个)失败(?:记录|样本|案例)/g, ' ')
    .replace(/失败|未通过|未出结论|超时|\b(?:failed|failures?)\b/gi, filterFailureMention)
    .replace(/^[ \t]*\|[^|\n]*\|(?=[ \t]*(?:\*\*)?已(?:修复|解决|通过|关闭))/gm, '|')
    .replace(quoted, (value, offset, line) => {
      const before = line.slice(Math.max(0, offset - 32), offset);
      return /(?:状态|结果|显示|目前|当前|仍|status)\s*(?:为|是|is|[:：])?\s*$/i.test(before) ? value : ' ';
    })
    .replace(/(?:此前|之前|前次|上次|上轮|上一轮|原先|当时|修复前|曾经|历史问题[:：]|旧版报告|旧报告|\bpreviously\b)[^，,。；;！？|\n.]*?(?=但|仍|目前|当前|现在|本轮|这次|[，,。；;！？|\n.]|$)/gi, ' ');
}

const FAILED_CHECK_RE = /(?<![\d.])[1-9]\d*\s*(?:(?:项|条|个|例)(?:测试|用例|检查)?\s*(?:未通过|失败)|(?:tests?\s+|checks?\s+)?fail(?:ed|ures?)?\b)/i;

// Findings guide the suggestion's focus. Every settled reply gets one.
function hasFinding(prose) {
  const impact = /(?:仍然?|依然|还)(?:存在|有)(?:此|该|这个|同样的?|相同的?|原来的?)?(?:问题|故障|错误)|(?:问题|故障|错误)(?:仍然?|依然|还)(?:存在|复现|未解决)|(?:仍然?|依然|还)(?:未生效|在?(?:运行|使用|用)(?:的是|着)?旧版)|\b(?:still running (?:the |an? )?(?:old|previous) version|(?:issue|problem|bug) (?:persists|remains))\b/gi;
  const review = /(?:审查|验收|测试)(?:结果|结论|任务|状态|环节|子代理)?[\s:：]*(?:仍|尚|仍然|已|暂)?(?:超时|未出结论|未通过|失败)/;
  const recurring = /(?:仍然?|还|持续|反复)(?:是|会|易|容易|可能)?(?:不够稳定|不稳定|拒收|出错|丢失|漏掉?|遗漏|误判|超时|失败|未通过)|\bstill (?:fails?|unstable|missing)\b/i;
  const unknown = /(?:根因|失败点|影响范围)(?:仍|尚)?(?:未知|不明|未查明)|\broot cause (?:is )?unknown\b/i;
  // A verification label elsewhere in the report does not make a caveat mandatory.
  const blocker = /(?:发布|上线|交付)(?:条件未满足|前.{0,18}(?:必须|仍需))|(?:仍需|必须)[^，。；\n]{0,24}(?:核查|验证|验收|确认)|(?:但|仍|关键|(?<!非)必要)[^，。；\n]{0,24}未验证|未完成(?:验证|验收)|仍待验证|(?:待验证|Remaining)[:：].{0,60}(?:阻塞中|必须|\brequired\b)|\b(?:required before release|release (?:is )?blocked)\b/i;
  // A later successful retest supersedes earlier failures, not findings reported after it.
  const resolved = /(?:本轮|本次|当前|现在|复测|重测|最终|现)(?:已)?(?:全部|均)?(?:通过|解决|修复)|(?:修正|纠正|重试|修复)后[^，,。；\n]{0,24}?(?:均|都|全部|已)(?:成功|通过)|\b(?:now resolved|all tests pass)\b/i;
  const lines = prose.replace(/\*\*/g, '').replace(/\r?\n[ \t]*(?=(?:复测|重测)(?:已)?(?:全部|均)?通过)/g, '');
  return lines.split('\n').some(line => {
    const current = line.split(resolved).at(-1)
      .replace(/(?<!\d)(?:0|零)(?:\s*(?:项|条|个|例))?(?:\s*(?:测试|验收|审查|检查|用例))?\s*(?:失败|未通过)/g, '');
    const activeImpact = [...current.matchAll(impact)].some(m => filterFailureMention(m[0], m.index, current) !== ' ');
    return activeImpact || blocker.test(current) || FAILED_CHECK_RE.test(current) || review.test(current) || recurring.test(current) || unknown.test(current) ||
      current.split(/[。；]/).some(s => /(?:尚缺|仍缺|还缺)/.test(s) && /证据|回执|日志/.test(s));
  });
}

// Blank lines and CRLF are presentation details. A generic section heading is not a suggestion.
function hasSuggestion(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  return lines.some((line, i) => {
    const heading = line.replace(/^#{1,6}\s+/, '');
    const match = heading.match(/^\*\*(.+?)\*\*(.*)$/) ||
      heading.match(/^(下一步(?:建议|提示词|可用指令)?|next step|复制发送|copy and send)\s*[:：](.*)$/i);
    if (!match) return false;
    const [, label, rest] = match;
    const value = rest.replace(/^\s*[:：]\s*/, '').trim() || lines[i + 1] || '';
    if (/^(?:#{1,6}\s|\*\*.+\*\*[:：]?$)/.test(value)) return false;
    const prompt = value.replace(/^>\s*/, '').replace(/\*\*/g, '').trim();
    if (!/[\p{L}\p{N}]/u.test(prompt) || /^(?:(?:暂?无|没有)(?:任何)?(?:下一步|后续)?(?:建议|操作|行动)?|无需操作|none|n\/a|no (?:suggestions?|next steps?))[。.！!]*$/i.test(prompt)) return false;
    if (/^(?:下一步|建议下一步|next (?:step|prompt)\b|suggested next\b)|复制发送|直接发我|然后发我|copy and send/i.test(label)) return true;
    if (lines[i - 1] !== '---') return false;
    if (/^(?:建议|请|先|试试|try |first |please )/i.test(label)) return true;
    // Other localized labels use the final divider + label + paragraph shape.
    return i === lines.length - 2 && !rest.trim() &&
      !/(?:结论|验证|结果|总结|摘要|说明|限制|风险|注意事项|改进点|进展|状态|备注|报告|概况|分析|变更|发现|证据|\b(?:risks?|limitations?|verification|notes?|results?|summary|conclusion|status|tests?|findings)\b)[:：]?$/i.test(label);
  });
}

function hasValidSuggestion(reply) {
  const text = stripCodeFences(reply);
  if (!text || /^(?:SKIP|REWRITE)$/.test(text) || looksLikeOptimizedPrompt(text) || /^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(text)) return false;
  return hasSuggestion(text);
}

const PLUGIN_FOOTER_HEAD_RE = /^(?:[-*]\s+)?(?:\*\*)?(?:Ponytail(?:\s*(?:说明|备注|note|notes|summary))?|Lmemory\s*(?:近期)?对话沉淀(?:提示|更新))(?:\*\*)?\s*[:：]/i;

function stripTrailingPluginFooters(text) {
  const lines = text.split(/\r?\n/);
  let end = lines.length;
  while (end > 0) {
    while (end > 0 && !lines[end - 1].trim()) end--;
    if (end <= 1) break;
    let blockStart = end - 1;
    while (blockStart > 1 && /^[-*]\s+/.test(lines[blockStart].trim()) && !PLUGIN_FOOTER_HEAD_RE.test(lines[blockStart].trim())) {
      blockStart--;
    }
    if (PLUGIN_FOOTER_HEAD_RE.test(lines[blockStart].trim())) {
      end = blockStart;
      continue;
    }
    break;
  }
  if (end < lines.length) {
    while (end > 1 && (!lines[end - 1].trim() || /^---+$/.test(lines[end - 1].trim()))) end--;
  }
  return lines.slice(0, end).join('\n').trim();
}

function nextReason(reply) {
  const text = stripCodeFences(reply);
  if (!text || /^(?:SKIP|REWRITE)$/.test(text) || looksLikeOptimizedPrompt(text) || /^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(text)) return;
  if (hasSuggestion(text)) return;
  const body = stripTrailingPluginFooters(text);
  if (/[?？](?:\*\*)?$/.test(body)) return;

  const userGate = /(?:需要|请)(?:你)?先(?:登录|付款|验证身份)|未(?:登录|付款)[，, ]*(?:无法|不能)|(?:登录|付款|验证身份)后才能|\b(?:not (?:signed|logged) in[, ]+(?:cannot|can['’]t|unable to) continue|(?:must|need to) (?:sign in|log in|pay)|(?:sign in|log in|pay) to continue)\b/i;
  if (userGate.test(text) || /(?:等待|请(?:你)?(?:先)?)确认是否(?:授权|同意|允许)|(?:等待|需要|请先)(?:输入)?(?:验证码|扫码登录|双重验证)|\b(?:awaiting|blocked by|complete|solve|enter|requires?)\s+(?:a |the )?(?:captcha|2fa)\b|\b(?:captcha|2fa)\s+(?:is )?required\b/i.test(text)) return;
  const knownInputs = /\b[1-9]\d{0,8}\s*(?:个|条|项|份)\s*(?:提示词|抓取明细|记录|输入|样本)|\b[1-9]\d{0,8}\s+(?:source\s+)?(?:prompts|records|rows|inputs|samples)\b/i;
  const emptyResult = /(?:显示|返回|结果为)\s*[「“"'\x60]?(?:暂无数据|无数据|无结果|空列表)|(?:shows?|returns?)\s+(?:an?\s+empty\s+(?:list|state)|no\s+(?:data|results))/i;
  const explainedResult = /已(?:经)?[^。！？\n]{0,28}逐(?:条|项|个)(?:核对|确认|排除)|(?:空结果|空态|无数据|暂无数据)\s*符合预期|(?:均|都|全部)\s*(?:已)?(?:被(?:过滤|排除)|已推荐|有提及)|\b(?:all items (?:were )?(?:checked|reconciled|filtered out|excluded)|empty (?:result|state) (?:is |was )?expected)\b/i;
  const missingExplanation = batchSections(text).some((part) =>
    knownInputs.test(part) && emptyResult.test(part) && !explainedResult.test(part)
  );
  const pendingCheck = /(?:未做|还没做|尚未完成)[^。；\n]{0,30}(?:验收|回归测试|审查)|(?:不能|无法)区分[^。\n]{1,160}。[^\n]{0,35}(?:建议|需要)[^。\n]{0,40}(?:核对|确认)|\b(?:not yet|still need(?:s)? to) (?:verify|validate|run (?:the )?(?:tests|review))\b/i;
  const openStep = /(?:还没|未|仍待|尚待|有待)(?:完成)?(?:证明|证实|验证|实测|在(?:浏览器|真机)实操)|\b(?:remains? unverified|not (?:yet )?(?:verified|tested))\b/i;
  const prose = verificationProse(text);
  // A request to choose can be inline or precede a list and closing notes.
  const choice = /(?:^|[，,。！？!?])[ \t]*(?:#{1,6}[ \t]*)?(?:(?:再|请[你您]?[先再]?)?确认[你您]的选择|请[你您]?[先再]?(?:选择|确认是否)|待[你您]确认(?:的|[两三四五六七八九十\d]+[项个条]|$|[：:])|please (?:choose|select|confirm whether)\b|confirm your choice\b)/im;
  if (choice.test(prose.replace(/\*\*/g, ''))) return;
  // Empty handoff labels should not take priority over using the result.
  const labels = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*|\x60)?(?:待回传|待办|待核对)(?:\*\*|\x60)?[ \t]*[:：](?:\*\*|\x60)?[ \t]*(?:\r?\n[ \t]*)?(.*)$/gim;
  const handoff = [...text.matchAll(labels)].some(([, value]) => !/^(?:无|暂无|没有|none|n\/a)?[。.]*$/i.test(value.trim()));
  const complete = /已(?:经|按[^。；\n]{1,8})?(?:完成|通过|核对|确认|启用|交付|更新|同步|覆盖|发布|提交|修复|移除)|(?:均|全部|都|已)(?:通过|成功|达标|符合要求)|(?:验收|测试|核对|复测|执行|操作|同步)(?:通过|成功)|\b(?:completed|delivered|all (?:tests|checks) pass(?:ed)?)\b/i;
  const pending = handoff || (openStep.test(prose) && !complete.test(prose)) || pendingCheck.test(prose);
  const openIssue = missingExplanation || pending || hasFinding(prose);

  return [
    '[PROMPT-OPTIMIZER NEXT-STEP CHECK]',
    'Wait until all work and hooks have settled. Reconcile the preceding reply with the latest user decisions and verified results in the conversation.',
    'Respect strict formats and pending decisions. Skip a valid suggestion already given. Otherwise append exactly one suggestion, even after success, Q&A or chat.',
    'Choose one outcome by benefit, risk and cost. If done, suggest a concrete use of the result or a natural continuation. Never reopen resolved work.',
    openIssue && 'Prioritize any remaining gap in the latest evidence. Check whether a passing build reflects the running version.',
    "Use ---, bold localized Next step (include any prerequisite user action), a blank line and one copy-ready paragraph in the user's language. Chinese soft targets range from 10–30 characters for simple tasks to 30–80 for routine and 80–150 for complex tasks.",
    'Give one action with a stopping point. Preserve coupled conditions or entry points. For a handoff name the exact input, environment and evidence to return. Use explicit IDs only. A count cannot identify an item.',
    'Never assume approval to write, restart, spend or publish. Respect exclusions and uncertainty.',
    FAILED_CHECK_RE.test(prose) && 'Check whether the reported failure still affects the requested outcome under the original conditions. If so and an authorized diagnosis remains, give one read-only comparison using existing records. Refer to the differing conditions, not test numbers. Ignore examples and resolved failures.',
    missingExplanation && 'Preserve batch identifiers and counts. Check the inputs item by item, including capture and recommendation status for captured prompts.',
    'Draft only the missing footer unless the client requires the full answer. No tools, repeat checks or unverified claims.',
  ].filter(Boolean).join('\n');
}

module.exports = {
  BYPASS_PREFIX_RE, CONTROL_CMD_RE, isControlCommand, isConfigArg, parseReframeArg, atomicWrite, readModeFile, writeConfig, maybePruneStateDir,
  OMIT_NEXT_RE, shouldOmitNext, isSkillMetaRequest, isOptimizeOnly, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction,
  nextStepInstruction, composeInstruction, pendingReplyInstruction, nextReason, hasValidSuggestion,
};
