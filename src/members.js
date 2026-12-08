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

// How long a timed-out CLI gets to exit after SIGTERM before it is killed outright.
const KILL_GRACE_MS = 3000;

// Cuts a reply to the configured size, saying so, so one runaway CLI cannot
// flood the asking assistant's context.
export function capReply(text, maxChars = Infinity) {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n[council: reply cut at ${maxChars} characters]`;
}

// Runs one member's CLI with the prompt and returns its reply text. Never throws:
// every failure comes back as `error`, so one bad member cannot take down the rest
// (or the MCP server). Each call runs in an empty temp dir so an agentic CLI has
// nothing to wander into.
export function runMember(name, member, prompt, { timeoutSeconds, maxPromptBytes = Infinity, maxReplyChars = Infinity }) {
  const started = Date.now();
  const done = (text, error) => ({ name, text, error, seconds: Math.round((Date.now() - started) / 1000) });

  // The prompt travels as a command-line argument, which the OS limits in bytes
  // (128 KB per argument on Linux), and non-Latin text takes several bytes per
  // character. Measure bytes and fail clearly instead of hitting E2BIG.
  const promptBytes = Buffer.byteLength(prompt, 'utf8');
  if (promptBytes > maxPromptBytes) {
    return Promise.resolve(done('', `prompt is ${promptBytes} bytes, over maxPromptBytes (${maxPromptBytes}). Shorten the brief.`));
  }

  const workDir = mkdtempSync(join(tmpdir(), `council-${name}-`));
  const outFile = join(workDir, 'reply.txt');
  const [command, ...args] = fillCommand(member.cmd, { prompt, out: outFile });
  // On Unix the CLI gets its own process group, so a timeout also stops anything it started.
  const ownGroup = process.platform !== 'win32';

  return new Promise((resolve) => {
    let finished = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    const timers = [];

    const finish = (error) => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      let text = stdout.trim();
      if (member.outputFile) {
        try {
          text = readFileSync(outFile, 'utf8').trim();
        } catch {
          // Fall back to stdout when the CLI did not write the file.
        }
      }
      rmSync(workDir, { recursive: true, force: true });
      resolve(done(capReply(text, maxReplyChars), error));
    };

    let child;
    try {
      child = spawn(command, args, { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'], detached: ownGroup });
    } catch (err) {
      return finish(`could not start "${command}": ${err.code ?? err.message}`);
    }

    const kill = (signal) => {
      try {
        if (ownGroup) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Already gone.
      }
    };

    // Keep a little past the cap so capReply can tell the reply was cut.
    child.stdout.on('data', (chunk) => {
      if (stdout.length <= maxReplyChars) stdout += chunk;
    });
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-2000)));

    timers.push(
      setTimeout(() => {
        timedOut = true;
        kill('SIGTERM');
        timers.push(setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS));
        // If a pipe is still held open after SIGKILL, stop waiting anyway.
        timers.push(setTimeout(() => finish(`stopped after ${timeoutSeconds}s timeout`), KILL_GRACE_MS + 2000));
      }, timeoutSeconds * 1000),
    );

    child.on('error', (err) =>
      finish(err.code === 'ENOENT' ? `"${command}" not found. ${CONFIG_HINT(name)}` : err.message),
    );
    child.on('close', (code) => {
      if (timedOut) return finish(`stopped after ${timeoutSeconds}s timeout`);
      if (code !== 0) return finish(`exit ${code}: ${stderr.trim().slice(-300)}`);
      finish(null);
    });
  });
}
