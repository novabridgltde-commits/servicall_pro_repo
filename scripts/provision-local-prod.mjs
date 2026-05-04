import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const envPath = new URL('../.env', import.meta.url);
const raw = fs.readFileSync(envPath, 'utf8');
const env = {};
for (const line of raw.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
  const index = trimmed.indexOf('=');
  env[trimmed.slice(0, index)] = trimmed.slice(index + 1);
}

if (!env.DATABASE_URL) throw new Error('DATABASE_URL absent de .env');
if (!env.REDIS_URL) throw new Error('REDIS_URL absent de .env');

const url = new URL(env.DATABASE_URL);
const dbUser = decodeURIComponent(url.username);
const dbPass = decodeURIComponent(url.password);
const dbName = url.pathname.replace(/^\//, '') || 'servicall';

if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbUser)) throw new Error(`Utilisateur PostgreSQL invalide: ${dbUser}`);
if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) throw new Error(`Base PostgreSQL invalide: ${dbName}`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} a échoué avec le code ${result.status}`);
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', shell: false, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} a échoué: ${result.stderr || result.stdout}`);
  return result.stdout;
}

const escapedPass = dbPass.replace(/'/g, "''");
run('sudo', ['-u', 'postgres', 'psql', '-v', 'ON_ERROR_STOP=1', '-c', `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${dbUser}') THEN CREATE ROLE ${dbUser} LOGIN PASSWORD '${escapedPass}'; ELSE ALTER ROLE ${dbUser} WITH LOGIN PASSWORD '${escapedPass}'; END IF; END $$;`]);

const exists = runCapture('sudo', ['-u', 'postgres', 'psql', '-tAc', `SELECT 1 FROM pg_database WHERE datname='${dbName}'`]).trim();
if (exists !== '1') {
  run('sudo', ['-u', 'postgres', 'createdb', '-O', dbUser, dbName]);
}

run('sudo', ['-u', 'postgres', 'psql', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-c', `GRANT ALL PRIVILEGES ON DATABASE ${dbName} TO ${dbUser}; GRANT ALL ON SCHEMA public TO ${dbUser}; ALTER SCHEMA public OWNER TO ${dbUser};`]);
run('psql', [env.DATABASE_URL, '-c', 'select current_database(), current_user;']);
run('redis-cli', ['-u', env.REDIS_URL, 'ping']);

console.log(`Provisionnement local validé pour PostgreSQL user=${dbUser}, db=${dbName} et Redis=${new URL(env.REDIS_URL).host}.`);
