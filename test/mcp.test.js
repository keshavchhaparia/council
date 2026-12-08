import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpHandler, FEEDBACK_TOOL } from '../src/mcp.js';
import { addDesktopServer, desktopConfigPath, installDesktop } from '../src/install.js';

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
  assert.deepEqual(FEEDBACK_TOOL.inputSchema.required, ['question', 'brief']);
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
  const next = addDesktopServer(existing, { nodePath: '/n/node', binPath: '/c/council.js' });
  assert.deepEqual(next.mcpServers.council, { command: '/n/node', args: ['/c/council.js', 'mcp'] });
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
