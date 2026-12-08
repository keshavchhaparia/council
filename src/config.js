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

// When a model is the lead (the one asking), feedback goes to every other
// member, so e.g. Codex as lead asks Claude and Gemini and never itself.
export function withLead(config, lead) {
  if (!lead) return config;
  if (!config.members[lead]) {
    throw new Error(`Lead "${lead}" is not one of the members: ${Object.keys(config.members).join(', ')}`);
  }
  return { ...config, lead, feedbackMembers: Object.keys(config.members).filter((n) => n !== lead) };
}

// Narrows feedback to some of the allowed members, e.g. just ["gemini"].
export function pickFeedbackMembers(config, wanted) {
  const allowed = config.feedbackMembers;
  const unknown = wanted.filter((n) => !allowed.includes(n));
  if (unknown.length) {
    throw new Error(`Can't ask ${unknown.join(', ')}. Available: ${allowed.join(', ')}`);
  }
  if (wanted.length === 0) throw new Error(`Name at least one member. Available: ${allowed.join(', ')}`);
  return { ...config, feedbackMembers: [...new Set(wanted)] };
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
