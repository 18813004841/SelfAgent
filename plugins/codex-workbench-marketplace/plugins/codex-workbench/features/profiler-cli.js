const { execFile, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const tools = [
  ['profiler_start', 'Watch an exact Unity Profiler marker', {
    marker: { type: 'string', minLength: 1, maxLength: 200 },
    timeout: { type: 'integer', minimum: 1, maximum: 600 },
  }, ['marker']],
  ['profiler_status', 'Read the current watch registration status and result'],
  ['profiler_cancel', 'Request cancellation of the current watch'],
].map(([name, description, properties = {}, required = []]) => ({
  type: 'function', name, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));

class ProfilerCli {
  constructor(root) {
    this.script = path.join(root, 'Game', 'Tools', 'UnityTracepoint', 'profiler_watch.py');
    this.options = { cwd: root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };
  }

  call(tool, args) {
    if (tool === 'profiler_start') return this.start(args);
    if (tool === 'profiler_status') return this.status();
    if (tool === 'profiler_cancel') return this.cancel();
    throw Error('未知的 Profiler 命令');
  }

  start({ marker, timeout = 60 } = {}) {
    if (this.stopping) throw Error('Profiler 会话已结束');
    if (this.watch && !this.watch.done) throw Error('已有监听进行中');
    if (typeof marker !== 'string' || !marker.trim() || marker.length > 200 ||
        !Number.isInteger(timeout) || timeout < 1 || timeout > 600) throw Error('无效标记或超时');

    const id = randomBytes(16).toString('hex');
    const watch = this.watch = { id, status: 'starting', done: false };
    const child = spawn('python', ['-B', this.script, '--marker=' + marker, '--timeout', String(timeout), '--id', id], {
      ...this.options, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let diagnostics = '';
    let ready;
    this.readyToCancel = new Promise(resolve => { ready = resolve; });
    child.stdout.setEncoding('utf8').on('data', text => { output += text; });
    child.stderr.setEncoding('utf8').on('data', text => {
      diagnostics = (diagnostics + text).slice(-4000);
      if (diagnostics.includes('Profiler watch ID: ' + id)) ready();
      if (watch.status === 'starting' && diagnostics.includes('Profiler watch registered')) watch.status = 'watching';
    });
    child.on('error', error => { watch.error = error.message; });
    child.once('close', (code, signal) => {
      watch.done = true;
      ready();
      try {
        const result = JSON.parse(output);
        if (result.id !== id || !['completed', 'expired', 'cancelled', 'failed', 'interrupted'].includes(result.status)) {
          throw Error('Profiler CLI 返回了无效的采集结果');
        }
        watch.result = result;
        watch.status = result.status;
        if (result.error) watch.error = result.error;
      } catch (error) {
        watch.status = 'failed';
        watch.error ||= diagnostics.trim() || `Profiler CLI 已退出（${signal || code}）：${error.message}`;
      }
    });
    return this.summary();
  }

  summary() {
    const { result, ...state } = this.status();
    return state;
  }

  status() {
    return this.watch ? { ...this.watch } : { status: 'idle' };
  }

  async cancel() {
    const watch = this.watch;
    if (!watch || watch.done || watch.status === 'cancelling') return this.summary();
    if (!this.cancelling) {
      this.cancelling = this.readyToCancel.then(() => {
        if (!watch.done) return run('python', ['-B', this.script, '--cancel', watch.id], { ...this.options, timeout: 10000 });
      })
        .then(() => { if (!watch.done) watch.status = 'cancelling'; })
        .catch(error => { throw Error(error.stderr?.trim() || error.message); })
        .finally(() => { this.cancelling = null; });
    }
    await this.cancelling;
    return this.summary();
  }

  close() {
    this.stopping = true;
    return this.cancel();
  }
}

module.exports = { ProfilerCli, profilerTools: tools };
