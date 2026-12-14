const fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process');
const SOURCE='selfagent-workbench', PLUGIN='codex-workbench';
function command(args) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; & codex.cmd ${args.join(' ')}; exit $LASTEXITCODE`;
    const invocation = win ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] : args;
    cp.execFile(win ? 'powershell.exe' : 'codex', invocation,
      {timeout: 60000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8'},
      (err, out, stderr) => {
        if (err) reject(Error(stderr.trim() || '无法运行 Codex CLI，请确认已安装且在 PATH 中'));
        else resolve(out);
      });
  });
}
function compare(a,b){if(!/^\d+\.\d+\.\d+$/.test(a)||!/^\d+\.\d+\.\d+$/.test(b))throw Error('版本号格式无效');const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;}
async function check(current,run=command){let data;try{data=JSON.parse(await run(['plugin','marketplace','list','--json']));}catch(e){throw Error(`无法读取插件源：${e.message}`);}const source=data.marketplaces?.find(x=>x.name===SOURCE);if(!source?.root)throw Error('未配置插件源 selfagent-workbench');let latest;try{latest=JSON.parse(fs.readFileSync(path.join(source.root,'plugins',PLUGIN,'.codex-plugin','plugin.json'),'utf8')).version;}catch{throw Error('无法读取插件源中的版本信息');}return {current,latest,available:compare(latest,current)>0};}
async function install(current, run = command) {
  const info = await check(current, run);
  if (!info.available) throw Error('没有可安装的新版本');
  const pluginId = `${PLUGIN}@${SOURCE}`;
  const {installed} = JSON.parse(await run(['plugin', 'list', '--marketplace', SOURCE, '--json']));
  const cachedVersion = installed?.find(plugin => plugin.pluginId === pluginId && plugin.enabled)?.version;
  if (cachedVersion && compare(cachedVersion, info.latest) >= 0) {
    return {version: cachedVersion, message: '更新已安装，请重启 Codex 以加载新版本'};
  }
  const result = JSON.parse(await run(['plugin', 'add', pluginId, '--json']));
  if (!result.version || compare(result.version, current) <= 0) throw Error('Codex CLI 未安装更新版本');
  return {version: result.version, message: '更新安装完成，请重启 Codex 以加载新版本'};
}
module.exports={check,install,compare};
