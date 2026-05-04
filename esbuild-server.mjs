import { build } from 'esbuild';
import { resolve, join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = __dirname;

await build({
  entryPoints: [join(root, 'server/index.ts')],
  platform: 'node',
  packages: 'external',
  bundle: true,
  format: 'esm',
  external: ['vite', 'vite.config.ts'],
  outfile: join(root, 'dist/index.js'),
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  alias: {
    '@server': join(root, 'server'),
    '@db': join(root, 'server/db.ts'),
    '@db/schema': join(root, 'drizzle/schema.ts'),
    '@shared': join(root, 'shared'),
    '@drizzle': join(root, 'drizzle'),
    '@server/state-machine/StateMachine': join(root, 'server/workflow-engine/state-machine/StateMachine.ts'),
  },
  logLevel: 'info',
});

console.log('Server build complete!');
