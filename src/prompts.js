// All prompt wording lives here, so the debate protocol can be tuned in one place.

const NO_TOOLS = 'Answer from your own knowledge and the context given. Do not use tools, run commands, or read or change files.';

function brief(question, context) {
  const contextBlock = context ? `\n\nCONTEXT:\n${context}` : '';
  return `QUESTION:\n${question}${contextBlock}`;
}

function formatAnswers(answers) {
  return answers.map((a) => `--- ${a.name} ---\n${a.text}`).join('\n\n');
}

export function answerPrompt({ question, context, members, words }) {
  return `You are one member of a small council of AI models (${members.join(', ')}) helping a user make a decision. Answer independently. ${NO_TOOLS}

${brief(question, context)}

Reply in at most ${words} words, in exactly this format:
VERDICT: <your recommendation in one sentence>
REASONS:
- <up to 3 short reasons>
CONFIDENCE: low | medium | high
RISKS: <one or two short points>`;
}

// Feedback mode: the assistant the user is already talking to asks the others
// for a second opinion on its current view. One call per member, no chair.
export function feedbackPrompt({ question, context, view, words }) {
  const viewBlock = view ? `\n\nCURRENT VIEW (from the assistant the user is working with):\n${view}` : '';
  return `You are giving a second opinion to another AI assistant that is helping a user. Be direct and specific; disagree if you think it is wrong. ${NO_TOOLS}

${brief(question, context)}${viewBlock}

Reply in at most ${words} words, in exactly this format:
STANCE: agree | partly agree | disagree
VERDICT: <your recommendation in one sentence>
WHAT I WOULD CHANGE:
- <up to 3 concrete points, or "nothing">
RISKS: <what the current view misses, in one or two short points>
CONFIDENCE: low | medium | high`;
}

export function consensusPrompt({ question, answers, words }) {
  return `You are chairing a council of AI models. ${NO_TOOLS}

${brief(question)}

Here are the council's latest answers:

${formatAnswers(answers)}

Decide whether they substantially agree on what the user should do. Differences in wording or minor emphasis are agreement.

If they agree, reply in at most ${words} words:
CONSENSUS: yes
FINAL:
DECISION: <one sentence>
WHY: <2-3 short bullets>
CAVEATS: <anything the user should still check>

If they do not agree, reply:
CONSENSUS: no
DISPUTES:
- <each concrete point of disagreement in one line, at most 3>`;
}

export function debatePrompt({ question, context, self, answers, disputes, words }) {
  const others = answers.filter((a) => a.name !== self).map((a) => `- ${a.name}: ${a.verdict}`).join('\n');
  const own = answers.find((a) => a.name === self)?.verdict ?? '(you did not answer last round)';
  return `You are ${self}, a member of a small council of AI models helping a user decide. The council disagrees. ${NO_TOOLS}

${brief(question, context)}

YOUR LAST VERDICT: ${own}

OTHER MEMBERS' VERDICTS:
${others}

POINTS IN DISPUTE:
${disputes}

Respond only to the points in dispute, in at most ${words} words. Change your mind if the others are right; say so plainly. Format:
VERDICT: <your recommendation now, one sentence>
ON THE DISPUTES:
- <one line per dispute: your position and the single strongest reason>
CHANGED: yes | no`;
}

export function finalPrompt({ question, rounds, words }) {
  const history = rounds.map((answers, i) => `ROUND ${i + 1}\n${formatAnswers(answers)}`).join('\n\n');
  return `You are chairing a council of AI models and must write its final answer for the user. Be fair to every member, including ones you disagree with. ${NO_TOOLS}

${brief(question)}

${history}

Reply in at most ${words} words, in exactly this format:
DECISION: <the council's recommendation in one sentence>
AGREED: <short bullets>
STILL DISPUTED: <short bullets naming who holds which view, or "none">
FOR YOU TO DECIDE: <what only the user can settle, or "nothing">`;
}
