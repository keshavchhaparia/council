import { countWords } from './council.js';

export function usageSummary(calls) {
  const ok = calls.filter((c) => !c.error);
  const wordsIn = calls.reduce((sum, c) => sum + c.promptWords, 0);
  const wordsOut = ok.reduce((sum, c) => sum + countWords(c.text), 0);
  const failed = calls.length - ok.length;
  return `${calls.length} calls${failed ? ` (${failed} failed)` : ''}, ~${wordsIn} words sent, ~${wordsOut} words received`;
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
