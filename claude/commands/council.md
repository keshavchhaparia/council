---
description: Get a second opinion from Codex and Gemini (1 call each). Name one (e.g. "gemini") to ask only that one. Start with "debate" to allow one follow-up round.
argument-hint: [debate] [gemini|codex] [what you want feedback on]
allowed-tools: Bash(council feedback:*), Write
---

The user wants a second opinion from the other models on what we are working on: $ARGUMENTS

Their tokens cost real quota, so keep it tight.

1. **Write a brief** to a new file in your scratchpad or `$TMPDIR`, using these headings: `Goal`, `Constraints`, `Evidence` (exact excerpts, errors, diffs or paths, not your paraphrase of them), `Question`. Include the evidence that could prove your view wrong, not only what supports it. Do not paste the whole conversation. Aim for under 400 words unless the user named files to include in full. Never include secrets, tokens, `.env` contents or personal data.
2. **Write your current view** (what you would do and why, in a few lines) to a second file.
3. **Run it once:**
   `council feedback --as claude "<one-line question>" -c <brief file> --view <view file>`
   This makes one call to each of Codex and Gemini and nothing else. If the user named specific models (for example "gemini", "ask codex", or both), add `-m <names>` (comma-separated, e.g. `-m gemini`) so only those are asked. Run it in the foreground with a 5-minute timeout.
4. **Report back:** for each member, quote their `STANCE` and `VERDICT` lines word for word, then their most useful point in a line or two. Do not soften criticism of your own view. Then give your own answer: what you would now change, and what you still disagree with and why. If a member failed, say so in one line and carry on with the rest.
5. **Only if the arguments start with "debate"** and a real disagreement remains: update your view file with your revised position, and run `council feedback` exactly once more with a question that names only the open disagreements. Report the result the same way, then stop.

Never run `council` more times than this, and never run the full council (`council "question"` without `feedback`) unless the user asks for it by name.
