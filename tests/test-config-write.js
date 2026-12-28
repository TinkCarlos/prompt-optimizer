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
