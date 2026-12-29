import { resolveWslConfig, workerArgv } from '../wsl-settings.js';
// A Linux execution-world subprocess provider. Windows is transport/UI only.
import { PassThrough, Writable, Duplex } from 'node:stream';
import readline from 'node:readline';
import path from 'node:path';
import { harnessPackage } from './wsl-native-harness.js';
import { toLinuxPath, localizeDshPaths } from './wsl-native-path.js';
const { SubprocessRuntime, SubprocessExecutableNotFoundError } = await harnessPackage('@deepseek-ai/dsh-subprocess');
const { default: z } = await harnessPackage('@deepseek-ai/schemastery');
const PROTOCOL = 1;

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  // Service initialization failures can precede a consumer attaching its reader.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

export class ByteCollector {
  constructor(maxBytes) { this.maxBytes = maxBytes; this.buffer = Buffer.alloc(0); this.begin = 0; this.end = 0; }
  push(bytes) {
    this.end += bytes.length;
    const combined = Buffer.concat([this.buffer, bytes]);
    const drop = Math.max(0, combined.length - this.maxBytes);
    this.buffer = drop ? Buffer.from(combined.subarray(drop)) : combined;
    this.begin += drop;
  }
  readFrom(fromByte) {
    if (!Number.isSafeInteger(fromByte) || fromByte < 0) throw new TypeError('output offset must be a non-negative integer');
    const start = Math.max(fromByte, this.begin);
    let bytes = this.buffer.subarray(Math.max(0, start - this.begin));
    // A lossy tail must not begin with half a UTF-8 character.
    if (fromByte < this.begin) while (bytes.length && (bytes[0] & 0xc0) === 0x80) bytes = bytes.subarray(1);
    let withheld = 0;
    if (!this.ended && bytes.length) {
      let lead = bytes.length - 1;
      while (lead > 0 && (bytes[lead] & 0xc0) === 0x80) lead--;
      const first = bytes[lead];
      const width = first >= 0xf0 && first <= 0xf4 ? 4 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xc2 && first <= 0xdf ? 2 : 1;
      if (bytes.length - lead < width) { withheld = bytes.length - lead; bytes = bytes.subarray(0, lead); }
    }
    return { text: bytes.toString('utf8'), nextOffset: this.end - withheld, lossy: fromByte < this.begin,
      ...(this.spillPath && fromByte < this.begin ? { spillPath: this.spillPath } : {}) };
  }
}

function validSpec(spec, terminal) {
  if (!spec || !Array.isArray(spec.argv) || !spec.argv.length || spec.argv.some(v => typeof v !== 'string' || v.includes('\0'))) throw new TypeError('argv must be a non-empty NUL-free string array');
  if (typeof spec.cwd !== 'string' || !spec.cwd || spec.cwd.includes('\0')) throw new TypeError('cwd must be a non-empty NUL-free string');
  if (!Number.isFinite(spec.graceMs) || spec.graceMs <= 0 || spec.graceMs > 2147483647) throw new TypeError('graceMs must be positive and no greater than 2147483647');
  spec.signal?.throwIfAborted();
  if (terminal) {
    for (const [key, min] of [['cols', 2], ['rows', 1]]) if (!Number.isSafeInteger(spec[key]) || spec[key] < min) throw new TypeError('invalid terminal ' + key);
  } else {
    if (!spec.stdio) throw new TypeError('stdio is required');
    for (const key of ['stdout', 'stderr']) {
      const mode = spec.stdio[key];
      if (mode !== 'pipe' && mode !== 'inherit' && (!mode || !Number.isSafeInteger(mode.maxBytes) || mode.maxBytes < 1)) throw new TypeError('invalid ' + key + ' collection mode');
      if (mode?.spill && (!Number.isSafeInteger(mode.spill.maxBytes) || mode.spill.maxBytes < 1)) throw new TypeError('invalid spill bound');
    }
  }
}

class WorkerChannel {
  constructor(provider, spec, terminal) {
    this.provider = provider; this.spec = spec; this.terminal = terminal;
    this.ready = deferred(); this.completion = deferred(); this.requests = new Map(); this.nextId = 0;
    this.collectors = {}; this.streams = {}; this.finished = false; this.exitFacts = undefined;
    this.output = terminal ? new PassThrough() : undefined;
    if (!terminal) for (const key of ['stdout', 'stderr']) {
      const mode = spec.stdio[key];
      if (mode === 'pipe') this.streams[key] = new PassThrough();
      else if (mode !== 'inherit') this.collectors[key] = new ByteCollector(mode.maxBytes);
    }
    if (!terminal && spec.stdio.control === 'pipe') {
      const channel = this;
      this.control = new Duplex({
        read() {},
        write(chunk, encoding, done) { channel.send({ type: 'control', data: Buffer.from(chunk).toString('base64') }, done); },
        final(done) { channel.send({ type: 'eof', stream: 'control' }, done); }
      });
    }
    this.raw = provider.host.spawn({
      argv: provider.workerArgv(), cwd: process.cwd(), graceMs: spec.graceMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 65536 } },
      env: { WSLENV: '' }
    });
    if (!this.raw.stdin || !this.raw.stdout) throw new Error('WSL host transport does not provide pipe streams');
    this.lines = readline.createInterface({ input: this.raw.stdout, crlfDelay: Infinity });
    this.lines.on('line', line => {
      if (!line) return;
      try { this.receive(JSON.parse(line)); }
      catch (error) { this.fail(new Error('WSL worker protocol failure: ' + error.message)); this.raw.terminate(); }
    });
    this.raw.stdout.on('error', error => this.fail(error));
    this.raw.done.then(outcome => {
      if (this.finished) return;
      if (this.exitFacts !== undefined) this.finish(this.exitFacts);
      else {
        const diagnostic = this.raw.collected.stderr?.readFrom(0).text ?? '';
        this.fail(new Error(`WSL worker exited without Linux quiescence receipt (${outcome.exitCode}): ${diagnostic}`));
      }
    }, error => this.fail(error));
    const packet = provider.startPacket(spec, terminal);
    this.send(packet);
    if (!terminal && spec.stdio.stdin !== 'ignore') {
      const channel = this;
      this.stdin = new Writable({
        write(chunk, encoding, done) { channel.send({ type: 'stdin', data: Buffer.from(chunk).toString('base64') }, done); },
        final(done) { channel.send({ type: 'eof', stream: 'stdin' }, done); }
      });
      if (typeof spec.stdio.stdin === 'object') this.stdin.end(spec.stdio.stdin.data);
    }
    this.onAbort = () => this.terminate();
    spec.signal?.addEventListener('abort', this.onAbort, { once: true });
    if (spec.signal?.aborted) this.terminate();
  }
  send(packet, done) {
    if (this.finished) { done?.(new Error('WSL process has exited')); return; }
    try { this.raw.stdin.write(JSON.stringify(packet) + '\n', done); }
    catch (error) { done?.(error); this.fail(error); }
  }
  receive(packet) {
    switch (packet.type) {
      case 'ready':
        if (packet.protocol !== PROTOCOL) throw new Error('execution protocol mismatch');
        this.pid = packet.pid;
        for (const [key, filename] of Object.entries(packet.spill ?? {})) if (this.collectors[key]) this.collectors[key].spillPath = filename;
        this.ready.resolve(this);
        break;
      case 'output': {
        const bytes = Buffer.from(packet.data, 'base64');
        if (packet.stream === 'terminal' && this.output) this.pushPipe(this.output, bytes);
        else if (packet.stream === 'control' && this.control) this.control.push(bytes);
        else if (this.collectors[packet.stream]) this.collectors[packet.stream].push(bytes);
        else if (this.streams[packet.stream]) this.pushPipe(this.streams[packet.stream], bytes);
        else if (!this.terminal && this.spec.stdio[packet.stream] === 'inherit') process[packet.stream].write(bytes);
        break;
      }
      case 'reply': {
        const request = this.requests.get(packet.id);
        if (request) {
          this.requests.delete(packet.id); clearTimeout(request.timer);
          if (packet.error) request.reject(new Error(packet.error)); else request.resolve(packet.value);
        }
        break;
      }
      case 'exit':
        this.exitFacts = { exitCode: packet.exitCode, signal: packet.signal };
        // Receipt arrives only after all Linux output and managed descendants
        // drained. Final settlement also awaits the Windows transport close.
        this.raw.stdin.end();
        break;
      case 'error':
        this.fail(new Error('WSL native execution: ' + packet.error));
        this.raw.terminate();
        break;
      default: throw new Error('unknown worker message ' + packet.type);
    }
  }
  pushPipe(stream, bytes) {
    if (!stream.write(bytes) && !this.stopping) {
      this.lines.pause();
      stream.once('drain', () => { if (!this.finished) this.lines.resume(); });
    }
  }
  rpc(type, extra = {}) {
    if (this.finished) return Promise.reject(new Error('WSL terminal has exited'));
    const request = deferred(); const id = ++this.nextId;
    request.timer = setTimeout(() => { this.requests.delete(id); request.reject(new Error('WSL terminal request timed out: ' + type)); }, 15000);
    this.requests.set(id, request); this.send({ type, id, ...extra });
    return request.promise;
  }
  terminate() {
    if (this.finished || this.killTimer) return;
    this.stopping = true;
    // Continue draining the bounded Linux transport queue during teardown,
    // even if a pipe consumer has stopped reading its retained output.
    this.lines.resume();
    this.send({ type: 'terminate' });
    this.killTimer = setTimeout(() => { if (!this.finished) this.raw.terminate(); }, this.spec.graceMs + 20000);
  }
  release() {
    clearTimeout(this.killTimer);
    this.spec.signal?.removeEventListener('abort', this.onAbort);
    for (const request of this.requests.values()) { clearTimeout(request.timer); request.reject(new Error('WSL worker exited')); }
    this.requests.clear();
    this.lines.close();
    for (const collector of Object.values(this.collectors)) collector.ended = true;
    this.output?.end();
    for (const stream of Object.values(this.streams)) stream.end();
    this.control?.push(null);
    this.provider.channels.delete(this);
  }
  finish(outcome) {
    if (this.finished) return;
    this.finished = true; this.release(); this.completion.resolve(outcome);
  }
  fail(error) {
    if (this.finished) return;
    this.finished = true; this.release(); this.ready.reject(error); this.completion.reject(error);
  }
  async waitForExit(signal) {
    if (signal?.aborted) return false;
    if (!signal) { try { await this.completion.promise; return true; } catch { return false; } }
    let onAbort;
    const aborted = new Promise(resolve => { onAbort = () => resolve(false); signal.addEventListener('abort', onAbort, { once: true }); });
    try { return await Promise.race([this.completion.promise.then(() => true, () => false), aborted]); }
    finally { signal.removeEventListener('abort', onAbort); }
  }
}

export class WslNativeSubprocess extends SubprocessRuntime {
  static inject = ['wslHostSubprocess'];
  static Config = z.object({
    distro: z.string().required(false), user: z.string().required(false), home: z.string().required(false),
    defaultWorkdir: z.string().required(false),
    workerPath: z.string().required(false),
    wslPath: z.string().required(false)
  });
  constructor(ctx, config) {
    super(ctx); this.config = resolveWslConfig(config); this.host = ctx.wslHostSubprocess; this.channels = new Set();
    ctx.effect(() => async () => {
      const channels = [...this.channels]; for (const channel of channels) channel.terminate();
      await Promise.all(channels.map(channel => channel.waitForExit()));
    });
  }
  linuxCwd(cwd) {
    const translated = toLinuxPath(cwd || this.config.defaultWorkdir, this.config.distro);
    if (!translated.startsWith('/')) throw new Error('WSL cwd must be absolute: ' + translated);
    return path.posix.normalize(translated);
  }
  workerArgv() { return workerArgv(this.config); }
  startPacket(spec, terminal) {
    const env = localizeDshPaths(spec.env ?? {}, this.config.distro);
    return { protocol: PROTOCOL, mode: terminal ? 'terminal' : 'process', argv: [...spec.argv], cwd: this.linuxCwd(spec.cwd), env,
      graceMs: spec.graceMs, ...(terminal ? { cols: spec.cols, rows: spec.rows, terminalType: spec.terminalType } : {
        stdin: spec.stdio.stdin === 'ignore' ? 'ignore' : 'pipe', control: spec.stdio.control === 'pipe',
        spill: Object.fromEntries(['stdout', 'stderr'].filter(key => spec.stdio[key]?.spill).map(key => [key, spec.stdio[key].spill.maxBytes]))
      }) };
  }
  async resolveExecutable(command, env, signal) {
    signal?.throwIfAborted();
    const handle = this.host.spawn({ argv: this.workerArgv(), cwd: process.cwd(), graceMs: 3000,
      stdio: { stdin: { data: JSON.stringify({ protocol: PROTOCOL, operation: 'resolve', command,
        env: localizeDshPaths(env ?? {}, this.config.distro) }) + '\n' }, stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
      signal, env: { WSLENV: '' } });
    await handle.done;
    const output = handle.collected.stdout.readFrom(0);
    if (output.lossy) throw new Error('Linux executable resolution output overflow');
    const packet = JSON.parse(output.text.trim());
    if (packet.type !== 'resolved') {
      if (packet.errno === 2) throw new SubprocessExecutableNotFoundError(packet.error);
      throw new Error('WSL executable resolution failed: ' + packet.error);
    }
    return packet.path;
  }
  async environmentReport(cwd, initialize = false, signal) {
    signal?.throwIfAborted();
    if (typeof initialize !== 'boolean') throw new TypeError('initialize must be a boolean');
    const packet = { protocol: PROTOCOL, operation: 'environment', defaultWorkdir: this.config.defaultWorkdir,
      cwd: cwd ? this.linuxCwd(cwd) : undefined, initialize, env: {} };
    const timeout = AbortSignal.timeout(45000);
    const handle = this.host.spawn({ argv: this.workerArgv(), cwd: process.cwd(), graceMs: 3000,
      stdio: { stdin: { data: JSON.stringify(packet) + '\n' }, stdout: { maxBytes: 1048576 }, stderr: { maxBytes: 65536 } },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, env: { WSLENV: '' } });
    const result = await handle.done;
    const output = handle.collected.stdout.readFrom(0);
    if (output.lossy) throw new Error('WSL environment report output overflow');
    let reply;
    try { reply = JSON.parse(output.text.trim()); }
    catch { throw new Error('WSL environment report did not return valid JSON: ' + handle.collected.stderr.readFrom(0).text); }
    if (result.exitCode !== 0 || reply.type !== 'environment') throw new Error('WSL environment report failed: ' + (reply.error ?? result.exitCode));
    return reply.report;
  }
  async terminalEnvironment(signal) { signal?.throwIfAborted(); return { platform: 'posix', defaultShell: '/bin/bash' }; }
  makeChannel(spec, terminal) {
    validSpec(spec, terminal); this.linuxCwd(spec.cwd);
    const channel = new WorkerChannel(this, spec, terminal); this.channels.add(channel);
    // Per-call effect follows the calling Agent/context as well as the provider
    // generation lifetime. Teardown never leaves an owned Linux range behind.
    this.ctx.effect(() => async () => { channel.terminate(); await channel.waitForExit(); });
    return channel;
  }
  spawn(spec) {
    const channel = this.makeChannel(spec, false);
    return { stdin: channel.stdin, stdout: channel.streams.stdout, stderr: channel.streams.stderr, control: channel.control,
      collected: channel.collectors, done: channel.completion.promise,
      terminate: () => channel.terminate(), waitForExit: signal => channel.waitForExit(signal) };
  }
  async spawnTerminal(spec) {
    const channel = this.makeChannel(spec, true);
    await channel.ready.promise;
    return { pid: channel.pid, output: channel.output, done: channel.completion.promise,
      write: data => channel.rpc('stdin', { data: Buffer.from(data, 'utf8').toString('base64') }).then(() => undefined),
      resize: (cols, rows) => channel.rpc('resize', { cols, rows }).then(() => undefined),
      inspectForeground: () => channel.rpc('foreground').then(value => value ?? undefined),
      inspectActivity: () => channel.rpc('activity'),
      signalForeground: signal => channel.rpc('signal', { signal }),
      terminate: async () => { channel.terminate(); if (!await channel.waitForExit()) throw new Error('WSL terminal cleanup could not verify Linux quiescence'); } };
  }
}
export default WslNativeSubprocess;
