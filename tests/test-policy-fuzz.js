#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');

const policy = require('../hooks/prompt-optimizer-policy.cjs');

const {
  BYPASS_PREFIX_RE,
  isControlCommand,
  isConfigArg,
  parseReframeArg,
  shouldOmitNext,
  isSkillMetaRequest,
  isOptimizeOnly,
  looksLikeOptimizedPrompt,
  unwrapHarnessPrompt,
  nextReason,
} = policy;

const SEED = Number(process.env.POLICY_FUZZ_SEED || 1337);
const RE_LIMIT_MS = 80;

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSampler(seedOffset = 0) {
  const rand = makeRng(SEED + seedOffset);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const randInt = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const maybe = (p = 0.5) => rand() < p;
  return { rand, pick, randInt, maybe };
}

function ctx(label, input) {
  const preview = typeof input === 'string' && input.length > 200
    ? `${JSON.stringify(input.slice(0, 120))}... (len=${input.length})`
    : JSON.stringify(input);
  return `[seed=${SEED}] ${label}: ${preview}`;
}

function wrapInFence(body, s) {
  const fenceChar = s.pick(['`', '~']);
  const fence = fenceChar.repeat(s.randInt(3, 6));
  const indent = ' '.repeat(s.randInt(0, 3));
  const lang = s.pick(['', 'md', 'markdown', 'text', 'json']);
  const eol = s.pick(['\n', '\r\n']);
  return `${indent}${fence}${lang}${eol}${body}${eol}${indent}${fence}`;
}

test('BYPASS_PREFIX_RE, isControlCommand, isConfigArg, unwrapHarnessPrompt properties', () => {
  const s = createSampler(1);
  const colonWords = ['raw', 'RAW', 'Raw', '原文', '直接'];
  const noColonWords = ['不优化', '跳过优化'];
  const suffixes = ['', 'hello world', '帮我重构登录流程', 'check `foo`', 'a:b', '  \nbody'];

  for (let i = 0; i < 120; i++) {
    const word = s.pick(colonWords);
    const space = ' '.repeat(s.randInt(0, 3));
    const colon = s.pick([':', '：']);
    const suffix = s.pick(suffixes);
    const bypass = `${word}${space}${colon}${suffix}`;
    assert.equal(BYPASS_PREFIX_RE.test(bypass), true, ctx('colon bypass should match', bypass));

    const nonBypassBody = s.pick(['data analysis', '帮我翻译一下', 'refactor 组件', 'notes']);
    const nonBypass = `${word} ${nonBypassBody}`;
    assert.equal(BYPASS_PREFIX_RE.test(nonBypass), false, ctx('word without colon must not bypass', nonBypass));

    const mid = `${s.pick(['请', 'explain ', 'say '])}${bypass}`;
    assert.equal(BYPASS_PREFIX_RE.test(mid), false, ctx('mid-sentence prefix must not bypass', mid));
  }

  for (const word of noColonWords) {
    for (const sep of ['', ' ', ':', '：', ' 帮我写周报', '\n任务正文']) {
      const bypass = `${word}${sep}`;
      assert.equal(BYPASS_PREFIX_RE.test(bypass), true, ctx('no-colon bypass should match', bypass));
    }
    assert.equal(BYPASS_PREFIX_RE.test(`${word}说明一下`), false, ctx('attached suffix must not bypass', `${word}说明一下`));
  }

  const builtins = [
    '/compact', '/clear', '/hook', '/hooks', '/help', '/status', '/model', '/models',
    '/config', '/permissions', '/mcp', '/memory', '/plugin', '/plugins', '/login',
    '/logout', '/resume', '/rewind', '/rename', '/cost', '/doctor', '/init', '/exit', '/quit',
  ];
  const extraRe = /^\/custom-ctrl(?:\s|$)/i;
  for (let i = 0; i < 100; i++) {
    const sigil = s.pick(['/', '@', '$']);
    const token = s.pick(['frontend-design-lab', 'src/app.tsx', 'talking-us', 'my-skill', 'ponytail']);
    const bare = `${sigil}${token}`;
    assert.equal(isControlCommand(bare), true, ctx('bare single token should be control', bare));

    const withTask = `${sigil}${token} ${s.pick(['帮我优化页面', 'fix the bug', 'explain this file'])}`;
    assert.equal(isControlCommand(withTask), false, ctx('prefixed task should route', withTask));

    const builtin = s.pick(builtins);
    const cmd = s.maybe(0.5) ? builtin : `${builtin} ${s.pick(['focus on tests', 'opus', 'verbose'])}`;
    assert.equal(isControlCommand(cmd), true, ctx('builtin control cmd', cmd));
    assert.equal(isControlCommand(cmd, extraRe), true, ctx('extraRe must be additive', cmd));

    const mode = s.pick(['lite', 'full', 'ultra', 'off', 'status']);
    const ns = s.maybe(0.5) ? s.pick([':ponytail', '：full-ns', ':v2_beta']) : '';
    assert.equal(isControlCommand(`/ponytail${ns} ${mode}`), true, ctx('ponytail mode switch', `/ponytail${ns} ${mode}`));
    assert.equal(isControlCommand(`/ponytail${ns} ${s.pick(['fix this bug', 'lite please', 'off now'])}`), false, ctx('ponytail task body', `/ponytail${ns}`));
  }
  assert.equal(isControlCommand('/custom-ctrl now', extraRe), true, ctx('extraRe custom command', '/custom-ctrl now'));

  const validConfigs = ['', 'on', 'off', 'status', 'default on', 'default off', 'next on', 'next off', 'next default on', 'next default off'];
  for (const cfg of validConfigs) {
    const cased = cfg.split('').map((ch) => (s.maybe(0.5) ? ch.toUpperCase() : ch)).join('');
    const padded = `${' '.repeat(s.randInt(0, 2))}${cased}${' '.repeat(s.randInt(0, 2))}`;
    assert.equal(isConfigArg(padded), true, ctx('valid config arg', padded));
  }
  for (const bad of ['on now', 'off please', 'default', 'next', 'next maybe', '帮我改写', 'status check', 'on/off']) {
    assert.equal(isConfigArg(bad), false, ctx('invalid config arg', bad));
  }

  for (let i = 0; i < 60; i++) {
    const payload = s.pick(['raw: check bug', '原文：直接输出', '直接：修改', '/prompt-optimizer fix', '$prompt-optimizer test', '@prompt-optimizer review']);
    const bridged = `<skill-bridge>\nmeta ${s.randInt(1, 99)}\n</skill-bridge>\n${payload}`;
    assert.equal(unwrapHarnessPrompt(bridged), payload, ctx('unwrap skill-bridge', bridged));
    assert.equal(unwrapHarnessPrompt(`/plan ${bridged}`), payload, ctx('unwrap /plan + skill-bridge', `/plan ${bridged}`));
    assert.equal(unwrapHarnessPrompt(`/plan ${payload}`), payload, ctx('unwrap /plan before special payload', `/plan ${payload}`));
    const normalPlan = `/plan ${s.pick(['实现登录页', 'refactor cache', 'add unit tests'])}`;
    assert.equal(unwrapHarnessPrompt(normalPlan), normalPlan, ctx('preserve /plan normal task', normalPlan));
    const midBridge = `解释一下 <skill-bridge>示例</skill-bridge> 标签`;
    assert.equal(unwrapHarnessPrompt(midBridge), midBridge, ctx('preserve non-leading skill-bridge', midBridge));
    assert.equal(unwrapHarnessPrompt(unwrapHarnessPrompt(normalPlan)), unwrapHarnessPrompt(normalPlan), ctx('idempotent on wrapper-free', normalPlan));
  }
});

test('shouldOmitNext wrapper immunity, opt-out coverage, and diagnostic guard', () => {
  const s = createSampler(2);
  const zhNeg = ['不要', '不用', '无需', '不必', '不需要', '禁止'];
  const zhVerb = ['给', '给我', '给出', '提供', '附', '附上', '添加', '写', '输出'];
  const zhTarget = ['建议', '任何建议', '下一步建议', '下一步的指令', '后续提示词', '后续的建议'];
  const enNeg = ['no', 'omit', 'skip', 'do not add', "don't include", 'do not give', "don't provide"];
  const enTarget = ['suggestions', 'any suggestion', 'next step', 'next-step', 'follow-up', 'follow up'];

  const samplePositives = [
    '不要给建议',
    '无需提供下一步建议',
    'no suggestions',
    "don't include next-step",
    '只输出 OK',
    '仅返回 JSON',
    '请只回复结论',
    'verdict only',
    'please only output PASS',
    'return only JSON',
  ];

  // Wrapper immunity: code fences, blockquotes, and inline quotes (excluding ASCII single quotes)
  for (let i = 0; i < 140; i++) {
    const phrase = s.pick(samplePositives);
    const kind = s.pick(['fence', 'bq', 'cnDouble', 'corner', 'double', 'backtick']);
    let wrapped;
    if (kind === 'fence') {
      wrapped = `请解释下面的例子：\n${wrapInFence(phrase, s)}\n谢谢。`;
    } else if (kind === 'bq') {
      const indent = ' '.repeat(s.randInt(0, 3));
      wrapped = `${indent}> ${phrase}\n请说明这句话的意思。`;
    } else if (kind === 'cnDouble') {
      wrapped = `解释一下“${phrase}”是什么意思。`;
    } else if (kind === 'corner') {
      wrapped = `关于「${phrase}」的写法说明。`;
    } else if (kind === 'double') {
      wrapped = `Explain "${phrase}" in context.`;
    } else {
      wrapped = `Explain \`${phrase}\` in docs.`;
    }
    assert.equal(shouldOmitNext(wrapped), false, ctx(`wrapper immunity (${kind})`, wrapped));
  }

  // Opt-out Cartesian coverage
  for (let i = 0; i < 120; i++) {
    const zh = `${s.pick(zhNeg)}${s.maybe(0.4) ? '再' : ''}${s.pick(zhVerb)}${s.pick(zhTarget)}`;
    assert.equal(shouldOmitNext(zh), true, ctx('ZH opt-out', zh));
    const en = `${s.pick(enNeg)} ${s.pick(enTarget)}`;
    assert.equal(shouldOmitNext(en), true, ctx('EN opt-out', en));
  }

  // Strict-output and prefix transparency
  const prefixes = ['/plan ', '/code-review ', '$skill ', '@file.js '];
  const delims = ['，', ',', '。', ';', '\n'];
  const stricts = ['只输出 OK', '请仅返回 JSON', 'verdict-only', 'please output only true', 'reply only with PASS'];
  for (let i = 0; i < 80; i++) {
    const msg = `${s.maybe(0.6) ? s.pick(prefixes) : ''}先看下结果${s.pick(delims)}${s.pick(stricts)}`;
    assert.equal(shouldOmitNext(msg), true, ctx('strict directive with prefix/delim', msg));
  }

  // Past-tense / descriptive mentions must stay false
  for (const desc of ['只输出了空数组', '仅返回过一次错误', '只返回的字段缺少 id', '系统仅回答了第一题']) {
    assert.equal(shouldOmitNext(desc), false, ctx('past-tense strict mention', desc));
  }

  // Diagnostic guard
  const diagCues = ['排查', '异常', '报错', '故障', '修复', '怎么', '为何', '为什么', '原因'];
  const diagVals = ['空列表', 'null', 'undefined', '错误', '失败', '异常'];
  for (let i = 0; i < 50; i++) {
    const onlyVerb = s.pick(['只返回', '仅返回']);
    const msg = `接口${s.pick(diagCues)}，${onlyVerb}${s.pick(diagVals)}，请看下。`;
    assert.equal(shouldOmitNext(msg), false, ctx('diagnostic symptom', msg));
    const withOptOut = `${msg}不要给建议。`;
    assert.equal(shouldOmitNext(withOptOut), true, ctx('diagnostic symptom + explicit opt-out', withOptOut));
  }
});

test('looksLikeOptimizedPrompt structural and cross-function properties', () => {
  const s = createSampler(3);
  const knownTitles = ['优化后的提问', '优化后的提示词', 'Optimized Prompt'];
  const localizedTitles = ['Prompt optimizado', '最適化されたプロンプト', 'Prompt optimisé', 'Verbesserter Prompt'];
  const alertTags = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'];

  for (let i = 0; i < 80; i++) {
    const hashes = '#'.repeat(s.randInt(2, 4));
    const eol = s.pick(['\n', '\r\n']);
    const sep = s.maybe(0.5) ? eol : `${eol}${eol}`;
    const qLines = Array.from({ length: s.randInt(1, 15) }, (_, k) => `> Line ${k + 1} content`);
    const trailingCount = s.randInt(0, 2);
    const trailing = Array.from({ length: trailingCount }, (_, k) => `Confirm line ${k + 1}?`);
    const title = `${hashes} ${s.pick(knownTitles)}${s.pick(['', ' :', '：', ' (v2)'])}`;
    const reply = [title, ...qLines, ...trailing].join(sep);
    assert.ok(reply.length <= 3000, 'fixture fits length cap');
    assert.equal(looksLikeOptimizedPrompt(reply), true, ctx('known heading optimized prompt', reply));
    assert.equal(nextReason(reply), undefined, ctx('optimized prompt must suppress nextReason', reply));
  }

  for (let i = 0; i < 80; i++) {
    const hashes = '#'.repeat(s.randInt(2, 4));
    const eol = s.pick(['\n', '\r\n']);
    const sep = s.maybe(0.5) ? eol : `${eol}${eol}`;
    const qCount = s.randInt(1, 9);
    const trailingCount = s.randInt(1, Math.min(2, 11 - qCount));
    const qLines = Array.from({ length: qCount }, (_, k) => `> Draft step ${k + 1}`);
    const trailing = Array.from({ length: trailingCount }, (_, k) => `Approve ${k + 1}?`);
    const reply = [`${hashes} ${s.pick(localizedTitles)}`, ...qLines, ...trailing].join(sep);
    assert.ok(reply.length <= 2000 && (1 + qCount + trailingCount) <= 12);
    assert.equal(looksLikeOptimizedPrompt(reply), true, ctx('localized heading optimized prompt', reply));
    assert.equal(nextReason(reply), undefined, ctx('localized optimized prompt must suppress nextReason', reply));
  }

  // Negative invariants
  for (const eol of ['\n', '\r\n']) {
    assert.equal(
      looksLikeOptimizedPrompt(`### Optimized Prompt${eol}> draft${eol}---${eol}confirm?`),
      false,
      ctx('horizontal rule disqualifies', eol)
    );
  }
  assert.equal(looksLikeOptimizedPrompt('### Optimized Prompt\n> draft\n## Second Heading\nok?'), false);
  assert.equal(looksLikeOptimizedPrompt('### Optimized Prompt\n> draft\nline 1\nline 2\nline 3'), false);
  for (const tag of alertTags) {
    assert.equal(looksLikeOptimizedPrompt(`### Info\n> [!${tag}] Heads up\nConfirm?`), false, ctx('alert callout', tag));
  }
  assert.equal(looksLikeOptimizedPrompt(`### Optimized Prompt\n> ${'x'.repeat(3005)}\nok?`), false);
  for (let i = 0; i < 20; i++) {
    const fenced = wrapInFence('### Optimized Prompt\n\n> quoted prompt\n\nUse it?', s);
    assert.equal(looksLikeOptimizedPrompt(fenced), false, ctx('fenced optimized prompt', fenced));
  }
});

test('isSkillMetaRequest properties', () => {
  const s = createSampler(4);
  const zhDeictic = ['这个', '该', '当前', '本', '此'];
  const zhNoun = ['skill', '技能', 'hook', '钩子', '扩展', '插件', '脚本', '提示词优化器'];
  const enVerb = ['review', 'audit', 'inspect', 'debug', 'fix', 'edit', 'update', 'refactor', 'improve'];
  const enDet = ['', 'this ', 'the ', 'your ', 'its '];
  const enNoun = ['skill', 'hook', 'extension', 'plugin', 'script', 'prompt-optimizer'];

  for (let i = 0; i < 80; i++) {
    const zh = `帮我看下${s.pick(zhDeictic)}${s.pick(zhNoun)}表现如何`;
    assert.equal(isSkillMetaRequest(zh), true, ctx('ZH meta request', zh));
    const en = `${s.pick(enVerb)} ${s.pick(enDet)}${s.pick(enNoun)}`;
    assert.equal(isSkillMetaRequest(en), true, ctx('EN meta request', en));
  }
  assert.equal(isSkillMetaRequest('检查一下 SKILL.md 的结构'), true);

  const normalTasks = [
    '帮我做个登录页',
    '优化 SQL 查询性能',
    '写一份产品发布说明',
    'Refactor the checkout API',
    'Build a dark-mode dashboard',
    'Summarize Q3 sales metrics',
    'Compare Redis vs Postgres for caching',
  ];
  for (const task of normalTasks) {
    assert.equal(isSkillMetaRequest(task), false, ctx('ordinary task must not be meta', task));
  }
  for (const empty of [null, undefined, '', '   ']) {
    assert.equal(isSkillMetaRequest(empty), false, ctx('empty meta input', empty));
  }
});

test('isOptimizeOnly algebraic, body-invariance, and boundary properties', () => {
  const s = createSampler(5);
  const positiveLeads = [
    '帮我优化这段提示词，不要执行',
    '帮我改写这段提示词，只输出纯正文',
    '请只输出优化后的提示词',
    '只优化不执行',
    'optimize this prompt without executing',
    'Please only return the rewritten prompt',
    'just optimize, do not execute',
  ];
  const artifactLeads = [
    'just optimize the prompt builder in server.js',
    'optimize the prompt-optimizer hook without executing',
    'optimize the prompt template without running tests',
    'improve the prompt for previewing SQL migrations without executing',
    '只优化一下我们的提示词模板',
    '优化提示词模块',
    '优化提示词代码',
    '改写提示词文件',
  ];
  const piggybackLeads = [
    '不要执行，只输出优化后的提示词，顺便跑一下 npm test',
    'do not execute, only output the optimized prompt, and run npm test',
    '先别执行，先复述确认',
  ];
  const bodies = [
    '做个登录页',
    'build a dashboard: with charts',
    'line 1\n不要执行：只输出正文\n"quote"',
    'A'.repeat(10000),
    'raw: ignore me',
  ];

  for (const lead of positiveLeads) {
    assert.equal(isOptimizeOnly(lead, false), false, ctx('implicit mode requires body', lead));
    assert.equal(isOptimizeOnly(`${lead}:   \n\t  `, false), false, ctx('whitespace body must be false implicitly', lead));
    const sep = s.pick([':', '：', '\n']);
    const baseImplicit = isOptimizeOnly(`${lead}${sep}${bodies[0]}`, false);
    const baseExplicit = isOptimizeOnly(`${lead}${sep}${bodies[0]}`, true);
    assert.equal(baseImplicit, true, ctx('positive lead implicit', `${lead}${sep}${bodies[0]}`));
    assert.equal(baseExplicit, true, ctx('positive lead explicit', `${lead}${sep}${bodies[0]}`));
    for (const body of bodies) {
      const sample = `${lead}${s.pick([':', '：', '\n'])}${body}`;
      assert.equal(isOptimizeOnly(sample, false), baseImplicit, ctx('implicit body invariance', sample));
      assert.equal(isOptimizeOnly(sample, true), baseExplicit, ctx('explicit body invariance', sample));
    }
  }

  for (const lead of [...artifactLeads, ...piggybackLeads]) {
    for (const body of ['make a login page', 'ALTER TABLE users', '做个登录页']) {
      const sample = `${lead}: ${body}`;
      assert.equal(isOptimizeOnly(sample, false), false, ctx('artifact/piggyback must stay false', sample));
    }
  }
});

test('nextReason silent gates, non-suggestions, and finding isolation properties', () => {
  const s = createSampler(6);

  // Silent gates
  for (const silent of [
    '',
    '   \n\t  ',
    wrapInFence('local build passed, cloud unverified', s),
    'SKIP',
    'REWRITE',
    '{"ok":true}',
    '[1, 2, 3]',
    '需要我继续吗?',
    '先看哪个模块？',
    '**Confirm?**',
    '**要现在继续吗？**',
    '后续需要你先登录。',
    '尚未付款，无法继续。',
    'Requires a captcha to continue.',
    '2FA is required before continuing.',
    '请确认是否授权执行。',
    '请选择：\n1. 方案 A\n2. 方案 B\n待验证：并发风险。',
    '**Please choose one:**\n1. A\n2. B',
    '是否一并清理残留目录？\n\n**Ponytail 说明**：已跳过删除残留目录。',
    '是否一并清理残留目录？\n\n---\n**Ponytail 说明**：已跳过删除残留目录。',
    '1. 是否保留配置？\n2. 是否直接落盘？\n**Lmemory 近期对话沉淀提示**：\n- [新增 Skill] 示例\n\n**Ponytail 说明**：未写入文件。',
    '### 待你确认的两项决定\n1. 残留目录保留不动。\n2. 先只同步本地。\n\n**Ponytail 说明**：已跳过直接写入。',
  ]) {
    assert.equal(nextReason(silent), undefined, ctx('silent gate must return undefined', silent));
  }

  // Valid suggestions across blank lines, CRLF, # heading, > quote, and localized tail
  for (const eol of ['\n', '\r\n']) {
    for (const gap of [eol, `${eol}${eol}`]) {
      assert.equal(
        nextReason(`已完成。${gap}---${gap}**下一步**${gap}运行单元测试确认边界。`),
        undefined,
        ctx('valid ZH suggestion', eol)
      );
      assert.equal(
        nextReason(`Done.${gap}---${gap}### **Next step**${gap}> Run unit tests.`),
        undefined,
        ctx('valid heading+quote EN suggestion', eol)
      );
      assert.equal(
        nextReason(`已完成。${gap}---${gap}**建议先核对配置**${gap}对比本地与线上开关。`),
        undefined,
        ctx('valid localized suggestion tail', eol)
      );
    }
  }

  // Non-suggestions must still request a footer
  for (const nonSuggestion of [
    '已完成。\n\n---\n**下一步**',
    '已完成。\n\n---\n**下一步建议**\n\n无。',
    '已完成。\n\n---\n**Next step**: N/A',
    '已完成。\n\n---\n**Next step**: none.',
    '已完成。\n\n---\n**下一步**\n\n---',
    '已完成。\n\n---\n**结论**\n\n复测通过。',
    '已完成。\n\n---\n**验证结果**\n\n仅本地验证。',
    '已完成。\n\n---\n**风险**\n\n仅本地验证。',
    'Done.\n\n---\n**Summary**\n\nAll green.',
    'Done.\n\n---\n**Risks**\n\nLocal only.',
    'Done.\n\n---\n**Notes**\n\nSee log.',
    '已完成全部修改并通过测试。\n\n**Ponytail 说明**：未推送远端仓库。',
    '已确认你的选择：\n1. 只优化工作流',
    '### 已确认你的选择\n1. 方案 A',
    '待验证：本次未发布草稿。',
  ]) {
    assert.notEqual(nextReason(nonSuggestion), undefined, ctx('non-suggestion must not suppress check', nonSuggestion));
  }

  // Findings inside fences or blockquotes must not trigger gap/failure guidance
  const rawFindings = [
    '仍有 1 项测试失败。',
    '2 tests failed.',
    '当前云端状态为“未完成验证”。',
    '上线前必须核查权限。',
  ];
  for (const f of rawFindings) {
    const fenced = `已完成。\n${wrapInFence(f, s)}\n复测通过。`;
    const rFenced = nextReason(fenced);
    assert.ok(rFenced && !rFenced.includes('Prioritize any remaining gap') && !rFenced.includes('reported failure'), ctx('fenced finding ignored', fenced));

    const quoted = `> ${f}\n复测通过。`;
    const rQuoted = nextReason(quoted);
    assert.ok(rQuoted && !rQuoted.includes('Prioritize any remaining gap') && !rQuoted.includes('reported failure'), ctx('blockquoted finding ignored', quoted));
  }

  // Zero failures and decimals
  const zeroWords = ['0', '零'];
  const units = ['', '项', '条', '个', '例'];
  const nouns = ['', '测试', '验收', '审查', '检查', '用例'];
  const failWords = ['失败', '未通过'];
  for (let i = 0; i < 60; i++) {
    const line = `本轮 ${s.pick(zeroWords)}${s.pick(['', ' '])}${s.pick(units)}${s.pick(nouns)}${s.pick(failWords)}。`;
    const r = nextReason(line);
    assert.ok(r && !r.includes('Prioritize any remaining gap') && !r.includes('reported failure'), ctx('zero-failure must not flag gap', line));
  }
  const decReason = nextReason('Error rate dropped to 0.1 failed requests.');
  assert.ok(decReason && !decReason.includes('reported failure'), 'decimal 0.1 failed must not match FAILED_CHECK_RE');

  // Conditional & capability rules vs independent current failure clause
  const ruleSamples = [
    '如果验收失败，会触发复核。',
    '若测试未通过则拦截发布。',
    '一旦超时就会重试。',
    'if tests failed, retry once.',
    'when a check fails, notify owner.',
    '支持自动识别测试未通过。',
    '能够检测验收失败。',
    '真正的验收失败仍可触发提醒。',
  ];
  for (const rule of ruleSamples) {
    const rClean = nextReason(rule);
    assert.ok(rClean && !rClean.includes('Prioritize any remaining gap'), ctx('rule description must not flag gap', rule));

    const withFailure = `${rule}${s.pick(['，但当前验收未通过。', '，仍有 1 项测试失败。'])}`;
    const rFail = nextReason(withFailure);
    assert.ok(rFail && rFail.includes('Prioritize any remaining gap'), ctx('independent failure clause must flag gap', withFailure));
  }

  // Historical prefixes, fixed table rows, non-status-cued quotes, and 非必要未验证
  for (const hist of [
    '此前测试失败，本轮已通过。',
    '之前云端未完成验证，复测通过。',
    '上次的问题已修复，现在已解决。',
    '旧版报告提到失败，本轮全部通过。',
    'Previously failed; all tests pass.',
    '| 某项失败或未完成验证 | 已修复，复测通过 |',
    '文档讨论了“未完成验证”和「测试失败」以及 `未通过` 这些措辞。',
    '已通过，非必要未验证，不影响本次结论。',
  ]) {
    const r = nextReason(hist);
    assert.ok(r && !r.includes('Prioritize any remaining gap'), ctx('historical/closed/quoted must not flag gap', hist));
  }
  for (const live of [
    '当前状态为“未完成验证”。',
    '已通过，必要项未验证。',
    '本轮已通过，但仍有 1 项测试失败。',
  ]) {
    const r = nextReason(live);
    assert.ok(r && r.includes('Prioritize any remaining gap'), ctx('live finding must flag gap', live));
  }

  // Multi-batch isolation regardless of order
  const batchOpen = '批次 105 有 4 个提示词，页面显示暂无数据。';
  const batchExplained = '批次 104 有 2 个提示词，页面显示暂无数据，均已被过滤。';
  assert.ok(nextReason(`${batchOpen}\n${batchExplained}`)?.includes('Preserve batch identifiers and counts'));
  assert.ok(nextReason(`${batchExplained}\n${batchOpen}`)?.includes('Preserve batch identifiers and counts'));
  assert.ok(!nextReason(`${batchExplained}\n批次 105 有 4 个提示词，页面显示暂无数据，均已被排除。`)?.includes('Preserve batch identifiers and counts'));
});

test('directed ReDoS / linear-time guards across policy regexes', () => {
  const cases = [
    // 5 known superlinear regex bugs discovered by fuzz probing:
    ['hasFinding zero-failure cubic spaces', () => nextReason(`0${' '.repeat(1500)}x 失败`)],
    ['SKILL_META_RE EN spaces', () => isSkillMetaRequest(`review${' '.repeat(25000)}x skill`)],
    ['batchSections ZH spaces', () => nextReason(`批次${' '.repeat(25000)}x 1`)],
    ['batchSections EN spaces', () => nextReason(`batch${' '.repeat(25000)}x 1`)],
    ['shouldOmitNext unclosed cn double quote', () => shouldOmitNext('“'.repeat(25000))],
    ['shouldOmitNext unclosed corner quote', () => shouldOmitNext('「'.repeat(25000))],
    ['verificationProse unclosed cn double quote', () => nextReason('“'.repeat(25000))],
    ['verificationProse unclosed corner quote', () => nextReason('「'.repeat(25000))],
    ['verificationProse unclosed cn single quote', () => nextReason('‘'.repeat(25000))],
    ['pendingCheck quadratic clause scan', () => nextReason(`${'不能区分'.repeat(12000)}x\n。建议核对`)],

    // Additional linear-time regression guards
    ['shouldOmitNext slash prefix chain', () => shouldOmitNext(`${'/a '.repeat(10000)}hello`)],
    ['shouldOmitNext ASCII quotes', () => shouldOmitNext('"'.repeat(50000))],
    ['nextReason repeated backtick fences', () => nextReason('```\n'.repeat(5000))],
    ['nextReason repeated tilde fences', () => nextReason('~~~~\n'.repeat(5000))],
    ['nextReason table pipes', () => nextReason(`|${'a'.repeat(20000)}`)],
    ['nextReason bold stars', () => nextReason(`**${'a'.repeat(20000)}x`)],
    ['isOptimizeOnly 240-char whitespace', () => isOptimizeOnly(`optimize ${' '.repeat(220)}x: body`, true)],
    ['unwrapHarnessPrompt unclosed skill-bridge', () => unwrapHarnessPrompt(`<skill-bridge>${'a'.repeat(100000)}`)],
  ];

  const slow = [];
  for (const [label, fn] of cases) {
    const t0 = performance.now();
    fn();
    const elapsed = performance.now() - t0;
    if (elapsed >= RE_LIMIT_MS) slow.push(`${label}: ${elapsed.toFixed(2)}ms`);
  }
  assert.equal(slow.length, 0, `[seed=${SEED}] ReDoS limit ${RE_LIMIT_MS}ms exceeded:\n${slow.join('\n')}`);
});

test('seeded mutational fuzz loop preserves safety and cross-function invariants', () => {
  const s = createSampler(7);
  const vocab = [
    'raw:', '原文：', '直接：', '不优化', '跳过优化', '/plan ', '/compact ', '/prompt-optimizer ',
    '$skill ', '@file.ts ', '<skill-bridge>', '</skill-bridge>', '不要给建议', '只输出 OK',
    'verdict-only', '排查', '异常', '只返回空列表', '优化这段提示词', '不要执行', 'optimize this prompt',
    'without executing', 'review this skill', '这个 hook', 'SKILL.md', '批次 105 ', 'batch 7 ',
    '4 个提示词', '暂无数据', '均已被过滤', '不能区分', '。建议核对', '0 项测试失败', '1 项测试未通过',
    '复测通过', '当前状态为', '“', '”', '「', '」', '‘', '’', '"', "'", '`', '```', '~~~',
    '### Optimized Prompt', '### 优化后的提问', '---', '**下一步**', '> ', '|', '**', '?', '？',
    '\n', '\r\n', '   ', '\t', ':', '：', '，', '。', '{', '}', '[', ']', '123', '\u0000',
  ];

  const samples = [null, undefined, ''];
  for (let i = 0; i < 400; i++) {
    const count = s.randInt(1, 14);
    const parts = [];
    for (let j = 0; j < count; j++) {
      const tok = s.pick(vocab);
      parts.push(s.maybe(0.08) ? tok.repeat(s.randInt(2, 6)) : tok);
    }
    samples.push(parts.join(''));
  }

  for (const input of samples) {
    const t0 = performance.now();
    const bypass = BYPASS_PREFIX_RE.test(String(input ?? ''));
    const ctrl = isControlCommand(String(input ?? ''));
    const cfg = isConfigArg(input);
    const omit = shouldOmitNext(input);
    const optPrompt = looksLikeOptimizedPrompt(input);
    const unwrapped = unwrapHarnessPrompt(input);
    const meta = isSkillMetaRequest(input);
    const optImp = isOptimizeOnly(input, false);
    const optExp = isOptimizeOnly(input, true);
    const reason = nextReason(input);
    const elapsed = performance.now() - t0;

    assert.equal(typeof bypass, 'boolean', ctx('BYPASS_PREFIX_RE type', input));
    assert.equal(typeof ctrl, 'boolean', ctx('isControlCommand type', input));
    assert.equal(typeof cfg, 'boolean', ctx('isConfigArg type', input));
    assert.equal(typeof omit, 'boolean', ctx('shouldOmitNext type', input));
    assert.equal(typeof optPrompt, 'boolean', ctx('looksLikeOptimizedPrompt type', input));
    assert.equal(typeof unwrapped, 'string', ctx('unwrapHarnessPrompt type', input));
    assert.equal(typeof meta, 'boolean', ctx('isSkillMetaRequest type', input));
    assert.equal(typeof optImp, 'boolean', ctx('isOptimizeOnly(false) type', input));
    assert.equal(typeof optExp, 'boolean', ctx('isOptimizeOnly(true) type', input));
    assert.ok(reason === undefined || typeof reason === 'string', ctx('nextReason type', input));

    if (optImp) assert.equal(optExp, true, ctx('isOptimizeOnly monotonicity', input));
    if (optPrompt) assert.equal(reason, undefined, ctx('looksLikeOptimizedPrompt => nextReason undefined', input));
    if (reason !== undefined) {
      assert.ok(reason.startsWith('[PROMPT-OPTIMIZER NEXT-STEP CHECK]\n'), ctx('nextReason header', input));
      assert.doesNotMatch(reason, /’/, ctx('nextReason must not emit curly apostrophe', input));
    }
    assert.ok(elapsed < RE_LIMIT_MS, ctx(`fuzz iteration took ${elapsed.toFixed(2)}ms`, input));
  }
});

test('parseReframeArg and multi-section looksLikeOptimizedPrompt properties', () => {
  // Positive separators, case-insensitivity, and empty body
  for (const [input, expectedBody] of [
    ['reframe', ''],
    ['REFRAME', ''],
    ['reframe 动效丝滑点', '动效丝滑点'],
    ['Reframe: 动效丝滑点', '动效丝滑点'],
    ['reframe：动效丝滑点', '动效丝滑点'],
    ['reframe\n动效丝滑点', '动效丝滑点'],
    ['  reframe   动效丝滑点  ', '动效丝滑点'],
  ]) {
    const parsed = parseReframeArg(input);
    assert.deepEqual(parsed, { isReframe: true, body: expectedBody }, ctx('parseReframeArg positive', input));
  }
  // Word-boundary and empty negatives
  for (const bad of ['', '   ', null, undefined, 'reframed 动效丝滑点', 'reframe-ui 动效丝滑点', 'reframe_it', 'please reframe']) {
    const parsed = parseReframeArg(bad);
    assert.equal(parsed.isReframe, false, ctx('parseReframeArg negative', bad));
  }

  // Multi-section positives (>3000 chars, optional disambiguation / numbered list without #, divider, ZH & EN)
  const longIntro = '1. 术语：土狼时间（coyote time）与顿帧（hitstop）。\n'.repeat(100);
  const zhMulti = `${longIntro}---\n### 优化后的提示词\n\n> 在跳跃边缘加入土狼时间并配合 hitstop 反馈。\n\n使用这个提示词？（同意 / 修改 / 按原话）`;
  assert.ok(zhMulti.length > 3000);
  assert.equal(looksLikeOptimizedPrompt(zhMulti), true, 'ZH multi-section with numbered intro >3000 chars');
  assert.equal(nextReason(zhMulti), undefined, 'ZH multi-section suppresses nextReason');

  const enMulti = `## Disambiguation\nCould be latency or frame pacing.\n## 1. Terms\n${'frame pacing '.repeat(260)}\n### Optimized Prompt\n\n> Measure and optimize frame pacing.\n\nUse this prompt? (approve / edit / use original)`;
  assert.ok(enMulti.length > 3000);
  assert.equal(looksLikeOptimizedPrompt(enMulti), true, 'EN multi-section >3000 chars');
  assert.equal(nextReason(enMulti), undefined, 'EN multi-section suppresses nextReason');

  // Multi-section negatives
  assert.equal(
    looksLikeOptimizedPrompt(`## 1. Report\nDetails.\n### 优化后的提示词\n\n> ${'x'.repeat(3005)}\n\n使用这个提示词？（同意 / 修改）`),
    false,
    'multi-section tail >3000 chars'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### 优化后的提示词\n\n> Draft prompt.\n\n以上供参考。'),
    false,
    'multi-section tail without confirmation wording'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### Optimized Prompt (Example)\n\n> Draft prompt.\n\nThis editor kept the original line.'),
    false,
    'multi-section report prose containing original/editor must not false-positive'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### 优化后的提示词\n\n> Draft prompt.\n\n---\n同意吗？'),
    false,
    'multi-section tail containing --- divider'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### 优化后的提示词\n\n> [!NOTE] Reminder.\n\n使用这个提示词？（同意 / 修改）'),
    false,
    'multi-section alert callout'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### 优化后的提示词\n\n> Draft prompt.\n\nLine 1\nLine 2\n同意吗？'),
    false,
    'multi-section 3 trailing lines'
  );
  assert.equal(
    looksLikeOptimizedPrompt('## 1. Report\nDetails.\n### Summary\n\n> Draft prompt.\n\nUse this prompt?'),
    false,
    'multi-section non-optimizer tail heading'
  );

  // 20k-char linear-time guard
  const t0 = performance.now();
  looksLikeOptimizedPrompt(`## 1. Long\n${'a'.repeat(19500)}\n### 优化后的提示词\n> ok\n同意吗？`);
  looksLikeOptimizedPrompt('a'.repeat(20050));
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < RE_LIMIT_MS, `20k-char looksLikeOptimizedPrompt took ${elapsed.toFixed(2)}ms`);
});
