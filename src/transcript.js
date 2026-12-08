import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { countWords } from './council.js';

// Transcripts go to a home-level folder by default so running council inside a
// project never leaves files in it.
export function saveTranscript(config, body) {
  const dir = config.transcriptDir.replace(/^~(?=\/|$)/, homedir());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, body);
  return file;
}

export function usageSummary(calls) {
  const ok = calls.filter((c) => !c.error);
  const wordsIn = calls.reduce((sum, c) => sum + c.promptWords, 0);
  const wordsOut = ok.reduce((sum, c) => sum + countWords(c.text), 0);
  const failed = calls.length - ok.length;
  return `${calls.length} call${calls.length === 1 ? '' : 's'}${failed ? ` (${failed} failed)` : ''}, ~${wordsIn} words sent, ~${wordsOut} words received`;
}

export function renderFeedback({ replies, calls }) {
  const lines = [];
  for (const r of replies) lines.push(`## ${r.name}`, '', r.text, '');
  for (const f of calls.filter((c) => c.error)) lines.push(`## ${f.name} (failed)`, '', f.error, '');
  return lines.join('\n');
}

export function renderTranscript({ question, context, result }) {
  const lines = [`# Council: ${question}`, '', `_${new Date().toISOString()} · ${usageSummary(result.calls)}_`, ''];
  if (context) lines.push('## Context', '', context, '');
  lines.push('## Final answer', '', result.final, '');
  result.rounds.forEach((answers, i) => {
    lines.push(`## Round ${i + 1}`, '');
    for (const a of answers) lines.push(`### ${a.name}`, '', a.text, '');
  });
  const failures = result.calls.filter((c) => c.error);
  if (failures.length) {
    lines.push('## Failed calls', '');
    for (const f of failures) lines.push(`- ${f.name} (${f.label}): ${f.error}`);
    lines.push('');
  }
  return lines.join('\n');
}
