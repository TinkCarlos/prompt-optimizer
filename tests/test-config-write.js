'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

for (const host of ['claude', 'codex', 'agy']) {
  test(host + ' reports configuration only after a successful write', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'po-config-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const blocked = path.join(dir, 'not-a-directory');
    fs.writeFileSync(blocked, '');
    const agy = host === 'agy';
    const hook = path.join(__dirname, '..', 'hooks', agy ? 'prompt-optimizer-agy.js' : 'prompt-optimizer-hook.js');
    let turn = 0;
    function command(arg, state = dir) {
      const prompt = '/prompt-optimizer ' + arg;
      const payload = agy
        ? { conversationId: host, initialNumSteps: ++turn, lastUserInput: prompt }
        : { session_id: host, turn_id: host === 'codex' ? String(++turn) : undefined, hook_event_name: 'UserPromptSubmit', prompt };
      const output = execFileSync(process.execPath, [hook, agy ? 'prompt' : host], {
        input: JSON.stringify(payload), encoding: 'utf8',
        env: { ...process.env, PROMPT_OPTIMIZER_STATE_DIR: state, AGY_HOOK_STATE_DIR: state },
      });
      const reply = JSON.parse(output);
      return agy ? reply.injectSteps[0].systemMessage.systemMessage : reply.hookSpecificOutput.additionalContext;
    }

    for (const arg of ['default off', 'next default off', 'off', 'next off']) {
      const error = command(arg, blocked);
      assert.match(error, /could not save/i, arg);
      assert.doesNotMatch(error, /now OFF|will now default/i, arg);
      assert.match(command(arg), /now OFF|will now default/i, arg);
    }
    assert.match(command('status'), /Rewrite: off \(default: off\).*Next-step suggestions: off \(default: off\)/);
    command('on');
    command('next on');
    assert.match(command('status'), /Rewrite: on \(default: off\).*Next-step suggestions: on \(default: off\)/);
  });
}

test('pi reports configuration only after a successful write', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'po-pi-config-'));
  const prevStateDir = process.env.PROMPT_OPTIMIZER_STATE_DIR;
  t.after(() => {
    if (prevStateDir === undefined) delete process.env.PROMPT_OPTIMIZER_STATE_DIR;
    else process.env.PROMPT_OPTIMIZER_STATE_DIR = prevStateDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.PROMPT_OPTIMIZER_STATE_DIR = dir;

  const ext = require(path.join(__dirname, '..', 'hooks', 'prompt-optimizer-pi.js'));
  const handlers = new Map();
  const commands = new Map();
  const branch = [];
  const notifications = [];
  let appendError = null;
  const pi = {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    registerCommand(name, spec) { commands.set(name, spec); },
    appendEntry(customType, data) {
      if (appendError) throw appendError;
      branch.push({ type: 'custom', customType, data });
    },
    sendUserMessage() {},
  };
  ext(pi);
  const ctx = {
    sessionManager: { getBranch: () => branch, getEntries: () => branch },
    ui: { notify(msg, level) { notifications.push({ msg, level }); } },
    isIdle: () => true,
  };
  const cmd = commands.get('prompt-optimizer');
  function runTurn(arg) {
    const ev = {
      type: 'before_agent_start',
      messageType: 'user',
      prompt: '/prompt-optimizer ' + arg,
      systemPrompt: 'Base',
      systemPromptOptions: { sections: {}, skills: [{ name: 'prompt-optimizer', filePath: '/mock/SKILL.md' }] },
    };
    for (const fn of handlers.get('before_agent_start') || []) fn(ev, ctx);
    return ev.systemPromptOptions.sections.prompt_optimizer || '';
  }

  // 1. Default file writes blocked by non-directory state path
  const blocked = path.join(dir, 'not-a-directory');
  fs.writeFileSync(blocked, '');
  process.env.PROMPT_OPTIMIZER_STATE_DIR = blocked;
  for (const arg of ['default off', 'next default off']) {
    await cmd.handler(arg, ctx);
    assert.strictEqual(notifications.at(-1).level, 'error', arg);
    assert.match(notifications.at(-1).msg, /could not save/i, arg);
    assert.doesNotMatch(notifications.at(-1).msg, /set to off|will now default/i, arg);
    const sec = runTurn(arg);
    assert.match(sec, /could not save/i, arg);
    assert.doesNotMatch(sec, /will now default/i, arg);
  }

  // 2. Rename failure (target is a directory) must report failure and leave no orphan .tmp-* files
  const renameDir = path.join(dir, 'rename-blocked');
  fs.mkdirSync(path.join(renameDir, 'default-mode.txt'), { recursive: true });
  process.env.PROMPT_OPTIMIZER_STATE_DIR = renameDir;
  await cmd.handler('default off', ctx);
  assert.strictEqual(notifications.at(-1).level, 'error', 'EISDIR handler error');
  assert.match(notifications.at(-1).msg, /could not save/i, 'EISDIR message');
  assert.deepStrictEqual(
    fs.readdirSync(renameDir).filter((name) => name.includes('.tmp-')),
    [],
    'atomicWrite cleans up temp file after rename failure'
  );

  // 3. Session-level writes failing in pi.appendEntry (Error with code and non-Error throw)
  process.env.PROMPT_OPTIMIZER_STATE_DIR = dir;
  for (const [label, err, expectedCode] of [
    ['EACCES', Object.assign(new Error('denied'), { code: 'EACCES' }), 'EACCES'],
    ['non-Error', 'disk full', 'Error'],
  ]) {
    appendError = err;
    for (const arg of ['off', 'next off']) {
      const beforeLen = branch.length;
      await cmd.handler(arg, ctx);
      assert.strictEqual(notifications.at(-1).level, 'error', `${label}:${arg}`);
      assert.match(notifications.at(-1).msg, new RegExp(`Could not save settings \\(${expectedCode}\\)`), `${label}:${arg}`);
      assert.doesNotMatch(notifications.at(-1).msg, /OFF for this session/i, `${label}:${arg}`);
      const sec = runTurn(arg);
      assert.match(sec, new RegExp(`Could not save settings \\(${expectedCode}\\)`), `${label}:${arg}`);
      assert.doesNotMatch(sec, /now OFF/i, `${label}:${arg}`);
      assert.strictEqual(branch.length, beforeLen, `${label}:${arg} must not mutate branch`);
    }
  }
  appendError = null;

  // 4. Writable recovery persists defaults and session overrides accurately
  for (const arg of ['default off', 'next default off', 'off', 'next off']) {
    assert.match(runTurn(arg), /now OFF|will now default/i, arg);
  }
  assert.match(runTurn('status'), /Rewrite: off \(default: off\).*Next-step suggestions: off \(default: off\)/);
  runTurn('on');
  runTurn('next on');
  assert.match(runTurn('status'), /Rewrite: on \(default: off\).*Next-step suggestions: on \(default: off\)/);
});
