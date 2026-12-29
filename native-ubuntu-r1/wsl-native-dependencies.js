import { resolveWslConfig, effectiveCwd } from '../wsl-settings.js';
// Preset-scoped native dependency query. It never installs, rewrites PATH, or
// executes Corepack/pnpm (which can fetch or activate a package manager).
import { posix } from 'node:path';
import { harnessPackage } from './wsl-native-harness.js';
import { toLinuxPath } from './wsl-native-path.js';
const { default: z } = await harnessPackage('@deepseek-ai/schemastery');
const { defineTool } = await harnessPackage('@deepseek-ai/dsh-tools');
const { HarnessError } = await harnessPackage('@deepseek-ai/dsh-llm');
const { MAX_TIMER_DELAY_MS } = await harnessPackage('@deepseek-ai/dsh-timeout');

export const name = 'wsl-native-workspace-dependencies';
export const inject = ['tools', 'subprocess'];
export const Config = z.object({
  distro: z.string().required(false),
  defaultWorkdir: z.string().required(false),
  python: z.string().required(false),
  node: z.string().required(false),
  npm: z.string().required(false),
  pnpm: z.string().required(false),
  requireOfficePackages: z.boolean().default(true),
  rawOutputMaxBytes: z.number().default(1024 * 1024),
  stderrMaxBytes: z.number().default(65536),
  graceMs: z.number().default(3000),
  timeoutMs: z.number().default(30000),
});

// The configured interpreter owns its venv; do not realpath its argv[0].
// sys.executable preserves that spelling, while sysconfig reports its actual libs.
export const PROBE = String.raw`
import importlib
import importlib.metadata as metadata
import json, os, subprocess, sys, sysconfig
cfg = json.load(sys.stdin)
required = ['numpy', 'pandas', 'python-docx', 'python-pptx', 'openpyxl', 'Pillow', 'lxml', 'XlsxWriter']
distributions = {}
for dist in metadata.distributions():
    name = dist.metadata.get('Name')
    if name:
        distributions[name] = dist.version
missing = []
for name in required:
    try:
        metadata.version(name)
    except metadata.PackageNotFoundError:
        missing.append(name)
if cfg['requireOfficePackages'] and missing:
    raise RuntimeError('native Python environment lacks required packages: ' + ', '.join(missing) + '; provision the configured environment outside this tool')
if cfg['requireOfficePackages']:
    for module in ['numpy', 'pandas', 'docx', 'pptx', 'openpyxl', 'PIL', 'lxml.etree', 'xlsxwriter']:
        try:
            importlib.import_module(module)
        except Exception as error:
            raise RuntimeError('native Python package is installed but unusable: ' + module + ': ' + str(error)) from error
paths = {
    'python': os.path.abspath(sys.executable),
    'pythonPackages': sysconfig.get_path('purelib'),
    'pythonDistributions': distributions,
}
if not os.path.isdir(paths['pythonPackages']):
    raise RuntimeError('native Python library directory does not exist: ' + str(paths['pythonPackages']))
def run(argv):
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, timeout=10, check=True)
    return result.stdout.strip()
node = cfg['node']
if os.path.isfile(node) and os.access(node, os.X_OK):
    # Verify this is a runnable native Node, not a Windows path or stale symlink.
    if run([node, '-p', 'process.platform']) != 'linux':
        raise RuntimeError('configured Node does not report Linux')
    paths['node'] = node
    pnpm = cfg['pnpm']
    if os.path.isfile(pnpm) and os.access(pnpm, os.R_OK):
        paths['pnpm'] = pnpm
        package_root = os.path.dirname(os.path.dirname(os.path.dirname(pnpm)))
        if os.path.isdir(package_root):
            paths['nodePackages'] = package_root
    if 'nodePackages' not in paths:
        npm = cfg['npm']
        if os.path.isfile(npm) and os.access(npm, os.X_OK):
            # Inspect the installed npm CLI's package layout without executing npm:
            # even an npm query may create debug logs/cache directories.
            root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(npm))))
            if os.path.isdir(os.path.join(root, 'npm')):
                paths['nodePackages'] = root
        if 'nodePackages' not in paths:
            roots = json.loads(run([node, '-p', "JSON.stringify(require('module').globalPaths)"]))
            for root in roots:
                if os.path.isabs(root) and os.path.isdir(root):
                    paths['nodePackages'] = root
                    break
print(json.dumps(paths, ensure_ascii=False))
`;

function failure(message, code = 'DEPENDENCIES_FAILED', cause) {
  return new HarnessError(`WSL workspace dependencies: ${message}`, code, cause === undefined ? undefined : { cause });
}
function linuxPath(value, distro) {
  if (typeof value !== 'string' || value.includes('\0') || /^[A-Za-z]:(?![\\/])/.test(value)) {
    throw new Error('invalid native dependency path');
  }
  const path = toLinuxPath(value, distro);
  if (!posix.isAbsolute(path) || path.startsWith('//') || path.includes('\\')) {
    throw new Error(`dependency paths must be absolute Linux paths: ${value}`);
  }
  // Native executables and scripts must not be translated Windows installations.
  return path;
}
function interpreterPath(value, distro) {
  const path = linuxPath(value, distro);
  if (/^\/mnt\/[a-z](?:\/|$)/i.test(path) || /\.(?:exe|cmd|bat)$/i.test(path)) {
    throw new Error(`dependency executable must be native Linux, not a Windows installation: ${value}`);
  }
  return path;
}
function validateValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('probe returned a non-object');
  const allowed = new Set(['python', 'pythonPackages', 'pythonDistributions', 'node', 'pnpm', 'nodePackages']);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw failure(`unexpected probe field ${key}`);
  for (const key of ['python', 'pythonPackages', 'node', 'pnpm', 'nodePackages']) {
    if (key === 'python' || key === 'pythonPackages' || value[key] !== undefined) {
      if (typeof value[key] !== 'string' || !posix.isAbsolute(value[key]) || value[key].startsWith('//') || value[key].includes('\\')) {
        throw failure(`probe returned invalid ${key} path`);
      }
    }
  }
  const packages = value.pythonDistributions;
  if (!packages || typeof packages !== 'object' || Array.isArray(packages) || Object.values(packages).some(v => typeof v !== 'string')) {
    throw failure('probe returned invalid Python distributions');
  }
  return value;
}
export async function probeDependencies(ctx, config, exec) {
  if (exec.signal.aborted) throw failure('query aborted', 'DEPENDENCIES_ABORTED');
  const cwd = linuxPath(effectiveCwd(ctx, exec.agent?.session, config.defaultWorkdir), config.distro);
  const request = {
    python: interpreterPath(config.python, config.distro),
    node: interpreterPath(config.node, config.distro),
    npm: interpreterPath(config.npm, config.distro),
    pnpm: interpreterPath(config.pnpm, config.distro),
    requireOfficePackages: config.requireOfficePackages,
  };
  let handle, outcome;
  try {
    handle = ctx.subprocess.spawn({
      argv: [request.python, '-I', '-B', '-c', PROBE],
      cwd,
      stdio: {
        stdin: { data: JSON.stringify(request) },
        stdout: { maxBytes: config.rawOutputMaxBytes },
        stderr: { maxBytes: config.stderrMaxBytes },
      },
      graceMs: config.graceMs,
      signal: exec.signal,
    });
    outcome = await handle.done;
  } catch (error) {
    if (exec.signal.aborted) throw failure('query aborted', 'DEPENDENCIES_ABORTED', error);
    throw failure('native probe could not complete; verify the configured interpreter exists', 'DEPENDENCIES_FAILED', error);
  }
  if (exec.signal.aborted) throw failure('query aborted', 'DEPENDENCIES_ABORTED');
  const stdout = handle.collected.stdout?.readFrom(0);
  const stderr = handle.collected.stderr?.readFrom(0);
  if (!stdout || !stderr) throw failure('native probe returned no collected streams');
  if (outcome.signal !== null || outcome.exitCode !== 0) {
    throw failure(`native probe failed (exit ${outcome.exitCode}, signal ${outcome.signal}): ${stderr.text.trim()}${stderr.lossy ? ' [stderr truncated]' : ''}`);
  }
  if (stdout.lossy || Buffer.byteLength(stdout.text, 'utf8') > config.rawOutputMaxBytes) {
    throw failure('native dependency metadata exceeded its complete-output budget', 'DEPENDENCIES_RAW_OUTPUT_OVERFLOW');
  }
  let value;
  try { value = JSON.parse(stdout.text); } catch (error) { throw failure('native probe returned malformed JSON', 'DEPENDENCIES_FAILED', error); }
  return validateValue(value);
}
export function apply(ctx, config) {
  config = resolveWslConfig(config);
  for (const key of ['rawOutputMaxBytes', 'stderrMaxBytes', 'graceMs', 'timeoutMs']) {
    if (!Number.isInteger(config[key]) || config[key] < 1 || ((key === 'graceMs' || key === 'timeoutMs') && config[key] > MAX_TIMER_DELAY_MS)) {
      throw new Error(`wsl-native-workspace-dependencies: invalid ${key}`);
    }
  }
  linuxPath(config.defaultWorkdir, config.distro);
  for (const key of ['python', 'node', 'npm', 'pnpm']) interpreterPath(config[key], config.distro);
  ctx.tools.register(defineTool({
    name: 'load_workspace_dependencies',
    description: 'Get verified absolute Linux Python, Node.js, pnpm script and library paths for this WSL Native preset, plus the distributions actually installed in its configured Python environment. Missing optional Node/pnpm paths are omitted. This read-only query installs nothing and changes neither PATH nor package-manager settings. When node and pnpm are present, run pnpm with that Node executable and script path.',
    parameters: {},
    timeoutMs: config.timeoutMs,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          python: { type: 'string', required: true },
          node: { type: 'string', description: 'Absent when the native Node executable is not installed.' },
          pnpm: { type: 'string', description: 'Absent when the configured native pnpm script is not installed.' },
          pythonPackages: { type: 'string', required: true },
          nodePackages: { type: 'string', description: 'An existing native Node package directory, when available.' },
          pythonDistributions: { type: 'object', additionalProperties: true, required: true, description: 'Distribution names and versions actually detected in the configured native Python environment.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, undefined, 2) }],
    },
    execute: (_args, exec) => probeDependencies(ctx, config, exec),
    presentCall: () => ({ card: 'generic', title: 'Load workspace dependencies', kind: 'read' }),
  }));
}
