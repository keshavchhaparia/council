import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { findExecutable } from './members.js';

// The /council command template calls `council feedback`. Installing it
// rewrites that to this checkout's absolute script path, so the command works
// even when npm's global bin folder is not on PATH.
export function renderCommand(template, binPath) {
  const bin = /\s/.test(binPath) ? `"${binPath}"` : binPath;
  return template.replaceAll('council feedback', `${bin} feedback`);
}

// Where the Claude desktop app keeps its MCP server list.
export function desktopConfigPath(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform === 'win32') return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  throw new Error('The Claude desktop app is only available on macOS and Windows.');
}

// The arguments that start council's MCP server for a given lead. The lead is
// left out of the members it can ask.
export function serverArgs(binPath, lead) {
  return [binPath, 'mcp', '--as', lead];
}

// Adds council to a desktop config object. Absolute paths for node and the
// script, plus the installing shell's PATH, because the desktop app starts
// servers with a minimal PATH and the member CLIs must still be found.
export function addDesktopServer(config, { nodePath, binPath, pathEnv }, force = false) {
  if (config.mcpServers?.council && !force) {
    throw new Error('The desktop config already has a "council" server. Re-run with --force to replace it.');
  }
  const server = { command: nodePath, args: serverArgs(binPath, 'claude'), ...(pathEnv ? { env: { PATH: pathEnv } } : {}) };
  return { ...config, mcpServers: { ...config.mcpServers, council: server } };
}

// The command that registers council with another CLI as lead. Codex and the
// Antigravity CLI take the same shape: `<cli> mcp add [--env K=V] council -- <cmd> <args>`.
export function leadInstallArgv(lead, { cliPath, nodePath, binPath, pathEnv }) {
  const env = pathEnv ? ['--env', `PATH=${pathEnv}`] : [];
  return [cliPath, 'mcp', 'add', ...env, 'council', '--', nodePath, ...serverArgs(binPath, lead)];
}

// Prefer the `node` on PATH (e.g. /opt/homebrew/bin/node) over process.execPath,
// which is the resolved, versioned binary and breaks after a Node upgrade.
export function stableNodePath() {
  return findExecutable('node') ?? process.execPath;
}

// Writes council into the desktop config, keeping a timestamped backup of the old file.
export function installDesktop({ binPath, nodePath = stableNodePath(), pathEnv = process.env.PATH, force = false, path = desktopConfigPath() }) {
  const current = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const next = addDesktopServer(current, { nodePath, binPath, pathEnv }, force);
  mkdirSync(dirname(path), { recursive: true });
  let backup = null;
  if (existsSync(path)) {
    backup = `${path}.council-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(path, backup);
  }
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return { path, backup };
}
