// The /council command template calls `council feedback`. Installing it
// rewrites that to this checkout's absolute script path, so the command works
// even when npm's global bin folder is not on PATH.
export function renderCommand(template, binPath) {
  const bin = /\s/.test(binPath) ? `"${binPath}"` : binPath;
  return template.replaceAll('council feedback', `${bin} feedback`);
}
