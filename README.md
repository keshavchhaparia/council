# council

Get a second opinion from other AI models without copy-pasting transcripts between apps, and without paying for API keys.

You are working with Claude Code. You type `/council should we cache this at the edge?`. Claude writes a short brief, Codex and Gemini each read it once and reply, and Claude shows you their verdicts next to its own answer. That is 2 model calls, both on the subscriptions you already pay for.

```
you ──▶ Claude Code ──brief──▶ codex exec   ──┐
                    ──brief──▶ agy -p (Gemini) ─┤  one call each, in parallel
           ◀──────── replies (≤250 words each) ─┘
```

## Why this exists

Other multi-model tools (Karpathy's `llm-council`, the `consensus` tool in PAL MCP) are good, but they need API keys and bill per token. If all you have is a ChatGPT plan, a Gemini plan and a Claude plan, the cheapest way in is the official CLIs each of them ships. `council` drives those CLIs.

The other design goal is cost. A naive "let them talk to each other" setup burns tokens fast, and research on multi-model debate shows most of the gain comes in the first round or two. So:

- **The moderator is plain code, not a model.** Routing, rounds and word limits cost nothing.
- **Feedback mode is the default: 2 calls.** No chair, no debate. The assistant you are already talking to reads the replies.
- **Debate is opt-in and capped.** `/council debate ...` allows one more round on the open disagreements only, so 4 calls at most. The cap is enforced in code, not by asking the models nicely.
- **Briefs, not transcripts.** Members get a short brief (goal, constraints, evidence, question), never the whole conversation.

## Requirements

- Node.js 18 or newer
- At least two of these, each signed in once:

| Member | CLI | Signs in with |
|---|---|---|
| `codex` | [Codex CLI](https://github.com/openai/codex) (`codex exec`) | ChatGPT plan (`codex login`) |
| `gemini` | [Antigravity CLI](https://antigravity.google/docs/cli/install) (`agy -p`) | Google AI Pro / Ultra (run `agy` once) |
| `claude` | [Claude Code](https://claude.com/claude-code) (`claude -p`) | Claude plan |

Feedback mode uses `codex` and `gemini` by default. `claude` is only used by the full council, since in feedback mode Claude is the one asking.

## Install

```bash
git clone https://github.com/keshavchhaparia/council.git
cd council
npm link
council doctor
council install-command   # Claude Code: /council
council install-desktop   # Claude desktop app chat (optional)
```

- `npm link` puts `council` on your PATH. There are no dependencies to install.
- `council doctor` checks that each CLI can be found. It makes no model calls.
- `council install-command` writes the `/council` command into `~/.claude/commands/`, so it works in every Claude Code session. The command calls this checkout by absolute path, so it works even if `council` is not on PATH. Re-run it with `--force` if you move the folder.

If `council` is not found after `npm link`, npm's global bin folder is not on your PATH. Either add `$(npm prefix -g)/bin` to PATH, or skip `npm link` and run `./bin/council.js` directly (for example `./bin/council.js install-command`).

If `doctor` reports a member as missing, point it at the right binary in `~/.config/council/config.json` (see [Configuration](#configuration)).

## Use it from Claude Code

```
/council is a queue or a cron job the better fit for these retries?
/council debate is a queue or a cron job the better fit for these retries?
```

Claude writes the brief and its own current view, runs `council feedback` once, then reports each member's `STANCE` and `VERDICT` word for word before giving its answer. With `debate`, it runs exactly one more round on the points still in dispute, then stops.

## Use it from the Claude desktop app chat

The regular chat in the Claude desktop app (macOS and Windows) cannot run terminal commands, but it can call local MCP servers. `council` ships one, with a single tool, `council_feedback`, which is the same 2-call feedback mode.

```bash
council install-desktop
```

Then quit and reopen the Claude desktop app. In any chat, ask for it in plain words:

```
Get feedback from the other models on this before we decide.
```

Claude writes a brief and its current view, calls `council_feedback` once, and shows each member's verdict next to its own answer.

- `install-desktop` adds a `council` entry to `claude_desktop_config.json` and keeps a timestamped backup of the old file. It uses absolute paths for both `node` and the script, because the desktop app starts servers with a minimal PATH.
- The tool's description tells Claude to call it only when you ask, and once per request unless you ask for a debate round.
- This works only in the desktop app on the machine where your CLIs are signed in. claude.ai in a browser and the mobile apps cannot reach local servers.
- Other MCP clients that run local stdio servers can use `council mcp` the same way.

## Use it from a terminal

```bash
# Feedback: one call each to codex and gemini
council feedback "Postgres or SQLite for this?" -c notes.md --view my-take.md

# Pipe a diff in as context
git diff | council feedback "Is this change safe to ship?" -c -

# Full council: everyone answers, a chair checks for consensus,
# one debate round if needed, then a final answer (8 calls at most)
council "Postgres or SQLite for this?" -c notes.md
```

| Flag | Meaning |
|---|---|
| `-c, --context <file>` | Add a file as context. Repeatable. `-` reads stdin. |
| `--view <file>` | Feedback mode: the asking assistant's current view, for the others to critique. |
| `-m, --members a,b` | Ask only these members. |
| `-r, --rounds <n>` | Full council: debate rounds after the first answers (capped by `maxDebateRounds`). |
| `--chair <name>` | Full council: who checks consensus and writes the final answer. |
| `-q, --quiet` | Print only the replies. |

Every run saves a transcript to `~/.council/transcripts/`.

## How many calls

| Mode | Calls (3 members, 2 for feedback) |
|---|---|
| `council feedback` | 2 |
| `/council debate` | 4 at most |
| Full council, members agree after round 1 | 4 |
| Full council, one debate round | 8 at most |

If a member fails (timeout, quota, not signed in), the rest carry on and the failure is reported. If the chair fails, the next member takes over.

## Configuration

Settings are merged in this order, later wins:

1. `council.config.json` in this repo (defaults)
2. `~/.config/council/config.json` (your machine)
3. `council.config.json` in the current folder (a project)
4. `--config <file>`

| Key | Default | Meaning |
|---|---|---|
| `feedbackMembers` | `["codex", "gemini"]` | Who feedback mode asks |
| `feedbackWords` | `250` | Reply cap in feedback mode |
| `chair` | `claude` | Full council chair |
| `debateRounds` | `1` | Full council debate rounds |
| `maxDebateRounds` | `2` | Hard ceiling, `--rounds` cannot exceed it |
| `answerWords` / `debateWords` / `finalWords` | `250` / `150` / `250` | Word caps per step |
| `timeoutSeconds` | `240` | Per call |
| `transcriptDir` | `~/.council/transcripts` | Where transcripts go |
| `members.<name>.cmd` | see defaults | Command to run. `{prompt}` is the prompt, `{out}` a file for the reply |

Example `~/.config/council/config.json`, for a Mac where Codex comes bundled with the ChatGPT app and `agy` on PATH is the Antigravity editor rather than the CLI:

```json
{
  "members": {
    "codex": {
      "cmd": ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--output-last-message", "{out}", "{prompt}"],
      "outputFile": true
    },
    "gemini": {
      "cmd": ["~/.local/bin/agy", "--mode", "plan", "-p", "{prompt}"]
    }
  }
}
```

Any CLI that takes a prompt and prints an answer can be a member. Add an entry under `members` with its command.

## Safety

- Each call runs in an empty temp folder, so an agentic CLI has no project files to read or change.
- Members are told not to use tools. On top of that, Codex runs with `--sandbox read-only`, Gemini runs in `--mode plan`, and Claude runs with edit, shell and web tools disallowed.
- Only the brief and the files you pass with `-c` are sent. The `/council` command tells Claude never to include secrets, tokens, `.env` contents or personal data.
- Everything you send goes to each provider you ask, under that provider's terms.

## Known gotchas

- **Two programs called `agy`.** The Antigravity editor installs a launcher named `agy`, and so does the Antigravity CLI (in `~/.local/bin`). Whichever comes first on PATH wins. `council doctor` checks for this.
- **Codex adds about 4.4k tokens of its own overhead per call**, even for a one-word reply. That comes from the CLI and is outside council's control.
- **CLI flags change.** If a provider renames a flag, fix the member's `cmd` in your config. No code change needed.

## Development

```bash
npm test
```

Tests use fake members, so they make no model calls.

## License

MIT
