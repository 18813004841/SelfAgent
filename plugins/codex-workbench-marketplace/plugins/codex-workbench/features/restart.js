const cp = require('node:child_process');
const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

// Updating the plugin can remove the running version's cache before restart.
const helperSource = readFileSync(path.join(__dirname, '..', 'restart-codex.ps1'));

async function restart(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') throw Error('当前仅支持在 Windows 重启 Codex');
  const spawn = options.spawn || cp.spawn;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'selfagent-codex-restart-'));
  const helper = path.join(directory, 'restart-codex.ps1');
  const statusFile = path.join(directory, 'status');
  let child, spawnError, exitCode;
  let ready = false;
  try {
    await fs.writeFile(helper, helperSource);
    const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass', '-File', helper, '-StatusFile', statusFile, '-Schedule'];
    if (options.checkOnly) args.push('-CheckOnly');
    child = spawn('powershell.exe', args, {windowsHide: true, stdio: 'ignore'});
    child.once('error', error => { spawnError = error; });
    child.once('exit', code => { exitCode = code; });
    const deadline = Date.now() + 20000;
    do {
      if (spawnError) throw Error(`无法启动重启助手：${spawnError.message}`);
      const status = await fs.readFile(statusFile, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      const message = status.trim();
      if (message === 'READY') {
        ready = true;
        child.unref();
        return {message: '重启助手已就绪，Codex 即将关闭。'};
      }
      if (message.startsWith('ERROR:')) throw Error(message.slice(6).trim());
      if (exitCode !== undefined && exitCode !== 0) throw Error(`重启助手提前退出（退出码 ${exitCode}），请检查重启日志`);
      await delay(100);
    } while (Date.now() < deadline);
    throw Error('重启助手未响应，请检查重启日志');
  } finally {
    if (!ready && child && exitCode === undefined) child.kill();
    if (!ready || options.checkOnly) await fs.rm(directory, {recursive: true, force: true}).catch(() => {});
  }
}

module.exports = {restart};
