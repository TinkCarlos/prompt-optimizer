'use strict';

const OMIT_NEXT_RE = /(?:不要|不用|无需|不必|禁止)(?:再)?(?:给出?|提供|附上?|添加|写|输出)\s*(?:任何\s*)?(?:下一步|后续)(?:的)?(?:建议|指令|提示词)|\b(?:no|omit|skip|(?:do not|don['’]t) (?:add|include|give|provide))\s+(?:any\s+)?(?:next[ -]step|follow[ -]up)(?:\s+(?:suggestions?|prompts?))?\b/i;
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
  // A menu wrapper may precede the user's own command, including raw: or a settings change.
  return String(text || '').trim()
    .replace(/^\/plan\s+(?=(?:<skill-bridge>|[/@$]prompt-optimizer\b|(?:raw|原文|直接)[:：]))/i, '')
    .replace(/^<skill-bridge>[\s\S]*?<\/skill-bridge>\s*/i, '');
}

function gateInstruction(isExplicit, skillPath, optimizeOnly = false, isFollowUp = false) {
  const format = optimizeOnly ? ' Output only the optimized prompt as plain text: no heading, blockquote, confirmation line, or next-step suggestion.' : '';
  if (isExplicit) {
    return `[PROMPT-OPTIMIZER EXPLICIT]\nSkip the REWRITE/SKIP routing. Read ${skillPath} sections 2–3.${format || ' Show only the localized heading, blockquote and approval question. Wait.'} Do not execute the task or modify files.`;
  }
  const lead = isFollowUp
    ? 'NEW USER TURN (follow-up): for new goals, prior context does not make a vague follow-up concrete. '
    : '';
  return [
    '[PROMPT-OPTIMIZER ROUTER]',
    `${lead}Before any tool decide (section 1 of ${skillPath}). SKIP approvals, plan selections, chat, simple Q&A and clear/pasted tasks. If exactly one blocking gap → ask that one question. REWRITE vague/mixed asks, symptoms or broad quality asks. Read §§2–3: map to accurate practitioner terms and trade shorthand, keep intent/constraints, omit guesses. Only localized ### Optimized Prompt, > concise prompt and approval question. Wait.`,
  ].join('\n');
}

function nextStepInstruction(skillPath) {
  return `[PROMPT-OPTIMIZER NEXT-STEP]\nIn the settled final reply (section 5 of ${skillPath}), predict the user's next request from goal and result. Clear gain only: ---, **label**, blank line, one short prompt. Never on rewrite, pending choice or duplicate. Draft only, no tools.`;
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
  const references = [...text.matchAll(/(?:批次(?:编号)?\s*(?:是|为|[:：#])?\s*|\bbatch(?:\s+id)?\s*[:#]?\s*)`?([0-9]+)`?/gi)];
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
  const quoted = /“[^”\n]*”|「[^」\n]*」|‘[^’\n]*’|"[^"\n]*"|\x60[^\x60\n]*\x60|'[^'\n]*'/g;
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

// These signals request a value check. Only the model sees the user's goal and the final receipts.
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
      .replace(/(?<!\d)(?:0|零)\s*(?:项|条|个|例)?\s*(?:测试|验收|审查|检查|用例)?\s*(?:失败|未通过)/g, '');
    const activeImpact = [...current.matchAll(impact)].some(m => filterFailureMention(m[0], m.index, current) !== ' ');
    return activeImpact || blocker.test(current) || FAILED_CHECK_RE.test(current) || review.test(current) || recurring.test(current) || unknown.test(current) ||
      current.split(/[。；]/).some(s => /(?:尚缺|仍缺|还缺)/.test(s) && /证据|回执|日志/.test(s));
  });
}

function nextReason(reply) {
  const text = stripCodeFences(reply);
  if (!text || looksLikeOptimizedPrompt(text) || /^(?:\{|\[(?![^\n]*\]\())/.test(text) || /[?？](?:\*\*)?$/.test(text)) return;
  if (/(?:^|\n)---\s*\n\s*\*\*[^\n]+\*\*/.test(text)) return;
  const labeledFooter = /^(?:#{1,6} +)?(?:\*\*(?:(?:下一步(?:建议|提示词)?|next step)(?=[\s：:（(—-]|\*\*)|[^\n]*(?:复制发送|直接发|然后发我|copy and send))[^\n]*\*\*[^\n]*|(?:下一步|next step|复制发送|copy and send)[ \t]*[：:])\n(?:[ \t]*\n)*\S/im;
  const inlineFooter = /^(?:\*\*)?(?:下一步(?:建议|提示词)?|next step)(?:[：:](?:\*\*)?|\*\*[：:])[ \t]*\S/im;
  if (labeledFooter.test(text) || inlineFooter.test(text)) return;

  const userGate = /(?:需要|请)(?:你)?先(?:登录|付款|验证身份)|未(?:登录|付款)|(?:登录|付款|验证身份)后才能|\b(?:(?:must|need to) (?:sign in|log in|pay)|not (?:signed|logged) in|(?:sign in|log in|pay) to continue)\b/i;
  if (userGate.test(text) || /(?:等待|请(?:你)?(?:先)?)确认是否(?:授权|同意|允许)|(?:等待|需要|请先)(?:输入)?(?:验证码|扫码登录|双重验证)|\b(?:awaiting|blocked by|complete|solve|enter|requires?)\s+(?:a |the )?(?:captcha|2fa)\b|\b(?:captcha|2fa)\s+(?:is )?required\b/i.test(text)) return;
  const knownInputs = /\b[1-9]\d{0,8}\s*(?:个|条|项|份)\s*(?:提示词|抓取明细|记录|输入|样本)|\b[1-9]\d{0,8}\s+(?:source\s+)?(?:prompts|records|rows|inputs|samples)\b/i;
  const emptyResult = /(?:显示|返回|结果为)\s*[「“"'\x60]?(?:暂无数据|无数据|无结果|空列表)|(?:shows?|returns?)\s+(?:an?\s+empty\s+(?:list|state)|no\s+(?:data|results))/i;
  const explainedResult = /已(?:经)?[^。！？\n]{0,28}逐(?:条|项|个)(?:核对|确认|排除)|(?:空结果|空态|无数据|暂无数据)\s*符合预期|(?:均|都|全部)\s*(?:已)?(?:被(?:过滤|排除)|已推荐|有提及)|\b(?:all items (?:were )?(?:checked|reconciled|filtered out|excluded)|empty (?:result|state) (?:is |was )?expected)\b/i;
  const missingExplanation = batchSections(text).some((part) =>
    knownInputs.test(part) && emptyResult.test(part) && !explainedResult.test(part)
  );
  const pendingCheck = /(?:未做|还没做|尚未完成)[^。；\n]{0,30}(?:验收|回归测试|审查)|(?:不能|无法)区分[^。\n]+。[^\n]{0,35}(?:建议|需要)[^。\n]{0,40}(?:核对|确认)|\b(?:not yet|still need(?:s)? to) (?:verify|validate|run (?:the )?(?:tests|review))\b/i;
  const openStep = /(?:还没|未|仍待|尚待|有待)(?:完成)?(?:证明|证实|验证|实测|在(?:浏览器|真机)实操)|\b(?:remains? unverified|not (?:yet )?(?:verified|tested))\b/i;
  const prose = verificationProse(text);
  // A request to choose can precede a list and closing notes.
  const choice = /(?:^|[，,。！？!?])[ \t]*(?:(?:再|请[你您]?[先再]?)?确认[你您]的选择|请[你您]?先?选择|please (?:choose|select)(?: one)?|confirm your choice)[：:][ \t]*\r?\n\s*(?:[-*]|\d+[.)、]|[A-Z][.)、])/im;
  if (choice.test(prose.replace(/\*\*/g, ''))) return;
  // Only an actual handoff warrants a retry on the strength of its label alone.
  const labels = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*|\x60)?(?:待回传|待办|待核对)(?:\*\*|\x60)?[ \t]*[:：](?:\*\*|\x60)?[ \t]*(?:\r?\n[ \t]*)?(.*)$/gim;
  const handoff = [...text.matchAll(labels)].some(([, value]) => !/^(?:无|暂无|没有|none|n\/a)?[。.]*$/i.test(value.trim()));
  const complete = /已(?:经|按[^。；\n]{1,8})?(?:完成|通过|核对|确认|启用|交付|更新|同步|覆盖|发布|提交|修复|移除)|(?:均|全部|都|已)(?:通过|成功|达标|符合要求)|(?:验收|测试|核对|复测|执行|操作|同步)(?:通过|成功)|\b(?:completed|delivered|all (?:tests|checks) pass(?:ed)?)\b/i;
  const pending = handoff || (openStep.test(prose) && !complete.test(prose)) || pendingCheck.test(prose);
  if (!missingExplanation && !pending && !hasFinding(prose)) return;

  return [
    '[PROMPT-OPTIMIZER NEXT-STEP CHECK]',
    'One text-only fallback for this turn. If other work continues, finish it first and reassess in the settled final reply. Never request another check.',
    'Wait until all work and hooks have settled. Reconcile the preceding reply with the latest user decisions and verified results in the conversation. Even after success or Q&A, choose one outcome tied to the original goal only if the benefit clearly outweighs time, quota and risk. If no action clearly earns its cost, emit no footer.',
    'Stay silent for an open choice, confirmation, existing suggestion, login or payment gate, mere caveat, speculation or resolved issue. Avoid repeat tests unless new evidence could change a decision.',
    'Predict the next user request from the goal and latest evidence. Prioritize a remaining failure, then one clear next stage. A passing build does not prove the running version works. Preserve the original conditions and target.',
    "Output only one copy-ready prompt in the user's language after ---, a bold localized label (include any prerequisite user action) and a blank line. One plain paragraph. Chinese soft targets: 10–30 characters for a simple follow-up, 30–80 for routine work, 80–150 for complex tasks. Never pad or truncate.",
    'Give one action and a clear stopping point. Let context supply an obvious reason. Keep the core outcome and omit internal steps. Reference existing work briefly. For a handoff, name the exact input, environment and evidence to return only as needed in a fresh chat. Preserve essential coupled conditions or entry points.',
    'Check both label and prompt against the evidence. Bind each fact to its object, version and stage. Distinguish what was requested from what actually changed. Reference the existing artifact instead of restating an uncertain baseline. If the proposed check was already answered, stay silent.',
    'Identify unnamed records by symptom and condition. Use only explicit IDs. A count cannot identify an item or imply its position. Omit incidental counts. Keep required measurements and limits.',
    'Preserve authority. Never assume approval to write, restart, spend, publish or deploy. Respect exclusions. State uncertainty and stop at missing evidence. Use a skill only if it helps.',
    FAILED_CHECK_RE.test(prose) && 'Check whether the reported failure still affects the requested outcome under the original conditions. If so and an authorized diagnosis remains, give one read-only comparison using existing records. Refer to the differing conditions, not test numbers. Ignore examples and resolved failures.',
    missingExplanation && 'Preserve batch identifiers and counts. Check the inputs item by item, including capture and recommendation status for captured prompts.',
    'Draft text only. Preserve scope and approval boundaries. Do not call tools, repeat work, or claim unverified results.',
  ].filter(Boolean).join('\n');
}

module.exports = { OMIT_NEXT_RE, looksLikeOptimizedPrompt, unwrapHarnessPrompt, gateInstruction, nextStepInstruction, composeInstruction, pendingReplyInstruction, nextReason };
