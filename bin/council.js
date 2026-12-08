#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig, validate, withLead } from '../src/config.js';
import { runMember, checkMembers } from '../src/members.js';
import { runCouncil } from '../src/council.js';
import { askForFeedback } from '../src/feedback.js';
import { renderTranscript, saveTranscript, usageSummary } from '../src/transcript.js';
import { startMcpServer } from '../src/mcp.js';
import { installDesktop, renderCommand, leadInstallArgv, stableNodePath } from '../src/install.js';
import { spawnSync } from 'node:child_process';

const USAGE = `Usage:
  council feedback "question" [options]   One call to each feedback member (default: codex, gemini). No chair, no debate.
  council "question" [options]            Full council: answers, consensus check, bounded debate, final answer.
  council doctor                          Check that each member's CLI can be found (no model calls).
  council install-command [--force]       Install the /council command for Claude Code.
  council install-desktop [--force]       Add council as a tool in the Claude desktop app's chat.
  council install-lead codex|gemini       Let Codex or the Antigravity CLI lead and ask the others.
  council mcp [--as <lead>]               Run as an MCP server over stdio (what the installers set up).

Options:
  -c, --context <file>   Add a file as context (repeatable). Use - for stdin.
      --view <file>      (feedback) The asking assistant's current view, for the others to critique.
  -m, --members <list>   Comma-separated members to ask, e.g. gemini or codex,gemini
      --as <lead>        The model asking. It is left out, and feedback goes to all the others.
  -r, --rounds <n>       (full council) Debate rounds after the first answers
      --chair <name>     (full council) Member who checks consensus and writes the final answer
      --config <file>    Extra config file to merge over the defaults
  -q, --quiet            Print only the replies or final answer
  -h, --help             Show this help`;

function readContext(paths) {
  return paths
    .map((path) => {
      const body = path === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
      return `### ${path === '-' ? 'stdin' : path}\n${body.trim()}`;
    })
    .join('\n\n');
}

function pickMembers(config, list) {
  const wanted = list.split(',').map((s) => s.trim());
  const unknown = wanted.filter((n) => !config.members[n]);
  if (unknown.length) throw new Error(`Unknown member(s): ${unknown.join(', ')}`);
  return wanted;
}

function applyOverrides(config, values, feedback) {
  config = withLead(config, values.as);
  if (values.members) {
    const wanted = pickMembers(config, values.members);
    if (feedback) {
      if (wanted.includes(config.lead)) throw new Error(`"${config.lead}" is the lead, so it can't also give feedback.`);
      config.feedbackMembers = wanted;
    } else {
      config.members = Object.fromEntries(wanted.map((n) => [n, config.members[n]]));
      if (!config.members[config.chair]) config.chair = wanted[0];
    }
  }
  if (values.chair) config.chair = values.chair;
  if (values.rounds !== undefined) {
    const rounds = Number(values.rounds);
    if (!Number.isInteger(rounds) || rounds < 0) throw new Error('--rounds must be a whole number.');
    config.debateRounds = rounds;
  }
  return config;
}

// Checks that every member's CLI can be found. Makes no model calls.
function doctor(config) {
  const results = checkMembers(config.members);
  for (const r of results) {
    console.log(r.path ? `ok       ${r.name}: ${r.path}` : `missing  ${r.name}: "${r.command}". ${r.hint}`);
  }
  const feedbackOk = config.feedbackMembers.every((n) => results.find((r) => r.name === n).path);
  console.log(feedbackOk ? '\nFeedback mode is ready.' : '\nFeedback mode needs the missing members above.');
  if (!feedbackOk) process.exitCode = 1;
}

// Writes the /council slash command into Claude Code's user commands folder,
// pointing at this script by absolute path.
function installCommand(force) {
  const binPath = fileURLToPath(import.meta.url);
  const source = join(dirname(binPath), '..', 'claude', 'commands', 'council.md');
  const target = join(homedir(), '.claude', 'commands', 'council.md');
  if (existsSync(target) && !force) {
    throw new Error(`${target} already exists. Re-run with --force to replace it.`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, renderCommand(readFileSync(source, 'utf8'), binPath));
  console.log(`Installed /council to ${target}`);
}

// Registers council as an MCP server inside another CLI (Codex or Antigravity),
// so that CLI can lead and ask the others. Uses the member's own configured
// binary, so it is the same program council already calls.
function installLead(lead, config) {
  const supported = ['codex', 'gemini'];
  if (!supported.includes(lead)) throw new Error(`Usage: council install-lead ${supported.join('|')}`);
  const [{ path: cliPath, hint }] = checkMembers({ [lead]: config.members[lead] });
  if (!cliPath) throw new Error(`Can't find the ${lead} CLI. ${hint}`);
  const argv = leadInstallArgv(lead, { cliPath, nodePath: stableNodePath(), binPath: fileURLToPath(import.meta.url), pathEnv: process.env.PATH });
  const { status } = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });
  if (status !== 0) throw new Error(`${cliPath} mcp add failed (exit ${status}).`);
  const others = withLead(config, lead).feedbackMembers.join(', ');
  console.log(`\n${lead} can now ask ${others} for feedback. Start a new ${lead} session to load it.`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      context: { type: 'string', short: 'c', multiple: true, default: [] },
      view: { type: 'string' },
      members: { type: 'string', short: 'm' },
      rounds: { type: 'string', short: 'r' },
      chair: { type: 'string' },
      config: { type: 'string' },
      quiet: { type: 'boolean', short: 'q', default: false },
      force: { type: 'boolean', default: false },
      as: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (positionals[0] === 'doctor') return doctor(validate(loadConfig(values.config)));
  if (positionals[0] === 'install-command') return installCommand(values.force);
  if (positionals[0] === 'mcp') {
    return startMcpServer({
      loadConfig: () => validate(withLead(loadConfig(values.config), values.as)),
      makeRun: (config) => (name, member, prompt) => runMember(name, member, prompt, config),
    });
  }
  if (positionals[0] === 'install-lead') return installLead(positionals[1], validate(loadConfig(values.config)));
  if (positionals[0] === 'install-desktop') {
    const { path, backup } = installDesktop({ binPath: fileURLToPath(import.meta.url), force: values.force });
    console.log(`Added council to ${path}${backup ? `\nBackup of the previous file: ${backup}` : ''}`);
    console.log('Quit and reopen the Claude desktop app to load it.');
    return;
  }

  const feedback = positionals[0] === 'feedback';
  const question = (feedback ? positionals.slice(1) : positionals).join(' ');
  if (values.help || !question) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }

  // Re-check limits after CLI overrides, so --rounds cannot exceed the configured ceiling.
  const config = validate(applyOverrides(loadConfig(values.config), values, feedback));
  const context = readContext(values.context);
  const log = values.quiet ? () => {} : (msg) => console.error(msg);
  const run = (name, member, prompt) => runMember(name, member, prompt, config);

  if (feedback) {
    if (values.view && !existsSync(values.view)) throw new Error(`--view file not found: ${values.view}`);
    const view = values.view ? readFileSync(values.view, 'utf8').trim() : '';
    const { body, footer } = await askForFeedback({ question, context, view, config, run, log });
    console.log(body);
    log(footer);
    return;
  }

  const result = await runCouncil({ question, context, config, run, log });
  const file = saveTranscript(config, renderTranscript({ question, context, result }));
  console.log(result.final);
  log(`\n${result.agreedEarly ? 'Agreed after round 1. ' : ''}${usageSummary(result.calls)}. Transcript: ${file}`);
}

main().catch((err) => {
  console.error(`council: ${err.message}`);
  process.exit(1);
});
