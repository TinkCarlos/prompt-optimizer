#!/usr/bin/env node
'use strict';
// Unit tests for hooks/prompt-optimizer-pi.js (Pi coding agent extension).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'po-pi-ext-'));
process.env.PROMPT_OPTIMIZER_STATE_DIR = tmp;
delete process.env.PROMPT_OPTIMIZER_SKILL_PATH;

const ext = require(path.join(__dirname, '..', 'hooks', 'prompt-optimizer-pi.js'));

function createHarness(initialBranch = []) {
  const handlers = new Map();
  const commands = new Map();
  const branch = [...initialBranch];
  const sent = [];
  const notifications = [];

  const pi = {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    registerCommand(name, spec) {
      commands.set(name, spec);
    },
    appendEntry(customType, data) {
      branch.push({ type: 'custom', customType, data });
    },
    sendUserMessage(text, options) {
      sent.push({ text, options });
    },
  };

  ext(pi);

  const ctx = {
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
    },
    ui: {
      notify(msg, level) {
        notifications.push({ msg, level });
      },
    },
    isIdle: () => true,
  };

  function emit(name, event = {}) {
    let last;
    for (const fn of handlers.get(name) || []) {
      last = fn(event, ctx);
    }
    return last;
  }

  function makeEvent(prompt, extra = {}) {
    return {
      type: 'before_agent_start',
      messageType: 'user',
      prompt,
      systemPrompt: 'Base system prompt',
      systemPromptOptions: {
        sections: { preamble: 'Base' },
        skills: [
          {
            name: 'prompt-optimizer',
            filePath: '/mock/skills/prompt-optimizer/SKILL.md',
          },
        ],
      },
      ...extra,
    };
  }

  function runTurn(rawInput, expandedPrompt = rawInput, extra = {}) {
    emit('input', { text: rawInput, source: 'interactive', images: extra.images });
    const ev = makeEvent(expandedPrompt, extra);
    const ret = emit('before_agent_start', ev);
    return { ev, ret, section: ev.systemPromptOptions?.sections?.prompt_optimizer };
  }

  return { branch, commands, ctx, emit, makeEvent, notifications, runTurn, sent };
}

(async () => {
try {
  // Optional replay from real Pi transcripts; do not copy private replies into the repository.
  const [formLog, researchLog, confirmationLog, partialVerificationLog, partialUserId, partialReplyId] = process.argv.slice(2);
  if (formLog && researchLog && confirmationLog) {
    const readLog = (file) => new Map(fs.readFileSync(file, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).map(entry => [entry.id, entry]));
    const { formMiss, researchMiss, formDone, formSuggested } = JSON.parse(process.env.PROMPT_OPTIMIZER_REPLAY_IDS || '{}');
    for (const pair of [formMiss, researchMiss, formDone, formSuggested]) {
      assert(pair?.length === 2, 'provide user/reply IDs in PROMPT_OPTIMIZER_REPLAY_IDS for each replay');
    }
    const form = readLog(formLog);
    const research = readLog(researchLog);
    const confirmation = readLog(confirmationLog);
    const readBranch = (logs, tip) => {
      const messages = [];
      for (let id = tip; id;) {
        const entry = logs.get(id);
        assert(entry, `missing transcript parent ${id}`);
        if (entry.message) messages.push(entry.message);
        id = entry.parentId;
      }
      return messages.reverse();
    };
    const replay = (h, logs, userId, assistantId, contextMessages = readBranch(logs, assistantId)) => {
      h.runTurn(logs.get(userId).message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'));
      const event = { outcome: 'completed', entries: [], context: { contextMessages, pendingMessages: [] } };
      return () => h.emit('agent_before_settle', event);
    };
    const missed = [[form, ...formMiss], [research, ...researchMiss]];
    if (partialVerificationLog) missed.push([readLog(partialVerificationLog), partialUserId, partialReplyId]);
    for (const [logs, userId, assistantId] of missed) {
      const h = createHarness();
      const originalContext = readBranch(logs, assistantId);
      const settle = replay(h, logs, userId, assistantId, originalContext);
      const result = settle();
      assert.equal(result?.continue, true, `missing repair for ${assistantId}`);
      assert.equal(result.entries.length, 1);
      assert.equal(result.entries[0].display, false);
      assert.match(result.entries[0].content, /Reconcile the preceding reply with the latest user decisions and verified results in the conversation/);
      assert.match(result.entries[0].content, /exactly one suggestion.*success.*Q&A/);
      assert.equal(h.emit('tool_call')?.block, true, 'repair is text-only');
      assert(originalContext.some(message => message.role === 'toolResult'), 'replay includes tool evidence before the reply');
      const context = { messages: [...originalContext, result.entries[0]] };
      assert.equal(h.emit('context', context), undefined, 'keep the active repair instruction');
      assert.equal(settle(), undefined, 'must not request a second repair');
      if (logs === form) h.emit('message_start', { message: logs.get(formSuggested[0]).message });
      else h.emit('agent_settled');
      assert.equal(h.emit('tool_call'), undefined, 'tool block must not escape the repair');
      assert.deepEqual(h.emit('context', context), { messages: originalContext }, 'prune only stale repair instruction');
    }
    assert.equal(replay(createHarness(), form, ...formDone)()?.continue, true, 'completed without a suggestion');
    assert.equal(replay(createHarness(), form, ...formSuggested)(), undefined, 'already has suggestion');
    const reviseReply = (logs, id, revise) => {
      const original = logs.get(id);
      const message = { ...original.message, content: original.message.content.map(part =>
        part.type === 'text' ? { ...part, text: revise(part.text) } : part) };
      return new Map(logs).set(id, { ...original, message });
    };
    const withoutDivider = reviseReply(form, formSuggested[1], text => text.replace(/^---\n/m, ''));
    assert.equal(replay(createHarness(), withoutDivider, ...formSuggested)(), undefined, 'suggestion without divider');

    if (partialVerificationLog) {
      const partial = missed.at(-1)[0];
      const runVariant = revise => replay(createHarness(), reviseReply(partial, partialReplyId, revise), partialUserId, partialReplyId)();
      assert.equal(runVariant(() => '本地通过，云端并发未验证。')?.continue, true, 'explicit verification gap without a qualifier');
      assert.equal(runVariant(text => `${text}\n\n**下一步：**请在新额度获授权后验证云端并发。`), undefined, 'existing suggestion on one line');
      for (const gate of ['请先确认是否授权进行云端验收。', '**请先确认是否授权进行云端验收。**']) {
        assert.equal(runVariant(text => `${text}\n\n${gate}`), undefined, 'waiting for authorization without a question mark');
      }
    }
    // A real optimized-prompt/confirmation pair can come from a different local Pi session.
    const confirmed = [...confirmation.values()].find(entry => {
      const content = entry.message?.content;
      return entry.message?.role === 'assistant' && Array.isArray(content) &&
        content.some(part => part.type === 'text' && ext.looksLikeOptimizedPrompt(part.text));
    });
    assert(confirmed, 'confirmation log must contain a real optimized prompt');
    let request = confirmation.get(confirmed.parentId);
    while (request && request.message?.role !== 'user') request = confirmation.get(request.parentId);
    assert(request, 'confirmation must have a user request');
    assert.equal(replay(createHarness(), confirmation, request.id, confirmed.id)(), undefined, 'awaiting confirmation');
    const disabled = createHarness();
    await disabled.commands.get('prompt-optimizer').handler('next off', disabled.ctx);
    assert.equal(replay(disabled, form, ...formMiss)(), undefined, 'next off');
    console.log('Real Pi transcript replay passed');
  }
  // 1. Vague Turn 1 task injects [PROMPT-OPTIMIZER ROUTER] + [PROMPT-OPTIMIZER NEXT-STEP] with resolved skill path.
  {
    const h = createHarness();
    h.emit('session_start', {});
    const { section } = h.runTurn('帮我做个PPT介绍新产品');
    assert(
      section &&
      section.includes('[PROMPT-OPTIMIZER ROUTER]') &&
      section.includes('Before any tool') &&
      section.includes('exactly one blocking gap → ask that one question') &&
      section.includes('section 1 of /mock/skills/prompt-optimizer/SKILL.md')
    );
    assert(
      section.includes('[PROMPT-OPTIMIZER NEXT-STEP]') &&
      section.includes('settled final reply') &&
      section.includes('section 5 of /mock/skills/prompt-optimizer/SKILL.md') &&
      section.includes("predict the user's next request") &&
      section.includes('approval question') &&
      section.includes('Never on rewrite') &&
      Buffer.byteLength(section) <= 960
    );
  }

  // 2. Pending confirmation detection via getBranch() across languages & skipping thinking/empty assistant entries.
  for (const replyText of [
    '### 优化后的提示词\n\n> 制作一份新产品介绍 PPT。\n\n确认用这版、修改，还是按原话执行？',
    '### 优化后的提问\n\n> 整理产品介绍大纲。\n\n按这句提问吗？',
    '### Prompt optimizado\n\n> Prepara una presentación del producto.\n\n¿Usar este prompt? (aprobar / editar / usar original)',
  ]) {
    const h = createHarness([
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'internal thoughts' },
            { type: 'text', text: replyText },
          ],
        },
      },
      // Trailing empty tool-call-only assistant entry should be skipped when scanning backwards.
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'thinking', thinking: 'post-reply thought' }],
        },
      },
    ]);
    h.emit('session_start', {});
    const { section } = h.runTurn('同意');
    assert(
      section &&
      section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]') &&
      section.includes('section 1 of /mock/skills/prompt-optimizer/SKILL.md') &&
      section.includes('section 5 of /mock/skills/prompt-optimizer/SKILL.md') &&
      Buffer.byteLength(section) <= 900,
      `Expected compact PENDING-REPLY + NEXT-STEP referencing custom skillPath for: ${replyText}`
    );
  }

  // 3. "raw:" bypasses even during pending confirmation and clears any prior section.
  {
    const h = createHarness([
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '### 优化后的提示词\n\n> 优化内容。\n\n确认？' }],
        },
      },
    ]);
    h.emit('session_start', {});
    const ev = h.makeEvent('raw: 按我刚才原话做', {
      systemPromptOptions: {
        sections: { prompt_optimizer: 'STALE' },
        skills: [],
      },
    });
    h.emit('input', { text: 'raw: 按我刚才原话做', source: 'interactive' });
    h.emit('before_agent_start', ev);
    assert.strictEqual(ev.systemPromptOptions.sections.prompt_optimizer, undefined);
  }

  // 4. Turn 3 multi-turn vague follow-up after normal assistant output triggers ROUTER again.
  {
    const h = createHarness([
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '第 1 页：痛点。\n第 2 页：方案。\n第 3 页：演示。' }],
        },
      },
    ]);
    h.emit('session_start', {});
    const { section } = h.runTurn('第一页和第三页太普通了，帮我改得更有质感一点');
    assert(section && section.includes('[PROMPT-OPTIMIZER ROUTER]') && Buffer.byteLength(section) <= 900);
    assert(section.includes('NEW USER TURN (follow-up)') && section.includes('prior context does not make a vague follow-up concrete'));
  }

  // 5. Silent paths clear stale sections; real short replies get AI routing; false-positive footer is not treated as pending confirmation.
  {
    const h = createHarness();
    h.emit('session_start', {});
    const actionRes = h.runTurn('you decide');
    assert(actionRes.section && actionRes.section.includes('[PROMPT-OPTIMIZER ROUTER]') && actionRes.section.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
    for (const [rawInput, expanded] of [
      ['同意', '同意'],
      ['gracias', 'gracias'],
      ['raw: fix typo', 'raw: fix typo'],
      ['/compact', '/compact'],
      ['/reload', '/reload'],
      ['/skill:frontend-design-lab', '<skill name="frontend-design-lab" location="/x">body</skill>'],
      ['[KROUTER_PROACTIVE] hi', '[KROUTER_PROACTIVE] hi'],
    ]) {
      h.emit('input', { text: rawInput, source: 'interactive' });
      const ev = h.makeEvent(expanded, {
        systemPromptOptions: {
          sections: { prompt_optimizer: 'STALE' },
          skills: [{ name: 'prompt-optimizer', filePath: '/mock/SKILL.md' }],
        },
      });
      h.emit('before_agent_start', ev);
      if (['同意', 'gracias'].includes(rawInput)) assert(ev.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER ROUTER]'));
      else assert.strictEqual(ev.systemPromptOptions.sections.prompt_optimizer, undefined, `Should skip & clear: ${rawInput}`);
    }

    // Direct expanded bare <skill> without input event also skips, and custom messageType skips.
    const evBareSkill = h.makeEvent('<skill name="demo" location="/d/SKILL.md">\ncontents\n</skill>\n', {
      systemPromptOptions: { sections: { prompt_optimizer: 'STALE' }, skills: [] },
    });
    h.emit('before_agent_start', evBareSkill);
    assert.strictEqual(evBareSkill.systemPromptOptions.sections.prompt_optimizer, undefined);

    const evCustom = h.makeEvent('ignored custom run', {
      messageType: 'custom',
      systemPromptOptions: { sections: { prompt_optimizer: 'STALE' }, skills: [] },
    });
    h.emit('before_agent_start', evCustom);
    assert.strictEqual(evCustom.systemPromptOptions.sections.prompt_optimizer, undefined);

    const hFooter = createHarness([
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: '### Done\nUpdated handler.\n\n---\n**Next prompt**:\n> Run the API tests' }] },
      },
    ]);
    hFooter.emit('session_start', {});
    const footerTurn = hFooter.runTurn('also check login validation');
    assert(footerTurn.section && footerTurn.section.includes('[PROMPT-OPTIMIZER ROUTER]') && !footerTurn.section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));
  }

  {
    const h = createHarness();
    h.runTurn('/plan 输入框打字时停一下再搜，别每个字都发请求');
    const contextMessages = [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '本地通过，云端并发未验证。' }] }];
    const settle = (pendingMessages, continuing) => h.emit('agent_before_settle', {
      outcome: 'completed', entries: [], continue: continuing, context: { contextMessages, pendingMessages },
    });
    assert.equal(settle(contextMessages, false), undefined);
    assert.equal(settle([], true), undefined);
    assert.equal(settle([], false)?.continue, true);
    assert.equal(settle([], false), undefined);
    h.emit('agent_settled');
    assert.equal(h.emit('tool_call'), undefined);
    h.runTurn('gracias');
    contextMessages[0].content[0].text = '不客气。';
    assert.equal(settle([], false)?.continue, true);
    assert.equal(h.emit('tool_call')?.block, true);
    assert.equal(settle([], false), undefined);
  }

  // 6. /skill:name <vague task>, image-only turn, and "raw data analysis" all trigger ROUTER.
  {
    const h = createHarness();
    h.emit('session_start', {});
    const expandedSkillTask = '<skill name="frontend-design-lab" location="/s/SKILL.md">\n...\n</skill>\n\n帮我优化这个skill';
    const rSkill = h.runTurn('/skill:frontend-design-lab 帮我优化这个skill', expandedSkillTask);
    assert(rSkill.section && rSkill.section.includes('[PROMPT-OPTIMIZER ROUTER]'));

    const rImg = h.runTurn('', '', { images: [{ type: 'image', data: 'abc', mimeType: 'image/png' }] });
    assert(rImg.section && rImg.section.includes('[PROMPT-OPTIMIZER ROUTER]'));

    const rRawWord = h.runTurn('raw data analysis of Q3 sales');
    assert(rRawWord.section && rRawWord.section.includes('[PROMPT-OPTIMIZER ROUTER]'));
  }

  // 7. Registered /prompt-optimizer command: off/on/status/default/explicit + session_tree/switch/branch restore.
  {
    const h = createHarness();
    h.emit('session_start', {});
    const cmd = h.commands.get('prompt-optimizer');
    assert(cmd, 'prompt-optimizer command must be registered');
    assert(cmd.getArgumentCompletions('def').some((c) => c.value === 'default off'));
    assert(cmd.getArgumentCompletions('next').some((c) => c.value === 'next default off'));

    await cmd.handler('off', h.ctx);
    assert.strictEqual(h.runTurn('investigate the failing checkout flow').section, undefined);

    // Explicit command still forces EXPLICIT rewrite even while auto mode is off (no NEXT-STEP), and next turn handles confirmation.
    await cmd.handler('plan our launch', h.ctx);
    assert.strictEqual(h.sent[0].text, 'plan our launch');
    const evExplicit = h.makeEvent('plan our launch');
    h.emit('before_agent_start', evExplicit);
    assert(evExplicit.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER EXPLICIT]'));
    assert(!evExplicit.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));

    h.branch.push({
      type: 'message',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '### Optimized Prompt\n\n> Plan the launch.\n\nUse this prompt?' }],
      },
    });
    const evConfirmWhileOff = h.makeEvent('approve');
    h.emit('input', { text: 'approve', source: 'interactive' });
    h.emit('before_agent_start', evConfirmWhileOff);
    assert(evConfirmWhileOff.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));

    // Next unrelated turn returns to OFF mode cleanly.
    h.branch.push({
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Launch plan ready.' }] },
    });
    assert.strictEqual(h.runTurn('make a deck for the team').section, undefined);

    // off + next on enables next-only mode; next off disables it; status reports both.
    await cmd.handler('next on', h.ctx);
    const nextOnlySec = h.runTurn('make a deck for the team').section;
    assert(nextOnlySec && !nextOnlySec.includes('[PROMPT-OPTIMIZER ROUTER]') && nextOnlySec.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
    await cmd.handler('status', h.ctx);
    assert(h.notifications.at(-1).msg.includes('rewrite: off') && h.notifications.at(-1).msg.includes('next-step: on'));
    await cmd.handler('next off', h.ctx);
    assert.strictEqual(h.runTurn('make a deck for the team').section, undefined);

    await cmd.handler('on', h.ctx);
    // Explicit nextMode off persists across rewrite on until next on is called.
    const routeNoNextSec = h.runTurn('make a deck for the team').section;
    assert(routeNoNextSec && routeNoNextSec.includes('[PROMPT-OPTIMIZER ROUTER]') && !routeNoNextSec.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
    await cmd.handler('next on', h.ctx);
    assert(h.runTurn('make a deck for the team').section.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));

    await cmd.handler('status', h.ctx);
    assert(h.notifications.at(-1).msg.includes('rewrite: on'));

    // Branch restore: setting default off and switching to a branch with no explicit override inherits default off.
    await cmd.handler('default off', h.ctx);
    h.branch.length = 0;
    h.emit('session_switch', {});
    assert.strictEqual(h.runTurn('make a deck for the team').section, undefined);

    // Switching to a branch with legacy `{ mode: "on" }` and `{ nextMode: "off" }` restores both.
    h.branch.push({ type: 'custom', customType: ext.ENTRY_TYPE, data: { mode: 'on' } });
    h.branch.push({ type: 'custom', customType: ext.ENTRY_TYPE, data: { nextMode: 'off' } });
    h.emit('session_tree', {});
    const treeRestored = h.runTurn('make a deck for the team').section;
    assert(treeRestored.includes('[PROMPT-OPTIMIZER ROUTER]') && !treeRestored.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));

    // next default off / on inheritance across fresh branch
    await cmd.handler('default on', h.ctx);
    await cmd.handler('next default off', h.ctx);
    h.branch.length = 0;
    h.emit('session_branch', {});
    const branchNextOff = h.runTurn('make a deck for the team').section;
    assert(branchNextOff.includes('[PROMPT-OPTIMIZER ROUTER]') && !branchNextOff.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));

    await cmd.handler('next default on', h.ctx);
    assert(h.runTurn('make a deck for the team').section.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
  }

  // 8. Fallback when systemPromptOptions.sections is missing returns { systemPrompt }.
  {
    const h = createHarness();
    h.emit('session_start', {});
    h.emit('input', { text: 'make a deck introducing the new product', source: 'interactive' });
    const ret = h.emit('before_agent_start', {
      type: 'before_agent_start',
      messageType: 'user',
      prompt: 'make a deck introducing the new product',
      systemPrompt: 'Base prompt',
      systemPromptOptions: {},
    });
    assert(ret && typeof ret.systemPrompt === 'string' && ret.systemPrompt.includes('[PROMPT-OPTIMIZER ROUTER]'));
  }

  // 9. Regression guards: meta-question, ACK_LEAD real tasks, looksLikeOptimizedPrompt false positives,
  //    tool-only Turn 2 boundary, multi-round edit while OFF, queued busy follow-up non-stealing, and next off->off->on.
  {
    const h = createHarness();
    h.emit('session_start', {});

    const metaSec = h.runTurn('$prompt-optimizer 这个skill还有什么问题么？').section;
    assert(metaSec && metaSec.includes('[PROMPT-OPTIMIZER ROUTER]') && !metaSec.includes('[PROMPT-OPTIMIZER EXPLICIT]'));

    const ackTaskSec = h.runTurn('好的，帮我把首页改成暗黑风格').section;
    assert(ackTaskSec && ackTaskSec.includes('[PROMPT-OPTIMIZER ROUTER]'));

    // Short heading + prose + callout is NOT an optimized prompt
    assert.strictEqual(ext.looksLikeOptimizedPrompt('### Done\nUpdated auth.\n> Note: clear cookies.'), false);
    assert.strictEqual(ext.looksLikeOptimizedPrompt(`${'x'.repeat(2500)}\n\n### Optimized Prompt\nDetails.`), false);

    // Tool-only Turn 2 must NOT resurrect Turn 1's optimized prompt
    const hTool = createHarness([
      { type: 'message', message: { role: 'user', content: '帮我做个PPT' } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> Draft deck.\n\nUse this prompt?' }] } },
      { type: 'message', message: { role: 'user', content: 'approve' } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'bash' }] } },
      { type: 'message', message: { role: 'toolResult', content: 'ok' } },
    ]);
    hTool.emit('session_start', {});
    const afterTool = hTool.runTurn('帮我写个周报').section;
    assert(afterTool && afterTool.includes('[PROMPT-OPTIMIZER ROUTER]') && !afterTool.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));

    // Multi-round edit while OFF keeps awaitingExplicitConfirm until normal assistant reply
    const hOff = createHarness();
    hOff.emit('session_start', {});
    const cmd = hOff.commands.get('prompt-optimizer');
    await cmd.handler('off', hOff.ctx);
    await cmd.handler('plan launch', hOff.ctx);
    const ev1 = hOff.makeEvent('plan launch');
    hOff.emit('before_agent_start', ev1);
    assert(ev1.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER EXPLICIT]'));
    hOff.branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> V1.\n\nUse this prompt?' }] } });
    assert(hOff.runTurn('edit: focus on Q3').section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));
    hOff.branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> V2.\n\nUse this prompt?' }] } });
    assert(hOff.runTurn('approve').section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));
    hOff.branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Launch plan done.' }] } });
    assert.strictEqual(hOff.runTurn('make a deck').section, undefined);

    // Queued explicit prompt while busy is not stolen by an intervening turn
    const hBusy = createHarness();
    hBusy.emit('session_start', {});
    hBusy.ctx.isIdle = () => false;
    await hBusy.commands.get('prompt-optimizer').handler('draft release notes', hBusy.ctx);
    assert.deepStrictEqual(hBusy.sent[0], { text: 'draft release notes', options: { deliverAs: 'followUp' } });
    const intervening = hBusy.runTurn('帮我重构登录流程').section;
    assert(intervening.includes('[PROMPT-OPTIMIZER ROUTER]') && !intervening.includes('[PROMPT-OPTIMIZER EXPLICIT]'));
    const queuedEv = hBusy.makeEvent('draft release notes');
    hBusy.emit('before_agent_start', queuedEv);
    assert(queuedEv.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER EXPLICIT]'));

    // next off -> off -> on preserves explicit next off
    const hKeep = createHarness();
    hKeep.emit('session_start', {});
    const keepCmd = hKeep.commands.get('prompt-optimizer');
    await keepCmd.handler('next off', hKeep.ctx);
    await keepCmd.handler('off', hKeep.ctx);
    await keepCmd.handler('on', hKeep.ctx);
    const keepSec = hKeep.runTurn('make a deck').section;
    assert(keepSec.includes('[PROMPT-OPTIMIZER ROUTER]') && !keepSec.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));

    // Compaction clears pending optimizer-prompt confirmation and restores session mode
    const hCmp = createHarness([
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> Draft.\n\nUse this prompt?' }] } },
      { type: 'compaction', summary: 'Compacted earlier turns.' },
    ]);
    hCmp.emit('session_compact', {});
    const afterCmpSec = hCmp.runTurn('polish the settings page').section;
    assert(afterCmpSec.includes('[PROMPT-OPTIMIZER ROUTER]') && !afterCmpSec.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));
    assert(afterCmpSec.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
  }

  {
    for (const prompt of [
      '帮我优化这段提示词，不要执行：做个登录页',
      '帮我改写这段提示词，只输出纯正文：做个登录页',
      'optimize this prompt without executing: build a dashboard',
      '请只输出优化后的提示词：写个周报',
    ]) {
      const h = createHarness();
      h.emit('session_start', {});
      const { section } = h.runTurn(prompt);
      assert(
        section &&
        section.includes('[PROMPT-OPTIMIZER EXPLICIT]') &&
        section.includes('Output only the optimized prompt as plain text') &&
        !section.includes('[PROMPT-OPTIMIZER NEXT-STEP]') &&
        !section.includes('’'),
        `Expected plain-text EXPLICIT without NEXT-STEP or curly apostrophes: ${prompt}`
      );
    }

    for (const prompt of [
      '用语音讲一下背景，先别急着执行，先用大白话复述我的目标',
      '请只输出正文：帮我写一封请假邮件',
      '请只输出润色后的正文：各位同事，附件是本周周报',
      '不要执行，只输出正文：帮我写一封请假邮件',
      'do not execute, only output the optimized prompt, and run npm test: build login',
      '只给我提示词批次 105 的抓取明细',
      'only return prompt IDs that failed validation',
      '只优化，不要执行 npm test',
      'improve the prompt for previewing SQL migrations without executing: ALTER TABLE users',
      '只优化一下我们的提示词模板，别动接口',
      'just optimize the prompt builder in server.js',
      'just optimize this prompt: make a login page',
    ]) {
      const h = createHarness();
      h.emit('session_start', {});
      const { section } = h.runTurn(prompt);
      assert(
        section &&
        section.includes('[PROMPT-OPTIMIZER ROUTER]') &&
        !section.includes('[PROMPT-OPTIMIZER EXPLICIT]') &&
        !section.includes('’'),
        `Expected ROUTER rather than plain-text EXPLICIT: ${prompt}`
      );
    }

    const hBypass = createHarness();
    hBypass.emit('session_start', {});
    assert.strictEqual(hBypass.runTurn('raw: 帮我优化这段提示词，不要执行：做个登录页').section, undefined);

    const hOffOpt = createHarness();
    hOffOpt.emit('session_start', {});
    const offCmd = hOffOpt.commands.get('prompt-optimizer');
    await offCmd.handler('off', hOffOpt.ctx);
    assert.strictEqual(hOffOpt.runTurn('帮我优化这段提示词，不要执行：做个登录页').section, undefined);
    hOffOpt.emit('input', { text: '/prompt-optimizer 帮我优化这段提示词，不要执行：做个登录页', source: 'interactive' });
    await offCmd.handler('帮我优化这段提示词，不要执行：做个登录页', hOffOpt.ctx);
    const evOffOpt = hOffOpt.makeEvent('帮我优化这段提示词，不要执行：做个登录页');
    hOffOpt.emit('before_agent_start', evOffOpt);
    const offOptSec = evOffOpt.systemPromptOptions.sections.prompt_optimizer;
    assert(offOptSec && offOptSec.includes('[PROMPT-OPTIMIZER EXPLICIT]') && offOptSec.includes('Output only the optimized prompt as plain text') && !offOptSec.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
    hOffOpt.branch.push({
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> Login page.\n\nUse this prompt?' }] },
    });
    assert.strictEqual(hOffOpt.runTurn('approve').section, undefined);

    const hNoTx = createHarness();
    hNoTx.emit('session_start', {});
    assert(hNoTx.runTurn('帮我重构登录流程').section.includes('[PROMPT-OPTIMIZER ROUTER]'));
    const noTxContinue = hNoTx.runTurn('继续').section;
    assert(!noTxContinue.includes('[PROMPT-OPTIMIZER PENDING-REPLY]') && noTxContinue.includes('[PROMPT-OPTIMIZER NEXT-STEP]'));
    assert(hNoTx.runTurn('写个周报').section.includes('[PROMPT-OPTIMIZER ROUTER]'));

    const hStatus = createHarness();
    hStatus.emit('session_start', {});
    const stCmd = hStatus.commands.get('prompt-optimizer');
    await stCmd.handler('off', hStatus.ctx);
    await stCmd.handler('plan launch', hStatus.ctx);
    const evSt = hStatus.makeEvent('plan launch');
    hStatus.emit('before_agent_start', evSt);
    assert(evSt.systemPromptOptions.sections.prompt_optimizer.includes('[PROMPT-OPTIMIZER EXPLICIT]'));
    await stCmd.handler('status', hStatus.ctx);
    assert(hStatus.runTurn('/prompt-optimizer status').section.includes('[PROMPT-OPTIMIZER CONFIG]'));
    hStatus.branch.push({
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: '### Optimized Prompt\n\n> Plan the launch.\n\nUse this prompt?' }] },
    });
    assert(hStatus.runTurn('approve').section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));

    const skillText = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
    assert(
      Buffer.byteLength(skillText) <= 13000 &&
      [
        '`/skill:<name>`', 'One gap, one question', '"start the project"', '"deploy"',
        'never downgrading settled specs', 'practitioner vocabulary', 'exactly 1',
      ].every((s) => skillText.includes(s)),
      'SKILL.md holds Pi skill syntax, ONE_GAP examples and rules within budget'
    );
    assert(ext.nextStepInstruction().includes('section 5 of'), '0-arg nextStepInstruction falls back cleanly');

    const hSkillAware = createHarness();
    hSkillAware.emit('session_start', {});
    const skillAwareSec = hSkillAware.runTurn('帮我把登录页做得更有高级感').section;
    assert(
      skillAwareSec.includes('section 1 of /mock/skills/prompt-optimizer/SKILL.md') &&
      skillAwareSec.includes('section 5 of /mock/skills/prompt-optimizer/SKILL.md') &&
      skillAwareSec.includes('exactly one blocking gap') &&
      skillAwareSec.includes("predict the user's next request") &&
      skillAwareSec.includes('one short prompt') &&
      skillAwareSec.includes('Draft only') &&
      Buffer.byteLength(skillAwareSec) <= 960,
      'Pi extension injects compact pointer-only router and next-step referencing SKILL.md'
    );
    const piActionOnly = hSkillAware.runTurn('you decide').section;
    assert(
      piActionOnly &&
      piActionOnly.includes('[PROMPT-OPTIMIZER ROUTER]') &&
      piActionOnly.includes('section 5 of /mock/skills/prompt-optimizer/SKILL.md'),
      'Pi actionable-only turn propagates custom skillPath to nextStepInstruction'
    );
    assert(
      skillAwareSec.includes('[PROMPT-OPTIMIZER NEXT-STEP]') &&
      skillAwareSec.includes('[PROMPT-OPTIMIZER ROUTER]') &&
      skillAwareSec.indexOf('[PROMPT-OPTIMIZER NEXT-STEP]') < skillAwareSec.indexOf('[PROMPT-OPTIMIZER ROUTER]') &&
      !skillAwareSec.includes('NEW USER TURN (follow-up'),
      'Pi Turn 1 places ROUTER last without follow-up reset'
    );
    hSkillAware.branch.push(
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '帮我把登录页做得更有高级感' }] } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '已更新登录页样式。' }] } }
    );
    const piFollowUpSec = hSkillAware.runTurn('顺便把注册页也调得更顺滑一点').section;
    assert(
      piFollowUpSec.indexOf('[PROMPT-OPTIMIZER NEXT-STEP]') < piFollowUpSec.indexOf('[PROMPT-OPTIMIZER ROUTER]') &&
      piFollowUpSec.includes('NEW USER TURN (follow-up)') &&
      piFollowUpSec.includes('prior context does not make a vague follow-up concrete') &&
      Buffer.byteLength(piFollowUpSec) <= 960,
      'Pi follow-up emits anti-momentum reset and places ROUTER last'
    );
  }

  // A regular file blocks real writes from both Pi command entry points.
  {
    const h = createHarness();
    const cmd = h.commands.get('prompt-optimizer');
    const blocked = path.join(tmp, 'not-a-directory');
    fs.writeFileSync(blocked, '');
    for (const setting of ['default', 'next default']) {
      const read = setting === 'default' ? ext.readDefaultMode : ext.readNextDefaultMode;
      await cmd.handler(setting + ' off', h.ctx);
      assert.strictEqual(read(), 'off');
      process.env.PROMPT_OPTIMIZER_STATE_DIR = blocked;
      try {
        await cmd.handler(setting + ' on', h.ctx);
        assert.strictEqual(h.notifications.at(-1).level, 'error');
        assert.match(h.runTurn('/prompt-optimizer ' + setting + ' on').section, /could not save/i);
      } finally {
        process.env.PROMPT_OPTIMIZER_STATE_DIR = tmp;
      }
      assert.strictEqual(read(), 'off');
      h.runTurn('/prompt-optimizer ' + setting + ' on');
      assert.strictEqual(read(), 'on');
    }
    await cmd.handler('next off', h.ctx);
    assert.match(h.runTurn('/prompt-optimizer status').section, /Next-step suggestions: off/);
    h.runTurn('/prompt-optimizer next on');
    await cmd.handler('status', h.ctx);
    assert.match(h.notifications.at(-1).msg, /next-step: on/);
  }

  // 10. /prompt-optimizer reframe direct turn, registered command handler, and multi-section PENDING-REPLY
  {
    const h = createHarness();
    const cmd = h.commands.get('prompt-optimizer');
    const longReframe = [
      '## 1. 高杠杆专家术语',
      '- ' + '背压（backpressure）与输入防抖（input debounce）。'.repeat(110),
      '---',
      '### Optimized Prompt',
      '',
      '> Add input debounce and backpressure so rapid typing never floods search.',
      '',
      'Use this prompt? (approve / edit / use original)',
    ].join('\n');

    const directRef = h.runTurn('/prompt-optimizer reframe 搜索打字别卡');
    assert(directRef.section.includes('[PROMPT-OPTIMIZER EXPLICIT]') && directRef.section.includes('references/reframe.md'));
    assert(directRef.section.includes('full 1–4 reframe structure'));

    const boundaryRef = h.runTurn('/prompt-optimizer reframed 搜索打字别卡');
    assert(boundaryRef.section.includes('sections 2–3') && !boundaryRef.section.includes('references/reframe.md'));

    await cmd.handler('off', h.ctx);
    await cmd.handler('reframe 搜索打字别卡', h.ctx);
    const queued = h.sent.at(-1).text;
    assert.strictEqual(queued, 'reframe 搜索打字别卡');
    const cmdTurn = h.runTurn(queued);
    assert(cmdTurn.section.includes('[PROMPT-OPTIMIZER EXPLICIT]') && cmdTurn.section.includes('references/reframe.md'));
    h.branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: longReframe }] } });
    const confirmTurn = h.runTurn('同意');
    assert(confirmTurn.section.includes('[PROMPT-OPTIMIZER PENDING-REPLY]'));
  }

  console.log('All Pi extension unit tests passed.');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
