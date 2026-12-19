/**
 * The recipes Termpaper starts with (experimental flag `recipes`), for the platform it runs on: written into
 * the user's recipes folder the first time recipes are listed (store.ts), each once, so one the user changes
 * or deletes stays as they left it. Everyday tasks: git, ssh keys, ports in use, disk use, processes.
 */
type LibraryPlatform = 'windows' | 'mac' | 'linux';

const fence = (shell: string, text: string) => `\`\`\`${shell}\n${text}\n\`\`\``;
const recipe = (title: string, description: string, ...steps: string[]) => `# ${title}\n\n${description}\n\n${steps.join('\n\n')}\n`;

const UNIX: Readonly<Record<string, string>> = {
  'git status and recent commits': recipe('Git status and recent commits', 'Where the repository stands: changes, then the last {{count}} commits.',
    fence('sh', 'git status --short --branch\ngit log --oneline -n {{count:10}}')),
  'git new branch': recipe('Git: a new branch from the default one', 'Fetch, then start {{branch}} from origin\'s {{base}}.',
    fence('sh', 'git fetch origin\ngit switch -c {{branch}} origin/{{base:main}}')),
  'ssh new key': recipe('SSH: a new key', 'Make an ed25519 key for {{email}} at ~/.ssh/{{file}}, then show its public half.',
    fence('sh', 'ssh-keygen -t ed25519 -C "{{email}}" -f ~/.ssh/{{file:id_ed25519}}\ncat ~/.ssh/{{file:id_ed25519}}.pub')),
  'disk use': recipe('Disk use', 'Free space on each disk, then the biggest folders in {{folder}}.',
    fence('sh', 'df -h\ndu -sh {{folder:.}}/* 2>/dev/null | sort -h | tail -n 15')),
};

const MAC: Readonly<Record<string, string>> = {
  ...UNIX,
  'port in use': recipe('Port in use', 'What is listening on port {{port}}.', fence('sh', 'lsof -nP -iTCP:{{port:8080}} -sTCP:LISTEN')),
  'processes by cpu': recipe('Processes by CPU', 'The busiest processes.', fence('sh', 'ps -Ao pid,pcpu,pmem,comm -r | head -n 15')),
};

const LINUX: Readonly<Record<string, string>> = {
  ...UNIX,
  'port in use': recipe('Port in use', 'What is listening on port {{port}}.', fence('sh', 'ss -ltnp "sport = :{{port:8080}}"')),
  'processes by cpu': recipe('Processes by CPU', 'The busiest processes.', fence('sh', 'ps -eo pid,pcpu,pmem,comm --sort=-pcpu | head -n 15')),
};

const WINDOWS: Readonly<Record<string, string>> = {
  'git status and recent commits': recipe('Git status and recent commits', 'Where the repository stands: changes, then the last {{count}} commits.',
    fence('pwsh', 'git status --short --branch\ngit log --oneline -n {{count:10}}'), fence('sh', 'git status --short --branch\ngit log --oneline -n {{count:10}}')),
  'git new branch': recipe('Git: a new branch from the default one', 'Fetch, then start {{branch}} from origin\'s {{base}}.',
    fence('pwsh', 'git fetch origin\ngit switch -c {{branch}} origin/{{base:main}}'), fence('sh', 'git fetch origin\ngit switch -c {{branch}} origin/{{base:main}}')),
  'ssh new key': recipe('SSH: a new key', 'Make an ed25519 key for {{email}}, then show its public half.',
    fence('pwsh', 'ssh-keygen -t ed25519 -C "{{email}}" -f "$HOME\\.ssh\\{{file:id_ed25519}}"\nGet-Content "$HOME\\.ssh\\{{file:id_ed25519}}.pub"')),
  'disk use': recipe('Disk use', 'Free space on each drive.', fence('pwsh', 'Get-PSDrive -PSProvider FileSystem | Format-Table Name, Used, Free -AutoSize')),
  'port in use': recipe('Port in use', 'What is listening on port {{port}}.',
    fence('pwsh', 'Get-NetTCPConnection -State Listen -LocalPort {{port:8080}} | ForEach-Object { Get-Process -Id $_.OwningProcess }')),
  'processes by cpu': recipe('Processes by CPU', 'The busiest processes.', fence('pwsh', 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 15 Id, CPU, WS, ProcessName')),
};

/** The starting recipes for `platform`, by file name. */
export function libraryFor(platform: LibraryPlatform): Readonly<Record<string, string>> {
  return platform === 'windows' ? WINDOWS : platform === 'mac' ? MAC : LINUX;
}
