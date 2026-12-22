const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');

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

const methods = {
  target:'debug_editor_target', attach:'debug_attach', status:'debug_status',
  add:'tracepoint_add', hits:'tracepoint_get_hits', remove:'tracepoint_remove', detach:'debug_detach'
};
function traceEntry(root) {
  const dir = path.join(root, 'Game', 'Tools', 'UnityTracepoint');
  const has = name => fs.statSync(path.join(dir,name), {throwIfNoEntry:false})?.isFile();
  if (has('server.py') && has('TraceBridge.cs')) return path.join(dir,'server.py');
  if (has('capture.py') && has('tracepoint.py')) return path.join(dir,'capture.py');
  return null;
}

class TracepointCli {
  constructor(root) {
    this.root = root;
    this.queue = Promise.resolve();
    this.sequence = 0;
  }

  async open() {
    const script = traceEntry(this.root);
    if (!script) throw Error('工程缺少 UnityTracepoint/server.py 和 TraceBridge.cs，请检查工程路径和分支。');
    this.mcp = path.basename(script) === 'server.py';
    const child = spawn('python', ['-B', '-u', script, ...(this.mcp ? [] : ['--session'])], {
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
        const message = JSON.parse(line.replace(/^\uFEFF/, ''));
        if (this.mcp && message.id === undefined) return;
        if (this.mcp && message.id !== this.sequence) throw Error('堆栈响应编号不匹配');
        this.pending?.resolve(message);
      } catch (error) {
        fail(error);
      }
    });
    if (this.mcp) {
      try {
        await this.rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'selfagent-trace',version:'1.0'}});
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
        const {tools} = await this.rpc('tools/list',{});
        const available = new Set(tools.map(t=>t.name));
        const missing = Object.values(methods).filter(name=>!available.has(name));
        if (missing.length) throw Error('堆栈服务缺少接口 '+missing.join('、'));
        return;
      } catch (error) {
        fail(error);
        throw error;
      }
    }
    const ready = await this.response();
    if (!ready.ready) {
      this.broken = true;
      child.stdin.end();
      throw Error('堆栈 CLI 不支持会话模式，请更新绑定工程');
    }
  }

  async rpc(method,params) {
    const reply = await this.response({jsonrpc:'2.0',id:++this.sequence,method,params});
    if (reply.error) throw Error(reply.error.message || '堆栈服务请求失败');
    return reply.result;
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
        if (this.mcp) {
          const result = await this.rpc('tools/call',{name:methods[command],arguments:args || {}});
          const text = result.content?.find(item=>item.type==='text')?.text;
          if (result.isError || !text) throw Error(text || '堆栈服务没有返回数据');
          return JSON.parse(text);
        }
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

module.exports = { TracepointCli, dynamicTools, traceEntry };
