// Portable configuration. Discovery is read-only, cached and never runs at import.
import { execFileSync } from 'node:child_process';
import { win32, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toLinuxPath } from './native-ubuntu-r1/wsl-native-path.js';

const cache = new Map();
export const SETTING_KEYS = ['distro', 'user', 'home', 'defaultWorkdir', 'cwd', 'workerPath', 'wslPath', 'python', 'node', 'npm', 'pnpm'];
const ENV_KEYS = { distro: 'DISTRO', user: 'USER', home: 'HOME', defaultWorkdir: 'WORKDIR', workerPath: 'WORKER', wslPath: 'EXE', python: 'PYTHON', node: 'NODE', npm: 'NPM', pnpm: 'PNPM' };
export function defaultWslPath(env = process.env) {
  return win32.join(env.SystemRoot || env.WINDIR || 'C:\\Windows', 'System32', 'wsl.exe');
}
export function selectionArgs(config) {
  return [...(config.distro ? ['-d', config.distro] : []), ...(config.user ? ['-u', config.user] : [])];
}
export function discoverWsl(selection, run = execFileSync) {
  // stdin avoids wsl.exe's additional quote processing of -c command strings.
  const source = "import json,os,pwd\np=pwd.getpwuid(os.getuid())\nr=p.pw_dir+'/.local/share/dsh/wsl-native'\ndef tool(name):\n q=r+'/node/node_modules/.bin/'+name\n return q if os.path.isfile(q) and os.access(q,os.X_OK) else '/usr/bin/'+name\nprint(json.dumps(dict(distro=os.environ.get('WSL_DISTRO_NAME'),user=p.pw_name,home=p.pw_dir,node=tool('node'),npm=tool('npm'))))\n";
  const raw = run(selection.wslPath, [...selectionArgs(selection), '--cd', '/', '--exec', '/usr/bin/python3', '-I', '-B', '-'], {
    input: source, encoding: 'utf8', timeout: 15000, maxBuffer: 65536, windowsHide: true,
    env: { ...process.env, WSLENV: '' },
  });
  return JSON.parse(raw.trim());
}
export function resolveWslConfig(config = {}, { env = process.env, discover = discoverWsl } = {}) {
  const selected = {};
  for (const [key, suffix] of Object.entries(ENV_KEYS)) {
    const value = config[key] ?? env['DSH_WSL_' + suffix];
    if (value !== undefined && value !== '') selected[key] = value;
  }
  selected.wslPath ??= defaultWslPath(env);
  let detected = {};
  if (!selected.distro || !selected.user || !selected.home) {
    const key = JSON.stringify([selected.wslPath, selected.distro, selected.user]);
    // Test/custom discovery owns its own lifetime; only actual OS queries cache.
    if (discover === discoverWsl && cache.has(key)) detected = cache.get(key);
    else {
      try { detected = discover(selected); }
      catch (error) { throw new Error('WSL identity discovery failed; configure DSH_WSL_DISTRO/USER/HOME or install WSL with Python 3: ' + error.message, { cause: error }); }
      if (discover === discoverWsl) cache.set(key, detected);
    }
  }
  const identity = { ...detected, ...selected };
  for (const key of ['distro', 'user', 'home', 'wslPath']) {
    if (typeof identity[key] !== 'string' || !identity[key] || /[\0\r\n]/.test(identity[key])) throw new Error('Invalid WSL ' + key);
  }
  if (/[\\/]/.test(identity.distro) || /[\\/]/.test(identity.user)) throw new Error('Invalid WSL distro/user');
  const home = identity.home;
  const runtime = home + '/.local/share/dsh/wsl-native';
  const result = { ...identity,
    defaultWorkdir: selected.defaultWorkdir ?? home + '/.dsh/workspaces',
    // Execute the packaged worker, not an unversioned copy in a user's HOME.
    workerPath: selected.workerPath ?? toLinuxPath(fileURLToPath(new URL('./native-ubuntu-r1/wsl-native-worker.py', import.meta.url)), identity.distro),
    python: selected.python ?? runtime + '/python/bin/python', node: selected.node ?? detected.node ?? '/usr/bin/node', npm: selected.npm ?? detected.npm ?? '/usr/bin/npm',
    pnpm: selected.pnpm ?? runtime + '/node/node_modules/pnpm/bin/pnpm.cjs',
    ...Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)),
  };
  result.cwd ??= result.defaultWorkdir;
  for (const key of ['home', 'defaultWorkdir', 'workerPath', 'python', 'node', 'npm', 'pnpm']) {
    if (typeof result[key] !== 'string' || !posix.isAbsolute(result[key]) || result[key].startsWith('//') || /[\\\0\r\n]/.test(result[key])) throw new Error('WSL ' + key + ' must be an absolute Linux path');
  }
  return result;
}
export function hostWorkdir(config) {
  return '\\\\wsl.localhost\\' + config.distro + config.defaultWorkdir.replaceAll('/', '\\');
}
export function effectiveCwd(ctx, session, fallback) {
  // Changing cwd must not change sandbox workspaceRoot (the original project).
  return (session ? ctx.get?.('workingDirectory')?.get(session) ?? session.header.cwd : undefined) ?? fallback;
}
export function workerArgv(config) {
  return [config.wslPath, ...selectionArgs(config), '--cd', '/', '--exec',
    '/usr/bin/env', '-u', 'BASH_ENV', '-u', 'ENV', '-u', 'LD_PRELOAD', '-u', 'LD_AUDIT',
    '-u', 'PYTHONHOME', '-u', 'PYTHONPATH', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    '/bin/bash', '--noprofile', '--norc', '-c', 'builtin exec /usr/bin/python3 -I -B -u "$1"',
    'dsh-native-worker', config.workerPath];
}
