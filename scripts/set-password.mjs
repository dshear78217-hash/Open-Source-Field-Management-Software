#!/usr/bin/env node
// Set an employee's password in D1. Prompts on hidden stdin; never prints or
// stores the plain password. Writes only the PBKDF2 hash via wrangler.
//
//   node scripts/set-password.mjs <username>
//   node scripts/set-password.mjs <username> --local    # local D1 (tests / reset)
//
// Default target: `npx wrangler d1 execute code-plus-fsm --remote --command ...`
import { stdin, stdout, stderr } from 'node:process';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { hashPassword, validUsername } from '../functions/lib/auth.js';

const args = process.argv.slice(2).filter(a => a !== '--');
const local = args.includes('--local');
const username = validUsername(args.find(a => !a.startsWith('-')));
if (!username) {
  stderr.write('Usage: node scripts/set-password.mjs <username> [--local]\n');
  process.exit(2);
}

function promptHidden(label) {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: true });
    stdout.write(label);
    const isRaw = stdin.isTTY && typeof stdin.setRawMode === 'function';
    if (isRaw) stdin.setRawMode(true);
    let s = '';
    const onData = buf => {
      const c = buf.toString('utf8');
      if (c === '\n' || c === '\r') {
        cleanup();
        stdout.write('\n');
        resolve(s);
      } else if (c === '\u0003') { // Ctrl-C
        cleanup();
        stdout.write('\n');
        reject(new Error('cancelled'));
      } else if (c === '\u007f' || c === '\b') {
        s = s.slice(0, -1);
      } else if (c === '\u0015') { // Ctrl-U
        s = '';
      } else if (!c.includes('\u001b')) {
        s += c.replace(/[\r\n]/g, '');
      }
    };
    const cleanup = () => {
      stdin.off('data', onData);
      if (isRaw) stdin.setRawMode(false);
      rl.close();
    };
    stdin.on('data', onData);
  });
}

const password = stdin.isTTY
  ? await promptHidden(`New password for ${username}: `)
  : (await new Promise(r => { const rl = createInterface({ input: stdin }); let d = ''; rl.on('line', l => { d += l; rl.close(); }); rl.on('close', () => r(d)); })).replace(/\r?\n$/, '');

if (!password || password.length < 8) {
  stderr.write('Password must be at least 8 characters. Nothing was written.\n');
  process.exit(1);
}

const hash = await hashPassword(password);
// Only the hash goes on the wrangler command line — never the password.
const escaped = hash.replace(/'/g, "''");
const sql = `UPDATE users SET password_hash = '${escaped}' WHERE username = '${username.replace(/'/g, "''")}' COLLATE NOCASE AND active = 1`;
const wranglerArgs = ['wrangler', 'd1', 'execute', 'code-plus-fsm', local ? '--local' : '--remote', '--command', sql];
const r = spawnSync('npx', wranglerArgs, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
if (r.status !== 0) {
  stderr.write(r.stderr || r.stdout || 'wrangler failed\n');
  process.exit(r.status || 1);
}
const out = `${r.stdout || ''}\n${r.stderr || ''}`;
if (/error|Error|SQLITE/i.test(out) && !/changes["']?\s*:\s*[1-9]/.test(out)) {
  // wrangler still often exits 0; check for 0 rows if the JSON is there
}
if (/0 rows|changes":0|"changes": 0/i.test(out)) {
  stderr.write(`No active user named "${username}" was updated. Check the username and that migrations 0015–0016 are applied.\n`);
  process.exit(1);
}
stdout.write(`Password set for ${username}. They can sign in with that username.\n`);
