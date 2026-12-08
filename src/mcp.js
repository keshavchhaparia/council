import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { askForFeedback } from './feedback.js';
import { pickFeedbackMembers } from './config.js';

// A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0), so chat
// apps that support local MCP servers, like the Claude desktop app, can call
// council. It offers one tool, council_feedback, which is exactly the CLI's
// feedback mode: one call to each feedback member, nothing else.

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SERVER_INFO = { name: 'council', version };
const FALLBACK_PROTOCOL_VERSION = '2025-06-18';

export const TOOL_NAME = 'council_feedback';

// The tool definition names the members this server can ask, so the lead
// knows who it can pick (e.g. "just ask Gemini").
export function feedbackTool(available) {
  return {
    name: TOOL_NAME,
    description:
      `Get a second opinion from other AI models (${available.join(', ')}) on what you are discussing with the user. ` +
      "It makes exactly one call to each model asked, which spends the user's subscription quota, so call it only when the user asks for " +
      'feedback or a second opinion, and only once per request unless they ask for a debate round. ' +
      'If the user names specific models (for example "ask Gemini"), pass only those in `members`. Otherwise leave `members` out to ask all of them. ' +
      'The other models cannot see this conversation, so the brief must stand on its own. Never include secrets, tokens, .env contents or personal data. ' +
      "Afterwards, quote each member's STANCE and VERDICT lines word for word, give their most useful point, then give your own answer. Do not soften criticism of your view.",
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question for the other models, in one line.' },
        brief: {
          type: 'string',
          description:
            'Self-contained context under these headings: Goal, Constraints, Evidence (exact excerpts, errors or code, not a paraphrase), Question. ' +
            'Include the evidence that could prove your view wrong. Aim for under 400 words.',
        },
        view: { type: 'string', description: 'Your current view and reasoning, in a few lines, for them to critique.' },
        members: {
          type: 'array',
          items: { type: 'string', enum: available },
          description: `Ask only these models. Leave out to ask all: ${available.join(', ')}.`,
        },
      },
      required: ['question', 'brief'],
    },
  };
}

const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

// Returns a handler from one parsed message to its response (or null for
// notifications). `loadConfig` is called per tool call, so config edits apply
// without restarting the app.
export function createMcpHandler({ loadConfig, makeRun, log = () => {} }) {
  return async function handle(message) {
    const { id, method, params = {} } = message;
    const isNotification = id === undefined || id === null;

    if (method === 'initialize') {
      return result(id, {
        protocolVersion: params.protocolVersion ?? FALLBACK_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    if (method === 'ping') return result(id, {});
    if (method === 'tools/list') return result(id, { tools: [feedbackTool(loadConfig().feedbackMembers)] });
    if (method === 'tools/call') {
      if (params.name !== TOOL_NAME) return failure(id, -32602, `Unknown tool: ${params.name}`);
      const { question, brief, view = '', members } = params.arguments ?? {};
      if (!question || !brief) {
        return result(id, { content: [{ type: 'text', text: 'Both "question" and "brief" are required.' }], isError: true });
      }
      try {
        const config = members ? pickFeedbackMembers(loadConfig(), members) : loadConfig();
        const { body, footer } = await askForFeedback({ question, context: brief, view, config, run: makeRun(config), log });
        return result(id, { content: [{ type: 'text', text: `${body}\n_${footer}_` }] });
      } catch (err) {
        return result(id, { content: [{ type: 'text', text: `council failed: ${err.message}` }], isError: true });
      }
    }
    if (isNotification) return null; // e.g. notifications/initialized, notifications/cancelled
    return failure(id, -32601, `Method not found: ${method}`);
  };
}

// stdout carries protocol messages only. Anything human-readable goes to stderr.
export function startMcpServer(options) {
  const log = (msg) => process.stderr.write(`${msg}\n`);
  const handle = createMcpHandler({ ...options, log });
  const send = (msg) => msg && process.stdout.write(`${JSON.stringify(msg)}\n`);

  createInterface({ input: process.stdin }).on('line', async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send(failure(null, -32700, 'Parse error'));
    }
    try {
      send(await handle(message));
    } catch (err) {
      // e.g. a broken config file: report it instead of dying silently.
      send(failure(message.id ?? null, -32603, `council: ${err.message}`));
    }
  });
}
