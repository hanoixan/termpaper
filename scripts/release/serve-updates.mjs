// Serves a folder's files over HTTP on this machine alone (127.0.0.1), for the updater's end-to-end test
// (scripts/release/updater-e2e.ps1): a test build's updater reads latest.json and the installer from it.
//
//   node scripts/release/serve-updates.mjs --dir <folder> [--port 17633]
//
// GET only, files directly in the folder only; each request is logged on stdout. Ends on Ctrl+C.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file a request's path names in `dir`, or null: one plain file name, no folders. */
export function fileFor(dir, urlPath) {
  let name;
  try {
    name = decodeURIComponent(urlPath.split('?')[0].replace(/^\/+/, ''));
  } catch {
    return null;
  }
  if (!name || name !== basename(name) || name.startsWith('.') || /[\\/:]/.test(name)) return null;
  const file = join(dir, name);
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

function main(argv) {
  let dir = null;
  let port = 17633;
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--dir') dir = argv[i + 1];
    else if (argv[i] === '--port') port = Number(argv[i + 1]);
    else {
      console.error(`serve-updates: unknown argument ${argv[i]}`);
      process.exitCode = 2;
      return;
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('serve-updates: --port needs a port number (1-65535)');
    process.exitCode = 2;
    return;
  }
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error('serve-updates: --dir <existing folder> is needed');
    process.exitCode = 2;
    return;
  }
  const root = resolve(dir);
  createServer((req, res) => {
    const file = req.method === 'GET' ? fileFor(root, req.url ?? '/') : null;
    console.log(`${new Date().toISOString()} ${req.method} ${req.url} ${file ? 200 : 404}`);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    const type = file.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': statSync(file).size });
    createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`serving ${root} at http://127.0.0.1:${port}/`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main(process.argv.slice(2));
