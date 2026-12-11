// Trusted local operator only. Never place this key in the public app configuration.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';

const role = process.argv[2];
if (!['cafe', 'cinema', 'gym', 'customer'].includes(role)) {
  throw new Error('Specify cafe, cinema, gym or customer (legacy demo account).');
}
const bootstrap = process.env.LOYALTY_BOOTSTRAP_DIR ?? '/bootstrap';
const { accounts } = JSON.parse(await readFile(join(bootstrap, 'keys.json'), 'utf8'));
const key = accounts[role];
if (!key) throw new Error('Account not present in the bootstrap volume.');
console.log(`Account: ${privateKeyToAccount(key).address}\nPrivate key: ${key}`);
