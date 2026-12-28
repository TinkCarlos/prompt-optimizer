#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const hook = path.join(__dirname, '..', 'hooks', 'prompt-optimizer-hook.js');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'po-codex-stop-'));
const emptyResult = '批次 `105` 去重后有 4 个提示词。优化页没有符合条件的未提及提示词，页面显示「暂无数据」。';
after(() => fs.rmSync(state, { recursive: true, force: true }));

function run(session, event, fields = {}, host = 'codex') {
  const payload = { session_id: session, turn_id: 'turn-1', hook_event_name: event, ...fields };
  const result = execFileSync(process.execPath, [hook, host], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PROMPT_OPTIMIZER_STATE_DIR: state },
  }).trim();
  return result ? JSON.parse(result) : null;
}

function submit(session, fields) {
  return run(session, 'UserPromptSubmit', { prompt: 'Check the report results.', ...fields });
}

function finish(session, reply = emptyResult, fields, host) {
  return run(session, 'Stop', { last_assistant_message: reply, stop_hook_active: false, ...fields }, host);
}

function expectCompleted(session, reply, fields) {
  const check = finish(session, reply, fields);
  assert.equal(check?.decision, 'block', reply);
  assert.match(check.reason, /exactly one suggestion.*concrete use/s);
  assert.doesNotMatch(check.reason, /Prioritize any remaining gap|batch identifiers and counts|reported failure/, reply);
  assert.equal(finish(session, reply, fields), null);
}

test('asks for a missing footer once when known inputs can explain an empty result', () => {
  assert.match(submit('missing').hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER NEXT-STEP\]/);
  const repair = finish('missing');
  assert.equal(repair?.decision, 'block');
  assert.match(repair.reason, /batch identifiers and counts/);
  assert.match(repair.reason, /item by item/);
  assert.match(repair.reason, /capture and recommendation status/);
  assert.match(repair.reason, /Output only/);
  assert.match(repair.reason, /Preserve the preceding full answer/);
  assert.doesNotMatch(repair.reason, /Output only one copy-ready prompt/);
  assert.equal(finish('missing'), null);
  submit('missing');
  assert.equal(finish('missing'), null, 'replayed submission cannot request a second continuation');
  submit('separate-batches');
  const twoBatches = '批次 105 有 4 个提示词，优化页显示暂无数据。批次 104 的提示词都被过滤。';
  assert.equal(finish('separate-batches', twoBatches)?.decision, 'block');
  submit('leading-count');
  const leadingCount = '4 个提示词均来自批次 105，优化页显示暂无数据。批次 104 的提示词都被过滤。';
  assert.equal(finish('leading-count', leadingCount)?.decision, 'block');
});

test('requires one suggestion after success without reopening an explained empty result', () => {
  submit('complete');
  expectCompleted('complete', '复测通过，导出按钮可点击，下载的文件也能正常打开。');
  submit('reconciled');
  expectCompleted('reconciled', emptyResult + ' 已逐条核对，4 个提示词均已推荐，空结果符合预期。');
  submit('filtered');
  expectCompleted('filtered', '批次有 2 个提示词，页面显示暂无数据。A 已推荐，B 已下架，两条都被过滤。');
  submit('clarification');
  assert.equal(finish('clarification', emptyResult + ' 你想先核对哪个平台？'), null);
  submit('footer');
  assert.equal(finish('footer', emptyResult + '\n\n---\n**下一步可用指令**\n请逐条核对这 4 个提示词。'), null);
});

test('simple Q&A and chat each get a suggestion, with no second attempt or changes to strict output', () => {
  for (const [prompt, reply] of [['which file defines resolveModes?', 'hooks/prompt-optimizer-hook.js'], ['gracias', '不客气。']]) {
    const fields = { turn_id: prompt };
    const start = submit('short', { ...fields, prompt }).hookSpecificOutput.additionalContext;
    assert.match(start, /every settled final reply.*exactly one suggestion/);
    expectCompleted('short', reply, fields);
  }
  submit('json');
  assert.equal(finish('json', JSON.stringify({})), null);
  submit('status');
  expectCompleted('status', '[通过] 未登录用户可以正常查看页面。');
  submit('label-only');
  expectCompleted('label-only', '已完成。\n\n---\n**下一步**');
  for (const gap of ['\n', '\n\n']) {
    submit('notes' + gap);
    expectCompleted('notes' + gap, '---\n**风险**' + gap + '仅本地验证。');
  }
  for (const label of ['下一步', '下一步可用指令']) {
    submit(label);
    assert.equal(finish(label, '---\n**' + label + '** 复用此方案。'), null);
  }
  const symptom = submit('symptom', { prompt: '只返回了空列表，请分析原因。' });
  assert.match(symptom.hookSpecificOutput.additionalContext, /NEXT-STEP/);
  for (const prompt of ['不要给建议', '只输出 OK', 'Return only JSON', 'Verdict only']) {
    const start = submit(prompt, { prompt }).hookSpecificOutput.additionalContext;
    assert.doesNotMatch(start, /NEXT-STEP/);
    assert.equal(finish(prompt, 'OK'), null);
    assert.match(submit(prompt, { turn_id: 'turn-2' }).hookSpecificOutput.additionalContext, /NEXT-STEP/);
  }
});

test('a divider and bold heading require a real suggestion, independent of blank lines', () => {
  const example = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').split('\nExample:\n').at(-1).trim();
  for (const gap of ['\n', '\n\n', '\r\n \r\n']) {
    for (const footer of [example, '---\n**建议在新对话中验证实际效果**\n\n解释一下开关的区别。']) {
      const reply = footer.replace('---\n', '---' + gap);
      submit(reply);
      assert.equal(finish(reply, reply), null);
    }
  }
  for (const block of ['**结论**\n\n复测通过。', '**验证结果**\n\n仅本地验证。', '**下一步建议**\n\n无。', '**Next step**: N/A']) {
    const reply = '---\n' + block;
    submit(reply);
    assert.equal(finish(reply, reply)?.decision, 'block');
    assert.equal(finish(reply, reply), null);
  }
});

test('distinguishes output instructions from quoted examples and symptoms', () => {
  for (const prompt of ['/plan 只输出 OK', '/goal 只输出 OK', '/code-review 只输出 PASS 或 FAIL', '返回格式：只输出 OK', '不要给我建议']) {
    assert.doesNotMatch(submit(prompt, { prompt }).hookSpecificOutput.additionalContext, /NEXT-STEP/);
    assert.equal(finish(prompt, 'OK'), null);
  }
  for (const prompt of ['API 异常，只返回空列表，帮我排查。', '解释一下“不要给建议”是什么意思']) {
    assert.match(submit(prompt, { prompt }).hookSpecificOutput.additionalContext, /NEXT-STEP/);
    assert.equal(finish(prompt)?.decision, 'block');
  }
});

test('the skill review is read-only and the optimize-only case needs no approval turn', () => {
  const cases = require('./eval-cases.json').cases;
  const input = id => cases.find(c => c.id === id).user_input;
  for (const prompt of [input('skip-meta-question'), '看下 /prompt-optimizer 是否还有值得优化的地方']) {
    const instruction = submit(prompt, { prompt }).hookSpecificOutput.additionalContext;
    assert.match(instruction, /SKIP[^.]*read-only reviews/i);
    assert.doesNotMatch(instruction, /PROMPT-OPTIMIZER EXPLICIT/);
  }
  const pure = submit('ocr', { prompt: input('explicit-optimize-only') }).hookSpecificOutput.additionalContext;
  assert.match(pure, /Output only the optimized prompt as plain text/);
  assert.doesNotMatch(pure, /approval question|NEXT-STEP/);
  assert.equal(finish('ocr'), null);
});

test('an open choice stays with the user even when a risk note follows the options', () => {
  const choices = '\n1. **直接发布当前草稿**\n2. **先选一个直连模型做草稿对比测试**';
  const risk = '待验证：本次未发布草稿，风险是双端同时命中异常通道时仍会拒收。';
  for (const lead of ['再确认你的选择：', '请再确认你的选择：', '**请选择**：', '**Please choose one:**']) {
    submit(lead);
    assert.equal(finish(lead, lead + choices + '\n\n' + risk), null);
  }
  for (const pending of ['请选择 A 或 B。', '请确认是否继续。', '尚未登录，无法继续。', 'Not logged in, cannot continue.']) {
    submit(pending);
    assert.equal(finish(pending, pending), null);
  }
  submit('risk-alone');
  assert.equal(finish('risk-alone', risk)?.decision, 'block');
  submit('chosen');
  assert.equal(finish('chosen', '已确认你的选择：\n1. 只优化工作流\n仍有 1 项测试失败。')?.decision, 'block');
});

test('routes a follow-up selection before vague work and gives the footer its own soft target', () => {
  const log = path.join(state, 'selection.jsonl');
  submit('selection', { prompt: '有任务执行失败了' });
  const list = '1. 优化工作流\n2. 补充后端日志';
  // A list alone can be a complete answer. An explicit choice must wait.
  submit('numbered');
  expectCompleted('numbered', list);
  const options = '请选择：\n' + list;
  assert.equal(finish('selection', options), null);
  fs.writeFileSync(log, JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: options }],
  } }) + '\n');
  const turn = { transcript_path: log, turn_id: 'turn-2' };
  const start = submit('selection', { ...turn, prompt: '我选1优化工作流' }).hookSpecificOutput.additionalContext;
  assert.match(start, /NEW USER TURN.*SKIP[^.]*selections.*REWRITE/);
  const check = finish('selection', '专项验收共 19 项，18 项通过，1 项未通过。', turn);
  assert.match(check.reason, /10–30.*30–80.*80–150/);
  assert.match(check.reason, /soft target/i);
  assert.match(check.reason, /count cannot identify an item/);
  assert.match(check.reason, /under the original conditions/);
});

test('optional verification notes do not take priority over using completed work', () => {
  const caveat = '已修复任务完成后重复消耗额度的问题，本机已生效。\n\n仅更新本机，未推送 GitHub。实际额度节省比例尚未实测。';
  for (const [i, reply] of [
    caveat,
    caveat.replace('实际额度', '\n待验证：实际额度'),
    '四份稿件均通过原要求验收。\n\n待验证：视频未完整播放，不影响本次指定验收项。',
    '已核对定时任务处于启用状态。\n\n**待验证：** 记录未提供实际执行结果。',
    '隔离验收五项全过，实际投递按要求未验证。',
    'All checks passed.\nRemaining: Optional follow-up.',
    '待验证：无。',
    '首次写入失败，修正后读回和同步均成功。\n待验证：其他环境。',
  ].entries()) {
    const id = 'scope-' + i;
    submit(id);
    expectCompleted(id, reply);
  }

  for (const [i, reply] of [
    caveat + '\n仍有 1 项测试失败。',
    caveat + '\n上线前必须核查权限。',
    '类型检查已通过，但发布条件未满足。\n待验证：并发写入能否稳定完成。',
    '验收已通过。\n待验证：上线前必须核查权限。',
    '已完成。\n待回传：包含 Hook 回执的完整运行记录',
    '已完成。\n待回传：\n包含 Hook 回执的完整运行记录',
    '已完成。\n待验证：可选检查。\n仍有 1 项测试失败。',
    '修复后仍有 1 项测试未通过。',
    'All checks passed.\nRemaining: Required approval before release.',
  ].entries()) {
    const id = 'unresolved-' + i;
    submit(id);
    assert.match(finish(id, reply).reason, /Prioritize any remaining gap/, reply);
    assert.equal(finish(id, reply, { stop_hook_active: true }), null);
  }
});

test('a rule about failures is not a report of a current failure', () => {
  const rule = '真正的验收失败和必要核查仍可触发。';
  for (const [i, reply] of [rule, '如果验收失败，会触发复核。', '规则支持识别测试未通过。'].entries()) {
    const id = 'rule-' + i;
    submit(id);
    expectCompleted(id, reply);
  }
  for (const [i, reply] of ['本次验收失败。', rule + '但当前验收未通过。', rule + '仍有 1 项测试失败。'].entries()) {
    const id = 'report-' + i;
    submit(id);
    assert.match(finish(id, reply).reason, /Prioritize any remaining gap/, reply);
  }
});

test('considers evidence after Q&A and counts failed checks without repeating the footer', () => {
  const gap = '专项验收共 19 项，18 项通过，1 项未通过。缺少前文时，模型仍可能把附加检查误当成全部任务。';
  const finding = '已具备将用户的大白话转换为专业术语和行业行话的能力，但实际执行中还不够稳定。';
  const ongoing = '当时还不稳定。\n从当时的规则看，**这几种情况仍然容易漏**：';
  for (const [i, reply] of [gap, finding, ongoing, '改进点：' + gap].entries()) {
    const id = 'finding-' + i;
    const start = submit(id).hookSpecificOutput.additionalContext;
    assert.match(start, /predict the user's next request/);
    const check = finish(id, reply);
    assert.equal(check?.decision, 'block');
    assert.match(check.reason, /Q&A/);
    assert.match(check.reason, /benefit.*cost/i);
    assert.equal(finish(id, reply, { stop_hook_active: true }), null);
    assert.equal(finish(id, reply + '\n\n---\n**下一步**\n\n请复核截图。'), null);
  }
  for (const [i, reply] of ['本次仅检查规则和已有记录，未修改 Skill，未进行跨行业专项量化测试。',
    '> ' + gap, '此前' + finding + '本轮已通过。', '验收 0 项未通过。', '验收 0 个用例未通过。',
    '0 项测试未通过', '0 个测试失败', '验收期间额外设置了请求超时。',
    '改进点：现有规则缺少明确的术语取舍标准。', '改进点：无。', '- **改进点：** 无'].entries()) {
    const id = 'closed-' + i;
    submit(id);
    expectCompleted(id, reply);
  }
});

test('requires next-step rules in the same turn and honors bypass and next off', () => {
  assert.equal(finish('unmarked'), null);
  submit('wrong-turn', { turn_id: 'other-turn' });
  assert.equal(finish('wrong-turn'), null);
  submit('bypass', { prompt: 'raw: Check the report results.' });
  assert.equal(finish('bypass'), null);
  const optedOut = submit('opted-out', { prompt: '只报告批次的结果，不要给下一步建议。' });
  assert.doesNotMatch(optedOut.hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER NEXT-STEP\]/);
  assert.equal(submit('opted-out', { prompt: '/compact' }), null);
  assert.equal(run('opted-out', 'SessionStart', { source: 'compact' }), null);
  assert.equal(finish('opted-out'), null);
  assert.match(submit('opted-out', { turn_id: 'new-turn' }).hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER NEXT-STEP\]/);
  submit('disabled', { prompt: '/prompt-optimizer next off', turn_id: 'toggle' });
  submit('disabled');
  assert.equal(finish('disabled'), null);
  submit('toggle-after');
  submit('toggle-after', { prompt: '/prompt-optimizer next off', turn_id: 'toggle' });
  assert.equal(finish('toggle-after'), null);
});

test('does not intervene in rewrites, blocked handoffs, other hosts or a resumed Stop', () => {
  submit('rewrite');
  assert.equal(finish('rewrite', '### 优化后的提示词\n\n> ' + emptyResult + '\n\n按这版执行吗？'), null);
  submit('blocked');
  assert.equal(finish('blocked', emptyResult + ' 后续检查需要你先登录。'), null);
  submit('sign-in-needed');
  assert.equal(finish('sign-in-needed', emptyResult + ' 当前未登录，登录后才能核对。'), null);
  submit('other-host');
  assert.equal(finish('other-host', emptyResult, {}, 'claude'), null);
  submit('continued');
  assert.equal(finish('continued', emptyResult, { stop_hook_active: true }), null);
});

test('tracks confirmed optimizer prompts across Stop and preserves state across status and A1 answers', () => {
  submit('stop-normal', { turn_id: 't1', prompt: 'make a deck' });
  expectCompleted('stop-normal', 'Built the deck.', { turn_id: 't1' });
  const afterNormal = submit('stop-normal', { turn_id: 't2', prompt: 'write unit tests' });
  assert.match(afterNormal.hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER ROUTER\]/);
  assert.doesNotMatch(afterNormal.hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER PENDING-REPLY\]/);

  submit('stop-confirmed', { turn_id: 't1', prompt: 'make a deck' });
  assert.equal(finish('stop-confirmed', '### Optimized Prompt\n\n> Draft deck.\n\nUse this prompt?', { turn_id: 't1' }), null);
  const afterConfirmed = submit('stop-confirmed', { turn_id: 't2', prompt: 'approve' });
  assert.match(afterConfirmed.hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER PENDING-REPLY\]/);

  submit('stop-off-keep', { turn_id: 't0', prompt: '/prompt-optimizer off' });
  assert.match(submit('stop-off-keep', { turn_id: 't1', prompt: '/prompt-optimizer make a deck' }).hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER EXPLICIT\]/);
  assert.equal(finish('stop-off-keep', '### Optimized Prompt\n\n> Draft deck.\n\nUse this prompt?', { turn_id: 't1' }), null);
  assert.match(submit('stop-off-keep', { turn_id: 't1b', prompt: '/prompt-optimizer status' }).hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER CONFIG\]/);
  assert.equal(submit('stop-off-keep', { turn_id: 't1c', prompt: 'A1: ok' }), null);
  assert.match(submit('stop-off-keep', { turn_id: 't2', prompt: 'approve' }).hookSpecificOutput.additionalContext, /\[PROMPT-OPTIMIZER PENDING-REPLY\]/);
  assert.equal(finish('stop-off-keep', 'Deck finished.', { turn_id: 't2' }), null);
  assert.equal(submit('stop-off-keep', { turn_id: 'turn-3', prompt: 'make another deck' }), null);

  submit('stop-off-clear', { turn_id: 't0', prompt: '/prompt-optimizer off' });
  submit('stop-off-clear', { turn_id: 't1', prompt: '/prompt-optimizer make a deck' });
  assert.equal(finish('stop-off-clear', 'Answered directly without rewrite.', { turn_id: 't1' }), null);
  assert.equal(submit('stop-off-clear', { turn_id: 't2', prompt: 'make another deck' }), null);

  submit('ascii-quote-check', { turn_id: 't1', prompt: 'Check the report results.' });
  const repair = finish('ascii-quote-check', emptyResult, { turn_id: 't1' });
  assert.equal(repair?.decision, 'block');
  assert.match(repair.reason, /user's language/);
  assert.doesNotMatch(repair.reason, /’/);
});

test('predicts in the settled reply and waits for idle before a fallback', () => {
  const gap = '本地通过，云端并发未验证。';
  submit('resolved-by-peer');
  assert.equal(finish('resolved-by-peer', gap)?.decision, 'block');
  assert.equal(finish('resolved-by-peer', '复测通过。', { stop_hook_active: true }), null);
  for (const host of ['codex', 'claude', 'grok']) {
    const id = 'settled-' + host;
    const turn_id = host === 'codex' ? 't1' : undefined;
    const start = run(id, 'UserPromptSubmit', { turn_id, prompt: '/plan 输入框打字时停一下再搜，别每个字都发请求' }, host);
    assert.match(start.hookSpecificOutput.additionalContext, /settled final reply[\s\S]*predict the user's next request/);
    assert.doesNotMatch(start.hookSpecificOutput.additionalContext, /Defer section 5|No suggestion yet/);
    assert.equal(finish(id, gap, { turn_id, background_tasks: [id] }, host), null);
    const done = finish(id, gap, { turn_id, stop_hook_active: true }, host);
    assert.equal(done?.decision, 'block');
    assert.match(done.reason, /all work and hooks have settled/);
    assert.match(done.reason, /prerequisite user action/);
    assert.match(done.reason, /one outcome[\s\S]*coupled conditions or entry points/);
    assert.match(done.reason, /Never assume approval/);
    assert.equal(finish(id, gap, { turn_id, stop_hook_active: true }, host), null);
  }
  for (const reply of ['**下一步：**请在新额度获授权后验证云端并发。', '请先确认是否授权进行云端验收。']) {
    submit(reply);
    assert.equal(finish(reply, gap + '\n\n' + reply), null);
  }
});

test('one fallback per turn includes competing hooks and stale replies cannot claim another user turn', () => {
  const log = path.join(state, 'transcript.jsonl');
  const fields = { transcript_path: log };
  const gap = '本地通过，云端并发未验证。';
  const prompt = 'Check the report results.';
  fs.writeFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
  submit('peer', fields);
  assert.equal(finish('peer', gap, fields).decision, 'block');
  assert.equal(finish('peer', gap, fields), null);
  fs.appendFileSync(log, JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 't1' } }) + '\n');
  assert.equal(finish('peer', gap, { ...fields, stop_hook_active: true }), null, 'same user turn');
  assert.equal(finish('peer', gap, fields), null);
  assert.equal(finish('peer', emptyResult, { ...fields, stop_hook_active: true }), null, 'same user turn');
  const fresh = { ...fields, turn_id: 'turn-2' };
  submit('peer', fresh);
  assert.equal(finish('peer', gap, fresh)?.decision, 'block');
  run('stale', 'UserPromptSubmit', { ...fields, turn_id: undefined, prompt: '继续' }, 'claude');
  assert.equal(finish('stale', gap, { ...fields, turn_id: undefined }, 'claude'), null);
  fs.appendFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: '继续' } }) + '\n');
  assert.equal(finish('stale', gap, { ...fields, turn_id: undefined }, 'claude'), null);
  fs.appendFileSync(log, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: gap } }) + '\n');
  assert.equal(finish('stale', gap, { ...fields, turn_id: undefined }, 'claude').decision, 'block');
});

test('an incomplete verification calls for a specific handoff, once, after Stop', () => {
  const pending = '历史回放通过，在线模型因地区限制未完成验证。';
  submit('incomplete');
  const result = finish('incomplete', pending);
  assert.equal(result?.decision, 'block');
  assert.match(result.reason, /exact input/);
  assert.match(result.reason, /evidence to return/);
  assert.equal(finish('incomplete', pending, { stop_hook_active: true }), null);
  submit('already-delivered');
  assert.equal(finish('already-delivered', pending + '\n\n---\n**下一步**\n\n请复核截图。'), null);
});

test('quoted and historical verification failures do not reopen completed work', () => {
  const row = '| “未完成验证”和带反引号的“待回传”漏判 | 已修复，并要求建议明确具体操作和验收证据 |';
  const pending = '历史回放通过，在线模型因地区限制未完成验证。';
  for (const [index, closed] of [
    row,
    row.replace('“未完成验证”', '`未完成验证`'),
    row.replace(/[“”]/g, ''),
    '前次报告引用了「未完成验证」，本轮验收通过。',
    '此前云端未完成验证，现在已通过。',
    '旧报告显示“未完成验证”，本轮已通过。',
    '> ' + pending + '\n\n本轮已通过。',
  ].entries()) {
    const session = 'history-' + index;
    submit(session);
    expectCompleted(session, closed);
  }
  for (const [index, current] of [
    row + '\n\n' + pending,
    '此前云端未完成验证，本地已通过，但云端仍待验证。',
    '当前云端状态为“未完成验证”。',
    '上次的问题已修复但线上还没验证。',
    '旧版接口未完成验证。',
    '| 未完成验证和待回传漏判 | 已修复，但云端并发未验证。 |',
    '- `待回传：` 包含 Hook 回执的完整运行记录',
  ].entries()) {
    const session = 'current-' + index;
    submit(session);
    assert.match(finish(session, current).reason, /Prioritize any remaining gap/, current);
    assert.equal(finish(session, current, { stop_hook_active: true }), null);
  }
});

test('a passing build can still leave the user on the broken release', () => {
  const reply = '目前仅完成本地源码修改和构建验证，未提交、推送或替换本机常驻 MCP，当前运行的旧版仍有此问题。';
  const start = submit('runtime', { prompt: '按你说的改，超过200行自动分页' });
  assert.match(start.hookSpecificOutput.additionalContext, /settled final reply/);
  const result = finish('runtime', reply);
  assert.equal(result?.decision, 'block');
  assert.match(result.reason, /running version/);
  assert.equal(finish('runtime', reply, { stop_hook_active: true }), null);

  submit('resolved');
  expectCompleted('resolved', reply + '\n复测通过。');
  submit('local-only');
  assert.match(finish('local-only', reply + '\n本地复测通过。').reason, /Prioritize any remaining gap/);
  submit('inline');
  assert.equal(finish('inline', reply + '\n\n---\n**下一步**\n\n更新本机，重启共享 MCP 并验证'), null);
  submit('quote');
  expectCompleted('quote', '> ' + reply + '\n复测通过。');
});
