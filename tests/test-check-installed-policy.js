#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-installed-policy.js');
const REPO_POLICY = path.join(__dirname, '..', 'hooks', 'prompt-optimizer-policy.cjs');
const ROUTER_PREFIX = '`${lead}Before any tool decide (section 1 of ${skillPath}). ';

function run(args, env = process.env) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'po-check-installed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function replaceRouterBody(text, newBody) {
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => l.includes(ROUTER_PREFIX));
  assert.ok(idx >= 0, 'expected router line in repo policy');
  lines[idx] = `    ${ROUTER_PREFIX}${newBody} Wait.\`,`;
  return { text: lines.join('\n'), line: idx + 1 };
}

test('identical copy passes with OK (identical)', (t) => {
  const dir = makeTemp(t);
  const copy = path.join(dir, 'policy.cjs');
  fs.copyFileSync(REPO_POLICY, copy);
  const res = run(['--repo', REPO_POLICY, copy]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /OK \(identical\)/);
});

test('router wording-only diff passes by default and fails under --strict', (t) => {
  const dir = makeTemp(t);
  const repoText = fs.readFileSync(REPO_POLICY, 'utf8');
  const { text: localText, line } = replaceRouterBody(repoText, 'SKIP simple asks. REWRITE vague asks.');
  const copy = path.join(dir, 'policy.cjs');
  fs.writeFileSync(copy, localText, 'utf8');

  const normal = run(['--repo', REPO_POLICY, copy]);
  assert.equal(normal.status, 0);
  assert.match(normal.stdout, new RegExp(`OK \\(local router wording only: L${line}\\)`));

  const strict = run(['--strict', '--repo', REPO_POLICY, copy]);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, new RegExp(`DRIFT \\(router wording: L${line}\\)`));
});

test('template interpolation or backtick injection in router line is rejected as DRIFT', (t) => {
  const dir = makeTemp(t);
  const repoText = fs.readFileSync(REPO_POLICY, 'utf8');
  for (const evil of [
    'SKIP. ${process.exit(1)}',
    'SKIP. ` + evil() + `',
    'SKIP. \\u0024{x}',
  ]) {
    const { text: evilText, line } = replaceRouterBody(repoText, evil);
    const copy = path.join(dir, 'evil.cjs');
    fs.writeFileSync(copy, evilText, 'utf8');
    const res = run(['--repo', REPO_POLICY, copy]);
    assert.equal(res.status, 1, evil);
    assert.match(res.stdout, new RegExp(`DRIFT \\(L${line}\\)`), evil);
  }
});

test('logic/regex drift and line deletion/insertion report DRIFT with exit 1', (t) => {
  const dir = makeTemp(t);
  const repoText = fs.readFileSync(REPO_POLICY, 'utf8');
  const drifted = repoText.replace('[^“”\\n]*', '[^”\\n]*');
  assert.notEqual(drifted, repoText);
  const copy = path.join(dir, 'drift.cjs');
  fs.writeFileSync(copy, drifted, 'utf8');
  const resDrift = run(['--repo', REPO_POLICY, copy]);
  assert.equal(resDrift.status, 1);
  assert.match(resDrift.stdout, /DRIFT \(L\d+\)/);

  const extraLine = repoText + '\n// extra\n';
  fs.writeFileSync(copy, extraLine, 'utf8');
  const resLen = run(['--repo', REPO_POLICY, copy]);
  assert.equal(resLen.status, 1);
  assert.match(resLen.stdout, /line count mismatch/);
});

test('missing target semantics: explicit MISSING (1), missing repo (1), uninstalled default SKIP (0), installed-host missing default MISSING (1)', (t) => {
  const dir = makeTemp(t);
  const missingRepo = path.join(dir, 'no-repo.cjs');
  assert.equal(run(['--repo', missingRepo, REPO_POLICY]).status, 1);

  const missingExplicit = path.join(dir, 'missing.cjs');
  const resExplicit = run(['--repo', REPO_POLICY, missingExplicit]);
  assert.equal(resExplicit.status, 1);
  assert.match(resExplicit.stdout, /MISSING/);

  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const env = { ...process.env, HOME: fakeHome };
  const resUninstalled = run(['--repo', REPO_POLICY], env);
  assert.equal(resUninstalled.status, 0);
  assert.match(resUninstalled.stdout, /agents: SKIP \(not installed\)/);
  assert.match(resUninstalled.stdout, /gemini: SKIP \(not installed\)/);
  assert.match(resUninstalled.stdout, /pi: SKIP \(not installed\)/);
  assert.equal(run(['--strict', '--repo', REPO_POLICY], env).status, 0);

  // When host entry exists without policy copy (note Pi entry is prompt-optimizer.js)
  const piDir = path.join(fakeHome, '.pi', 'agent', 'extensions');
  fs.mkdirSync(piDir, { recursive: true });
  fs.writeFileSync(path.join(piDir, 'prompt-optimizer.js'), '// stub\n', 'utf8');
  const resMissingPi = run(['--repo', REPO_POLICY], env);
  assert.equal(resMissingPi.status, 1);
  assert.match(resMissingPi.stdout, /pi: MISSING/);
});
