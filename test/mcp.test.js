import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpHandler, feedbackTool } from '../src/mcp.js';
import { addDesktopServer, desktopConfigPath, installDesktop, leadInstallArgv } from '../src/install.js';
import { withLead, pickFeedbackMembers } from '../src/config.js';

const transcriptDir = mkdtempSync(join(tmpdir(), 'council-mcp-test-'));
const member = { cmd: ['fake', '{prompt}'] };
const config = { feedbackMembers: ['codex', 'gemini'], feedbackWords: 100, transcriptDir, members: { codex: member, gemini: member } };

function handlerWith(reply) {
  const calls = [];
  const handle = createMcpHandler({
    loadConfig: () => config,
    makeRun: () => async (name, _m, prompt) => {
      calls.push({ name, prompt });
      const out = reply(name);
      return out instanceof Error ? { name, text: '', error: out.message, seconds: 0 } : { name, text: out, error: null, seconds: 0 };
    },
  });
  return { handle, calls };
}

test('initialize echoes the client protocol version and declares tools', async () => {
  const { handle } = handlerWith(() => '');
  const res = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(res.result.protocolVersion, '2025-03-26');
  assert.deepEqual(res.result.capabilities, { tools: {} });
  assert.equal(res.result.serverInfo.name, 'council');
});

test('notifications get no response, unknown methods get -32601', async () => {
  const { handle } = handlerWith(() => '');
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handle({ jsonrpc: '2.0', id: 2, method: 'resources/list' })).error.code, -32601);
});

test('tools/list offers only council_feedback, with question and brief required', async () => {
  const { handle } = handlerWith(() => '');
  const { tools } = (await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result;
  assert.deepEqual(tools.map((t) => t.name), ['council_feedback']);
  assert.deepEqual(tools[0].inputSchema.required, ['question', 'brief']);
  assert.deepEqual(tools[0].inputSchema.properties.members.items.enum, ['codex', 'gemini']);
  assert.match(tools[0].description, /codex, gemini/);
});

test('tools/call makes exactly one call per feedback member and returns their replies', async () => {
  const { handle, calls } = handlerWith((name) => `STANCE: agree\nVERDICT: ok from ${name}`);
  const res = await handle({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'council_feedback', arguments: { question: 'Postgres?', brief: 'Goal: pick a db', view: 'Postgres' } },
  });
  assert.deepEqual(calls.map((c) => c.name).sort(), ['codex', 'gemini']);
  assert.match(calls[0].prompt, /Goal: pick a db[\s\S]*CURRENT VIEW[\s\S]*Postgres/);
  const text = res.result.content[0].text;
  assert.match(text, /## codex[\s\S]*ok from codex/);
  assert.match(text, /2 calls/);
  assert.equal(res.result.isError, undefined);
  assert.ok(readdirSync(transcriptDir).length > 0);
});

test('tools/call reports failures as tool errors, not protocol errors', async () => {
  const { handle } = handlerWith(() => new Error('quota'));
  const res = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'council_feedback', arguments: { question: 'q', brief: 'b' } } });
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /No member gave feedback/);

  const missing = await handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'council_feedback', arguments: { question: 'q' } } });
  assert.equal(missing.result.isError, true);
});

test('the stdio server answers over newline-delimited JSON with nothing else on stdout', async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'bin', 'council.js'), 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  child.stdin.write('not json\n');
  child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  const lines = out.trim().split('\n').map((l) => JSON.parse(l));
  // Replies may arrive out of order (JSON-RPC matches them by id), so compare as a set.
  assert.deepEqual(lines.map((l) => l.id ?? l.error?.code).sort(), [-32700, 1, 2]);
});

test('addDesktopServer keeps other servers and refuses to overwrite council without force', () => {
  const existing = { mcpServers: { other: { command: 'x' } }, theme: 'dark' };
  const next = addDesktopServer(existing, { nodePath: '/n/node', binPath: '/c/council.js', pathEnv: '/usr/bin' });
  assert.deepEqual(next.mcpServers.council, { command: '/n/node', args: ['/c/council.js', 'mcp', '--as', 'claude'], env: { PATH: '/usr/bin' } });
  assert.equal(next.mcpServers.other.command, 'x');
  assert.equal(next.theme, 'dark');
  assert.throws(() => addDesktopServer(next, { nodePath: 'a', binPath: 'b' }), /--force/);
  assert.equal(addDesktopServer(next, { nodePath: 'a', binPath: 'b' }, true).mcpServers.council.command, 'a');
});

test('installDesktop backs up the previous config before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-desktop-'));
  const path = join(dir, 'claude_desktop_config.json');
  writeFileSync(path, '{"mcpServers":{}}');
  const { backup } = installDesktop({ binPath: '/c/council.js', nodePath: '/n/node', path });
  assert.equal(readFileSync(backup, 'utf8'), '{"mcpServers":{}}');
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).mcpServers.council.command, '/n/node');
});

test('desktopConfigPath knows macOS and Windows, and refuses Linux', () => {
  assert.match(desktopConfigPath('darwin'), /Library\/Application Support\/Claude\/claude_desktop_config\.json$/);
  assert.match(desktopConfigPath('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }), /Claude.claude_desktop_config\.json$/);
  assert.throws(() => desktopConfigPath('linux'), /macOS and Windows/);
});

test('tools/call with members asks only those, and rejects ones not on offer', async () => {
  const { handle, calls } = handlerWith((name) => `STANCE: agree\nVERDICT: ok from ${name}`);
  const call = (members) => handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'council_feedback', arguments: { question: 'q', brief: 'b', members } } });
  const res = await call(['gemini']);
  assert.deepEqual(calls.map((c) => c.name), ['gemini']);
  assert.match(res.result.content[0].text, /1 call,/);
  const bad = await call(['claude']);
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /Can't ask claude\. Available: codex, gemini/);
});

test('withLead leaves the lead out and asks everyone else', () => {
  const three = { ...config, members: { claude: member, codex: member, gemini: member } };
  assert.deepEqual(withLead(three, 'codex').feedbackMembers, ['claude', 'gemini']);
  assert.deepEqual(withLead(three, 'claude').feedbackMembers, ['codex', 'gemini']);
  assert.equal(withLead(three, undefined), three);
  assert.throws(() => withLead(three, 'grok'), /Lead "grok" is not one of the members/);
});

test('pickFeedbackMembers narrows to allowed members and refuses an empty pick', () => {
  assert.deepEqual(pickFeedbackMembers(config, ['gemini', 'gemini']).feedbackMembers, ['gemini']);
  assert.throws(() => pickFeedbackMembers(config, []), /at least one/);
});

test('a lead server built with --as codex offers claude and gemini only', async () => {
  const three = { ...config, members: { claude: member, codex: member, gemini: member } };
  const handle = createMcpHandler({ loadConfig: () => withLead(three, 'codex'), makeRun: () => async () => ({}) });
  const { tools } = (await handle({ jsonrpc: '2.0', id: 8, method: 'tools/list' })).result;
  assert.deepEqual(tools[0].inputSchema.properties.members.items.enum, ['claude', 'gemini']);
});

test('leadInstallArgv builds the same `mcp add` shape for Codex and Antigravity', () => {
  const argv = leadInstallArgv('codex', { cliPath: '/bin/codex', nodePath: '/n/node', binPath: '/c/council.js', pathEnv: '/usr/bin' });
  assert.deepEqual(argv, ['/bin/codex', 'mcp', 'add', '--env', 'PATH=/usr/bin', 'council', '--', '/n/node', '/c/council.js', 'mcp', '--as', 'codex']);
});

test('the stdio server reports a broken config instead of dying', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-badcfg-'));
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"chair": "nobody"}');
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'bin', 'council.js'), 'mcp', '--config', bad], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stdin.end('{"jsonrpc":"2.0","id":9,"method":"tools/list"}\n');
  await new Promise((resolve) => child.on('close', resolve));
  const reply = JSON.parse(out.trim());
  assert.equal(reply.id, 9);
  assert.match(reply.error.message, /Chair "nobody"/);
});
