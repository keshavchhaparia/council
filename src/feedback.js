import { runFeedback } from './council.js';
import { renderFeedback, saveTranscript, usageSummary } from './transcript.js';

// One feedback request, as both the CLI and the MCP server run it:
// ask the feedback members once each, save a transcript, return the text.
export async function askForFeedback({ question, context, view, config, run, log }) {
  const result = await runFeedback({ question, context, view, config, run, log });
  const body = renderFeedback(result);
  const viewBlock = view ? `## Current view\n\n${view}\n\n` : '';
  const file = saveTranscript(config, `# Feedback: ${question}\n\n${viewBlock}${body}`);
  return { body, footer: `${usageSummary(result.calls)}. Transcript: ${file}` };
}
