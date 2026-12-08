import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const DEFAULT_CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'council.config.json');

// Later files override earlier ones: shipped defaults, then the user's global
// config, then a project-local one, then an explicit --config path.
export function configSearchPath(explicitPath, cwd = process.cwd()) {
  return [
    DEFAULT_CONFIG_PATH,
    join(homedir(), '.config', 'council', 'config.json'),
    join(cwd, 'council.config.json'),
    explicitPath,
  ].filter(Boolean);
}

export function mergeConfigs(configs) {
  return configs.reduce(
    (merged, next) => ({
      ...merged,
      ...next,
      members: { ...merged.members, ...next.members },
    }),
    { members: {} },
  );
}

export function loadConfig(explicitPath) {
  if (explicitPath && !existsSync(explicitPath)) {
    throw new Error(`Config file not found: ${explicitPath}`);
  }
  const seen = new Set();
  const configs = configSearchPath(explicitPath)
    .filter((path) => !seen.has(path) && seen.add(path) && existsSync(path))
    .map((path) => JSON.parse(readFileSync(path, 'utf8')));
  return validate(mergeConfigs(configs));
}

export function validate(config) {
  const names = Object.keys(config.members);
  if (names.length < 2) throw new Error('A council needs at least two members.');
  if (!config.members[config.chair]) {
    throw new Error(`Chair "${config.chair}" is not one of the members: ${names.join(', ')}`);
  }
  const unknownFeedback = (config.feedbackMembers ?? []).filter((n) => !config.members[n]);
  if (unknownFeedback.length) {
    throw new Error(`feedbackMembers lists unknown member(s): ${unknownFeedback.join(', ')}`);
  }
  if (config.debateRounds > config.maxDebateRounds) {
    throw new Error(`debateRounds (${config.debateRounds}) exceeds maxDebateRounds (${config.maxDebateRounds}).`);
  }
  for (const [name, member] of Object.entries(config.members)) {
    if (!Array.isArray(member.cmd) || !member.cmd.some((arg) => arg.includes('{prompt}'))) {
      throw new Error(`Member "${name}" needs a cmd array containing "{prompt}".`);
    }
  }
  return config;
}
