const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

const commands = {
  target: ['Find the local Unity Editor debugger endpoint', {}],
  attach: ['Attach to the local Unity Editor debugger', {}],
  status: ['Get debugger connection status', {}],
  add: ['Register an observation point at an exact executable line. Hits briefly suspend Unity.', {
    file: { type: 'string' }, line: { type: 'integer', minimum: 1 },
    maxHits: { type: 'integer', minimum: 1, maximum: 20 },
    timeoutSeconds: { type: 'integer', minimum: 1, maximum: 600 },
  }, ['file', 'line']],
  hits: ['Read captured stacks and observation point status', { tracepointId: { type: 'string' } }, ['tracepointId']],
  remove: ['Remove an observation point', { tracepointId: { type: 'string' } }, ['tracepointId']],
  detach: ['Remove all observation points and detach', {}],
};

const dynamicTools = Object.entries(commands).map(([command, [description, properties, required = []]]) => ({
  type: 'function',
  name: 'unity_trace_' + command,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));

const scriptPath = root => path.join(root, 'Game', 'Tools', 'UnityTracepoint', 'capture.py');

class TracepointCli {
  constructor(root) {
    this.root = root;
    this.queue = Promise.resolve();
  }

  async open() {
    const child = spawn('python', ['-B', '-u', scriptPath(this.root), '--session'], {
      cwd: this.root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    this.child = child;
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    this.closed = new Promise(resolve => child.once('close', resolve));
    const fail = error => {
      this.pending?.reject(error);
      this.broken = true;
      child.stdin.end();
    };
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.once('close', () => fail(Error(stderr || '堆栈 CLI 已退出')));
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        this.pending?.resolve(JSON.parse(line));
      } catch (error) {
        fail(error);
      }
    });
    const ready = await this.response();
    if (!ready.ready) {
      this.broken = true;
      child.stdin.end();
      throw Error('堆栈 CLI 不支持会话模式，请更新绑定工程');
    }
  }

  response(request) {
    return new Promise((resolve, reject) => {
      const finish = callback => value => {
        clearTimeout(timer);
        this.pending = null;
        callback(value);
      };
      const timer = setTimeout(() => {
        this.broken = true;
        this.child.stdin.end();
        this.pending?.reject(Error('堆栈 CLI 响应超时'));
      }, 80000);
      this.pending = { resolve: finish(resolve), reject: finish(reject) };
      if (request) this.child.stdin.write(JSON.stringify(request) + '\n');
    });
  }

  call(name, args) {
    const command = name.slice('unity_trace_'.length);
    if (!dynamicTools.some(tool => tool.name === name)) throw Error('未知的堆栈命令');
    const run = async () => {
      if (this.stopping || this.broken) throw Error('堆栈 CLI 会话已结束');
      if (!this.child) await this.open();
      const send = async (command, args) => {
        const response = await this.response({ command, args });
        if (!response.ok) throw Error(response.error || '堆栈 CLI 调用失败');
        return response.result;
      };
      if (command === 'attach') {
        const { host, port } = await send('target', {});
        return send('attach', { host, port });
      }
      return send(command, args);
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  async close() {
    this.stopping = true;
    if (!this.child) return;
    this.child.stdin.end();
    await this.closed;
  }
}

module.exports = { TracepointCli, dynamicTools, scriptPath };
