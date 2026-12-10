/**
 * Termpaper's page runtime (src/protocol/runtime/*.ts, the RFC's Page Runtime) is TypeScript, type-checked
 * and linted, that runs inside each page's frame, not in the app: an import of one with `?runtime` gives its
 * code as a string, its types stripped by esbuild, for the app to put into the page.
 */
import { readFile } from 'node:fs/promises';
import { transformWithEsbuild, type Plugin } from 'vite';

const SUFFIX = '?runtime';

export function runtimeString(): Plugin {
  return {
    name: 'termpaper-runtime-string',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!source.endsWith(SUFFIX)) return null;
      const resolved = await this.resolve(source.slice(0, -SUFFIX.length), importer, { skipSelf: true });
      return resolved ? `${resolved.id}${SUFFIX}` : null;
    },
    async load(id) {
      if (!id.endsWith(SUFFIX)) return null;
      const file = id.slice(0, -SUFFIX.length);
      this.addWatchFile(file);
      const { code } = await transformWithEsbuild(await readFile(file, 'utf8'), file, { loader: 'ts', target: 'es2020', legalComments: 'none' });
      return `export default ${JSON.stringify(code)};`;
    },
  };
}
