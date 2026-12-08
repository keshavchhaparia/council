import { answerPrompt, consensusPrompt, debatePrompt, feedbackPrompt, finalPrompt } from './prompts.js';

// Feedback mode: exactly one call per member, all in parallel, and nothing else.
// The assistant that ran the command reads the replies itself, so there is no chair.
export async function runFeedback({ question, context, view, config, run, log = () => {} }) {
  const names = config.feedbackMembers ?? Object.keys(config.members);
  const prompt = feedbackPrompt({ question, context, view, words: config.feedbackWords });
  const calls = await Promise.all(
    names.map(async (name) => {
      log(`  asking ${name} (feedback)...`);
      const result = await run(name, config.members[name], prompt);
      log(result.error ? `  ${name} failed: ${result.error}` : `  ${name} replied in ${result.seconds}s`);
      return { ...result, label: 'feedback', promptWords: countWords(prompt) };
    }),
  );
  const replies = calls.filter((c) => !c.error && c.text).map((c) => ({ name: c.name, text: c.text }));
  if (replies.length === 0) {
    // Spell out each reason: in the MCP server nobody sees the stderr log.
    const reasons = calls.map((c) => `${c.name}: ${c.error ?? 'empty reply'}`).join(' | ');
    throw new Error(`No member gave feedback. ${reasons}`);
  }
  return { replies, calls };
}

// The protocol, with a hard ceiling on calls:
//   1. every member answers independently
//   2. the chair checks for consensus; if there is one, it writes the final answer and we stop
//   3. otherwise members debate only the disputed points (up to debateRounds times)
//   4. the chair writes the final answer
// With 3 members and 1 debate round that is at most 3 + 1 + 3 + 1 = 8 calls, and 4 when they agree.

export function parseVerdict(text) {
  const match = text.match(/^\s*VERDICT:\s*(.+)$/im);
  return (match ? match[1] : text.replace(/\s+/g, ' ')).trim().slice(0, 300);
}

export function parseConsensus(text) {
  const agreed = /^\s*CONSENSUS:\s*yes\b/im.test(text);
  if (agreed) {
    const final = text.split(/^\s*FINAL:\s*$/im)[1] ?? text.replace(/^\s*CONSENSUS:.*$/im, '');
    return { agreed, final: final.trim() };
  }
  const disputes = (text.split(/^\s*DISPUTES:\s*$/im)[1] ?? text).trim();
  return { agreed, disputes };
}

export async function runCouncil({ question, context, config, run, log = () => {} }) {
  const names = Object.keys(config.members);
  const calls = [];
  const call = async (name, prompt, label) => {
    log(`  asking ${name} (${label})...`);
    const result = await run(name, config.members[name], prompt);
    calls.push({ ...result, label, promptWords: countWords(prompt) });
    log(result.error ? `  ${name} failed: ${result.error}` : `  ${name} replied in ${result.seconds}s`);
    return result;
  };

  // The chair may fail (quota, timeout); fall back to the next member that works.
  const chairOrder = [config.chair, ...names.filter((n) => n !== config.chair)];
  const askChair = async (prompt, label) => {
    for (const name of chairOrder) {
      const result = await call(name, prompt, label);
      if (!result.error && result.text) return result;
    }
    throw new Error('Every member failed when asked to chair.');
  };

  const roundOf = (results) =>
    results.filter((r) => !r.error && r.text).map((r) => ({ name: r.name, text: r.text, verdict: parseVerdict(r.text) }));

  log('Round 1: independent answers');
  const firstPrompt = answerPrompt({ question, context, members: names, words: config.answerWords });
  const rounds = [roundOf(await Promise.all(names.map((n) => call(n, firstPrompt, 'answer'))))];
  if (rounds[0].length < 2) throw new Error('Fewer than two members answered; nothing to compare.');

  for (let debate = 0; debate < config.debateRounds; debate++) {
    log('Chair: checking for consensus');
    const latest = rounds.at(-1);
    const check = parseConsensus(
      (await askChair(consensusPrompt({ question, answers: latest, words: config.finalWords }), 'consensus')).text,
    );
    if (check.agreed) return { final: check.final, agreedEarly: true, rounds, calls };

    log(`Round ${rounds.length + 1}: debating the disputed points`);
    const debaters = latest.map((a) => a.name);
    const replies = await Promise.all(
      debaters.map((n) =>
        call(n, debatePrompt({ question, context, self: n, answers: latest, disputes: check.disputes, words: config.debateWords }), 'debate'),
      ),
    );
    const next = roundOf(replies);
    // A member that fails mid-debate keeps its previous position rather than vanishing.
    for (const prev of latest) if (!next.some((a) => a.name === prev.name)) next.push(prev);
    rounds.push(next);
  }

  log('Chair: writing the final answer');
  const final = (await askChair(finalPrompt({ question, rounds, words: config.finalWords }), 'final')).text;
  return { final, agreedEarly: false, rounds, calls };
}

export function countWords(text) {
  return text.split(/\s+/).filter(Boolean).length;
}
