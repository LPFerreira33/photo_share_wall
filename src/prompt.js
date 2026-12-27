// Interactive first-run setup questions (Windows console).
// Passwords are read with echo suppressed when the terminal allows it.
import readline from 'node:readline/promises';

export async function ask(question, { defaultValue } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultValue !== undefined ? ` [${defaultValue}]` : '';
    const answer = (await rl.question(`${question}${suffix}: `)).trim();
    return answer || defaultValue || '';
  } finally {
    rl.close();
  }
}

export async function askPassword(question) {
  const stdin = process.stdin;
  const stdout = process.stdout;
  if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
    try {
      stdin.setRawMode(true);
      stdin.resume();
      stdout.write(`${question}: `);
      let value = '';
      return await new Promise((resolve) => {
        const onData = (chunk) => {
          for (const ch of String(chunk)) {
            if (ch === '\r' || ch === '\n') {
              stdin.setRawMode(false);
              stdin.pause();
              stdin.off('data', onData);
              stdout.write('\n');
              resolve(value);
            } else if (ch === '\x03') { // Ctrl+C
              stdin.setRawMode(false);
              stdin.pause();
              stdin.off('data', onData);
              process.exit(130);
            } else if (ch === '\x7f' || ch === '\b') {
              value = value.slice(0, -1);
              stdout.write('\b \b');
            } else {
              value += ch;
              stdout.write('*');
            }
          }
        };
        stdin.on('data', onData);
      });
    } catch {
      // Fall through to the echoing prompt below.
    }
  }
  return ask(question);
}

export async function askPasswordConfirmed(question) {
  for (;;) {
    const first = await askPassword(question);
    if (!first) { console.log('Password cannot be empty.'); continue; }
    const second = await askPassword(`Confirm ${question.toLowerCase()}`);
    if (first === second) return first;
    console.log('Passwords do not match, try again.');
  }
}
