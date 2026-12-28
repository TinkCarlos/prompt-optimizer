#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROUTER_LINE_RE = /^\s*`\$\{lead\}Before any tool decide \(section 1 of \$\{skillPath\}\)\. ([^`]*) Wait\.`,\s*$/;

function defaultTargets(home = os.homedir()) {
  return [
    {
      name: 'agents',
      file: path.join(home, '.agents', 'hooks', 'prompt-optimizer-policy.cjs'),
      sibling: path.join(home, '.agents', 'hooks', 'prompt-optimizer-hook.js'),
    },
    {
      name: 'gemini',
      file: path.join(home, '.gemini', 'config', 'hooks', 'prompt-optimizer-policy.cjs'),
      sibling: path.join(home, '.gemini', 'config', 'hooks', 'prompt-optimizer-agy.js'),
    },
    {
      name: 'pi',
      file: path.join(home, '.pi', 'agent', 'extensions', 'prompt-optimizer-policy.cjs'),
      sibling: path.join(home, '.pi', 'agent', 'extensions', 'prompt-optimizer.js'),
    },
  ];
}

function isRouterWordingOnly(repoLine, installedLine) {
  const rm = repoLine.match(ROUTER_LINE_RE);
  const im = installedLine.match(ROUTER_LINE_RE);
  return Boolean(
    rm && im &&
    !rm[1].includes('${') && !im[1].includes('${') &&
    !rm[1].includes('\\') && !im[1].includes('\\')
  );
}

function checkFile(repoText, target, { strict = false } = {}) {
  if (!fs.existsSync(target.file)) {
    if (target.sibling && !fs.existsSync(target.sibling)) {
      return { ok: true, status: 'SKIP', detail: 'not installed', diffs: [] };
    }
    return { ok: false, status: 'MISSING', detail: target.file, diffs: [] };
  }

  const instText = fs.readFileSync(target.file, 'utf8');
  if (instText === repoText) {
    return { ok: true, status: 'OK', detail: 'identical', diffs: [] };
  }

  const repoLines = repoText.split('\n');
  const instLines = instText.split('\n');
  if (repoLines.length !== instLines.length) {
    let firstDiff = 1;
    while (firstDiff <= Math.min(repoLines.length, instLines.length) && repoLines[firstDiff - 1] === instLines[firstDiff - 1]) {
      firstDiff++;
    }
    return {
      ok: false,
      status: 'DRIFT',
      detail: `line count mismatch (installed ${instLines.length} vs repo ${repoLines.length}, first diff L${firstDiff})`,
      diffs: [],
    };
  }

  const diffs = [];
  for (let i = 0; i < repoLines.length; i++) {
    if (repoLines[i] !== instLines[i]) {
      diffs.push({ line: i + 1, repo: repoLines[i], installed: instLines[i] });
    }
  }

  const singleRouterLine = repoLines.filter((l) => ROUTER_LINE_RE.test(l)).length === 1;
  const wordingOnly = singleRouterLine && diffs.every((d) => isRouterWordingOnly(d.repo, d.installed));
  const linesLabel = diffs.map((d) => `L${d.line}`).join(', ');
  if (wordingOnly && !strict) {
    return { ok: true, status: 'OK', detail: `local router wording only: ${linesLabel}`, diffs: [] };
  }
  return {
    ok: false,
    status: 'DRIFT',
    detail: wordingOnly ? `router wording: ${linesLabel}` : linesLabel,
    diffs,
  };
}

function main(argv) {
  let strict = false;
  let repoFile = path.join(__dirname, '..', 'hooks', 'prompt-optimizer-policy.cjs');
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--repo') {
      if (i + 1 >= argv.length) {
        process.stderr.write('check-installed-policy: --repo requires a path\n');
        return 1;
      }
      repoFile = argv[++i];
    } else if (arg.startsWith('--')) {
      process.stderr.write(`check-installed-policy: unknown flag ${arg}\n`);
      return 1;
    } else {
      positional.push(arg);
    }
  }

  if (!fs.existsSync(repoFile)) {
    process.stderr.write(`check-installed-policy: repo policy missing: ${repoFile}\n`);
    return 1;
  }

  const repoText = fs.readFileSync(repoFile, 'utf8');
  const targets = positional.length
    ? positional.map((file) => ({ name: path.basename(path.dirname(file)) + '/' + path.basename(file), file }))
    : defaultTargets();

  let exitCode = 0;
  for (const target of targets) {
    const res = checkFile(repoText, target, { strict });
    process.stdout.write(`${target.name}: ${res.status} (${res.detail})\n`);
    for (const d of res.diffs.slice(0, 10)) {
      process.stdout.write(`  L${d.line} - installed: ${d.installed}\n`);
      process.stdout.write(`  L${d.line} + repo:      ${d.repo}\n`);
    }
    if (res.diffs.length > 10) {
      process.stdout.write(`  ... (+${res.diffs.length - 10} more differing lines)\n`);
    }
    if (!res.ok) exitCode = 1;
  }
  return exitCode;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { checkFile, isRouterWordingOnly, main, defaultTargets };
