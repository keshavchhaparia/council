import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, accessSync, constants } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, delimiter } from 'node:path';

const CONFIG_HINT = (name) =>
  `Install it, or set members.${name}.cmd to its full path in ~/.config/council/config.json.`;

// Finds a command the way the shell would, without running it.
export function findExecutable(command, pathEnv = process.env.PATH ?? '') {
  const candidates = command.includes('/') ? [command] : pathEnv.split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  return candidates.find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

// Reports which members' CLIs can be found, without spending any tokens.
// A member may set `probe: { args, expect }` to confirm it found the right
// program, e.g. that `agy --help` is the Antigravity CLI and not the editor launcher.
export function checkMembers(members) {
  return Object.entries(members).map(([name, member]) => {
    const [command] = fillCommand(member.cmd, { prompt: '', out: '' });
    const path = findExecutable(command);
    if (!path) return { name, command, path, hint: CONFIG_HINT(name) };
    if (member.probe) {
      const { stdout = '', stderr = '' } = spawnSync(path, member.probe.args, { encoding: 'utf8', timeout: 10000 });
      if (!`${stdout}${stderr}`.includes(member.probe.expect)) {
        return { name, command, path: undefined, hint: `${path} does not look like the right program. ${member.probe.hint ?? CONFIG_HINT(name)}` };
      }
    }
    return { name, command, path, hint: null };
  });
}

// Fills {prompt} and {out} in one pass, so text inside the prompt is never
// treated as a placeholder, and expands a leading ~ in the command path.
export function fillCommand(cmd, values) {
  return cmd.map((arg, i) => {
    const filled = arg.replace(/\{(prompt|out)\}/g, (_, key) => values[key]);
    return i === 0 ? filled.replace(/^~(?=\/)/, homedir()) : filled;
  });
}

// Runs one member's CLI with the prompt and returns its reply text.
// Each call runs in an empty temp dir so an agentic CLI has nothing to wander into.
export function runMember(name, member, prompt, { timeoutSeconds }) {
  const workDir = mkdtempSync(join(tmpdir(), `council-${name}-`));
  const outFile = join(workDir, 'reply.txt');
  const [command, ...args] = fillCommand(member.cmd, { prompt, out: outFile });
  const started = Date.now();

  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));

    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutSeconds * 1000);

    const finish = (error) => {
      clearTimeout(timer);
      let text = stdout.trim();
      if (member.outputFile) {
        try {
          text = readFileSync(outFile, 'utf8').trim();
        } catch {
          // Fall back to stdout when the CLI did not write the file.
        }
      }
      rmSync(workDir, { recursive: true, force: true });
      resolve({ name, text, error, seconds: Math.round((Date.now() - started) / 1000) });
    };

    child.on('error', (err) =>
      finish(err.code === 'ENOENT' ? `"${command}" not found. ${CONFIG_HINT(name)}` : err.message),
    );
    child.on('close', (code, signal) => {
      if (signal) return finish(`stopped after ${timeoutSeconds}s timeout`);
      if (code !== 0) return finish(`exit ${code}: ${stderr.trim().slice(-300)}`);
      finish(null);
    });
  });
}
