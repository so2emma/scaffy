import { cpSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('monaco-editor/package.json'));
// Serve workers and language modules from the same origin as the preview.
cpSync(join(root, 'min/vs'), 'public/monaco/vs', { recursive: true });
