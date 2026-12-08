import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { runCouncil, runFeedback, parseConsensus, parseVerdict } from '../src/council.js';
import { validate, mergeConfigs } from '../src/config.js';
import { fillCommand, runMember, checkMembers } from '../src/members.js';
import { renderCommand } from '../src/install.js';

const member = { cmd: ['fake', '{prompt}'] };
const baseConfig = {
  chair: 'a',
  debateRounds: 1,
  maxDebateRounds: 2,
  answerWords: 50,
  debateWords: 50,
  finalWords: 50,
  members: { a: member, b: member, c: member },
};

// A fake runner: `reply(name, prompt)` decides what each member says.
function fakeRun(reply) {
  const calls = [];
  const run = async (name, _member, prompt) => {
    calls.push({ name, prompt });
    const out = reply(name, prompt);
    return out instanceof Error ? { name, text: '', error: out.message, seconds: 0 } : { name, text: out, error: null, seconds: 0 };
  };
  return { run, calls };
}

const isConsensus = (p) => p.includes('substantially agree');
const isFinal = (p) => p.includes('write its final answer');
const isDebate = (p) => p.includes('The council disagrees');

test('stops after one consensus check when members agree (4 calls for 3 members)', async () => {
  const { run, calls } = fakeRun((name, p) =>
    isConsensus(p) ? 'CONSENSUS: yes\nFINAL:\nDECISION: use Postgres' : `VERDICT: use Postgres (${name})`,
  );
  const result = await runCouncil({ question: 'db?', config: baseConfig, run });
  assert.equal(calls.length, 4);
  assert.equal(result.agreedEarly, true);
  assert.equal(result.final, 'DECISION: use Postgres');
});

test('debates only once and then writes a final answer (8 calls for 3 members)', async () => {
  const { run, calls } = fakeRun((name, p) => {
    if (isConsensus(p)) return 'CONSENSUS: no\nDISPUTES:\n- Postgres vs SQLite';
    if (isFinal(p)) return 'DECISION: Postgres, but SQLite for the prototype';
    return `VERDICT: ${name === 'a' ? 'Postgres' : 'SQLite'}`;
  });
  const result = await runCouncil({ question: 'db?', config: baseConfig, run });
  assert.equal(calls.length, 8);
  assert.equal(result.rounds.length, 2);
  assert.equal(result.agreedEarly, false);
  assert.match(result.final, /SQLite for the prototype/);
  // The debate prompt carries the disputes and the others' verdicts, not their full answers.
  const debate = calls.find((c) => isDebate(c.prompt) && c.name === 'b');
  assert.match(debate.prompt, /Postgres vs SQLite/);
  assert.match(debate.prompt, /- a: Postgres/);
});

test('zero debate rounds goes straight from answers to the final answer', async () => {
  const { run, calls } = fakeRun((_n, p) => (isFinal(p) ? 'DECISION: x' : 'VERDICT: x'));
  await runCouncil({ question: 'q', config: { ...baseConfig, debateRounds: 0 }, run });
  assert.equal(calls.length, 4);
  assert.equal(calls.filter((c) => isConsensus(c.prompt)).length, 0);
});

test('a failed member is skipped, and a failed chair falls back to the next member', async () => {
  const { run, calls } = fakeRun((name, p) => {
    if (name === 'a') return new Error('quota exceeded');
    if (isConsensus(p)) return 'CONSENSUS: yes\nFINAL:\nDECISION: ok';
    return 'VERDICT: ok';
  });
  const result = await runCouncil({ question: 'q', config: baseConfig, run });
  assert.equal(result.final, 'DECISION: ok');
  assert.deepEqual(result.rounds[0].map((a) => a.name), ['b', 'c']);
  const consensusCalls = calls.filter((c) => isConsensus(c.prompt)).map((c) => c.name);
  assert.deepEqual(consensusCalls, ['a', 'b']);
});

test('fails clearly when fewer than two members answer', async () => {
  const { run } = fakeRun((name) => (name === 'a' ? 'VERDICT: x' : new Error('down')));
  await assert.rejects(runCouncil({ question: 'q', config: baseConfig, run }), /Fewer than two members/);
});

test('a member that fails mid-debate keeps its previous position', async () => {
  const { run } = fakeRun((name, p) => {
    if (isConsensus(p)) return 'CONSENSUS: no\nDISPUTES:\n- x';
    if (isFinal(p)) return 'DECISION: done';
    if (isDebate(p) && name === 'c') return new Error('timeout');
    return `VERDICT: ${name}`;
  });
  const result = await runCouncil({ question: 'q', config: baseConfig, run });
  assert.deepEqual(result.rounds[1].map((a) => a.name).sort(), ['a', 'b', 'c']);
});

test('feedback mode makes exactly one call per feedback member and no chair call', async () => {
  const { run, calls } = fakeRun((name) => `STANCE: agree\nVERDICT: fine (${name})`);
  const config = { ...baseConfig, feedbackMembers: ['b', 'c'], feedbackWords: 100 };
  const result = await runFeedback({ question: 'q', view: 'use Postgres', config, run });
  assert.deepEqual(calls.map((c) => c.name).sort(), ['b', 'c']);
  assert.equal(result.replies.length, 2);
  assert.match(calls[0].prompt, /CURRENT VIEW[\s\S]*use Postgres/);
  assert.match(calls[0].prompt, /at most 100 words/);
});

test('feedback mode returns the members that answered and reports the ones that failed', async () => {
  const { run } = fakeRun((name) => (name === 'b' ? new Error('quota') : 'STANCE: agree'));
  const result = await runFeedback({ question: 'q', config: { ...baseConfig, feedbackMembers: ['b', 'c'] }, run });
  assert.deepEqual(result.replies.map((r) => r.name), ['c']);
  assert.equal(result.calls.find((c) => c.name === 'b').error, 'quota');
});

test('feedback mode fails clearly when nobody answers', async () => {
  const { run } = fakeRun(() => new Error('down'));
  await assert.rejects(runFeedback({ question: 'q', config: { ...baseConfig, feedbackMembers: ['b'] }, run }), /No member gave feedback\. b: down/);
});

test('validate rejects unknown feedback members', () => {
  assert.throws(() => validate({ ...baseConfig, feedbackMembers: ['zz'] }), /unknown member/);
});

test('parseVerdict reads the VERDICT line, or falls back to the start of the text', () => {
  assert.equal(parseVerdict('blah\nVERDICT: go with B\nREASONS:'), 'go with B');
  assert.equal(parseVerdict('no format here'), 'no format here');
});

test('parseConsensus treats anything but an explicit yes as disagreement', () => {
  assert.equal(parseConsensus('CONSENSUS: yes\nFINAL:\nDo it').final, 'Do it');
  assert.equal(parseConsensus('CONSENSUS: no\nDISPUTES:\n- a').disputes, '- a');
  assert.equal(parseConsensus('I think they mostly agree').agreed, false);
});

test('validate rejects a debate budget above the ceiling and an unknown chair', () => {
  assert.throws(() => validate({ ...baseConfig, debateRounds: 3 }), /exceeds maxDebateRounds/);
  assert.throws(() => validate({ ...baseConfig, chair: 'zz' }), /Chair "zz"/);
  assert.throws(() => validate({ ...baseConfig, members: { a: member } }), /at least two/);
});

test('mergeConfigs lets a later file override one member without dropping the others', () => {
  const merged = mergeConfigs([{ chair: 'a', members: { a: member, b: member } }, { members: { b: { cmd: ['x', '{prompt}'] } } }]);
  assert.deepEqual(Object.keys(merged.members), ['a', 'b']);
  assert.deepEqual(merged.members.b.cmd, ['x', '{prompt}']);
});

test('fillCommand never treats text inside the prompt as a placeholder', () => {
  const out = fillCommand(['tool', '-o', '{out}', '{prompt}'], { prompt: 'say {out} and $& literally', out: '/tmp/r' });
  assert.deepEqual(out, ['tool', '-o', '/tmp/r', 'say {out} and $& literally']);
});

test('checkMembers finds CLIs on PATH and gives a fix hint for missing ones', () => {
  const [found, missing] = checkMembers({
    node: { cmd: ['node', '{prompt}'] },
    ghost: { cmd: ['definitely-not-a-real-cli-xyz', '{prompt}'] },
  });
  assert.ok(found.path);
  assert.equal(missing.path, undefined);
  assert.match(missing.hint, /members\.ghost\.cmd/);
});

test('checkMembers rejects a program whose probe output does not match', () => {
  const [wrong, right] = checkMembers({
    wrong: { cmd: ['node', '{prompt}'], probe: { args: ['-e', 'console.log("editor launcher")'], expect: '--print', hint: 'wrong agy' } },
    right: { cmd: ['node', '{prompt}'], probe: { args: ['-e', 'console.log("--print  run once")'], expect: '--print' } },
  });
  assert.equal(wrong.path, undefined);
  assert.match(wrong.hint, /wrong agy/);
  assert.ok(right.path);
});

test('runMember explains a missing CLI instead of a raw ENOENT', async () => {
  const r = await runMember('ghost', { cmd: ['definitely-not-a-real-cli-xyz', '{prompt}'] }, 'x', { timeoutSeconds: 5 });
  assert.match(r.error, /not found\. Install it, or set members\.ghost\.cmd/);
});

test('renderCommand points the slash command at the script by absolute path', () => {
  const template = 'allowed-tools: Bash(council feedback:*)\nrun `council feedback "q"`';
  assert.equal(renderCommand(template, '/opt/council/bin/council.js'), 'allowed-tools: Bash(/opt/council/bin/council.js feedback:*)\nrun `/opt/council/bin/council.js feedback "q"`');
  assert.match(renderCommand(template, '/My Tools/council.js'), /"\/My Tools\/council\.js" feedback/);
});

test('runMember stops a CLI that ignores SIGTERM, and its child processes, and reports a timeout', async () => {
  const script = 'process.on("SIGTERM", () => {}); require("child_process").spawn("sleep", ["37"], { stdio: "ignore" }); setTimeout(() => console.log("late"), 20000)';
  const started = Date.now();
  const r = await runMember('stubborn', { cmd: ['node', '-e', script, '{prompt}'] }, 'x', { timeoutSeconds: 1 });
  assert.match(r.error, /timeout/);
  assert.equal(r.text, '');
  assert.ok(Date.now() - started < 8000);
  const { status } = spawnSync('pgrep', ['-f', 'sleep 37']);
  assert.notEqual(status, 0, 'the CLI\'s child process should be gone');
});

test('runMember cuts a runaway reply and says so', async () => {
  const r = await runMember('loud', { cmd: ['node', '-e', 'process.stdout.write("w".repeat(1e6))', '{prompt}'] }, 'x', { timeoutSeconds: 10, maxReplyChars: 100 });
  assert.equal(r.error, null);
  assert.ok(r.text.length < 200);
  assert.match(r.text, /reply cut at 100 characters/);
});

test('runMember refuses an oversized prompt instead of crashing on E2BIG', async () => {
  const r = await runMember('m', { cmd: ['node', '-e', '', '{prompt}'] }, 'x'.repeat(3_000_000), { timeoutSeconds: 5, maxPromptBytes: 100_000 });
  assert.match(r.error, /over maxPromptBytes/);
});

test('runMember turns a spawn failure into an error, never a throw', async () => {
  // No size guard here, so the OS rejects the 3 MB argument with E2BIG.
  const r = await runMember('m', { cmd: ['node', '-e', '', '{prompt}'] }, 'x'.repeat(3_000_000), { timeoutSeconds: 5 });
  assert.match(r.error, /could not start .*E2BIG/);
});

test('runMember passes shell metacharacters and placeholders through untouched', async () => {
  const prompt = 'it\'s "quoted" $HOME `whoami` {out} {prompt}\nline2 नमस्ते';
  const r = await runMember('m', { cmd: ['node', '-e', 'process.stdout.write(process.argv[1])', '{prompt}'] }, prompt, { timeoutSeconds: 5 });
  assert.equal(r.text, prompt);
});

test('runMember captures stdout, reports non-zero exits, and enforces the timeout', async () => {
  const ok = await runMember('echo', { cmd: ['node', '-e', 'console.log(process.argv[1])', '{prompt}'] }, 'hello', { timeoutSeconds: 10 });
  assert.equal(ok.text, 'hello');
  assert.equal(ok.error, null);

  const bad = await runMember('bad', { cmd: ['node', '-e', 'process.exit(3)', '{prompt}'] }, 'x', { timeoutSeconds: 10 });
  assert.match(bad.error, /exit 3/);

  const slow = await runMember('slow', { cmd: ['node', '-e', 'setTimeout(()=>{}, 10000)', '{prompt}'] }, 'x', { timeoutSeconds: 1 });
  assert.match(slow.error, /timeout/);
});

test('the prompt cap counts bytes, so non-Latin text cannot slip past the OS limit', async () => {
  // 40,000 Devanagari characters are 120,000 UTF-8 bytes: under a 100k character cap, over a 100k byte cap.
  const r = await runMember('m', { cmd: ['node', '-e', '', '{prompt}'] }, 'न'.repeat(40_000), { timeoutSeconds: 5, maxPromptBytes: 100_000 });
  assert.match(r.error, /120000 bytes, over maxPromptBytes/);
});
