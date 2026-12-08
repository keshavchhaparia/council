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

// Adds council to a desktop config object. Absolute paths for both node and
// the script, because the desktop app starts servers with a minimal PATH.
export function addDesktopServer(config, { nodePath, binPath }, force = false) {
  if (config.mcpServers?.council && !force) {
    throw new Error('The desktop config already has a "council" server. Re-run with --force to replace it.');
  }
  return { ...config, mcpServers: { ...config.mcpServers, council: { command: nodePath, args: [binPath, 'mcp'] } } };
}

// Prefer the `node` on PATH (e.g. /opt/homebrew/bin/node) over process.execPath,
// which is the resolved, versioned binary and breaks after a Node upgrade.
export function stableNodePath() {
  return findExecutable('node') ?? process.execPath;
}

// Writes council into the desktop config, keeping a timestamped backup of the old file.
export function installDesktop({ binPath, nodePath = stableNodePath(), force = false, path = desktopConfigPath() }) {
  const current = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const next = addDesktopServer(current, { nodePath, binPath }, force);
  mkdirSync(dirname(path), { recursive: true });
  let backup = null;
  if (existsSync(path)) {
    backup = `${path}.council-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(path, backup);
  }
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return { path, backup };
}
