/**
 * Working-directory reports from shells.
 *
 * OSC 7 (`file://host/path`, percent-encoded) is the common form; bash, zsh
 * and fish emit it with a prompt hook. OSC 9;9 (`9;<path>`, ConEmu/Windows
 * Terminal) is the easy form to emit from a PowerShell prompt.
 */

/** Path from an OSC 7 payload, with `/C:/x` turned into `C:\x`; null if malformed. */
export function parseOsc7(data: string): string | null {
  const encoded = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim())?.[1];
  if (encoded === undefined) return null;
  let path: string;
  try {
    path = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  const drive = /^\/([A-Za-z]:)(\/.*)?$/.exec(path);
  if (drive) return drive[1] + (drive[2] ?? '/').replace(/\//g, '\\');
  return path;
}

/**
 * Path from an OSC 9 payload if it is the `9;<path>` cwd form; null for the
 * other OSC 9 uses (notifications, progress), which must be left alone.
 */
export function parseOsc9Cwd(data: string): string | null {
  if (!data.startsWith('9;')) return null;
  let path = data.slice(2).trim();
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  return path || null;
}
