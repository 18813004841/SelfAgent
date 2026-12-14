const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const exec = promisify(execFile);
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

class AuthorizationRequired extends Error {
  constructor() { super('读取文档需要飞书授权。'); }
}

async function windowsCli() {
  // The npm .cmd shim interprets ampersands and percent escapes in OAuth URLs.
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const directory = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(directory)) continue;
    const binary = path.join(directory, 'lark-cli.exe');
    if ((await fs.stat(binary).catch(() => null))?.isFile()) return [binary];
    const launcher = path.join(directory, 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
    if ((await fs.stat(launcher).catch(() => null))?.isFile()) return [process.execPath, launcher];
  }
  throw Object.assign(Error('未找到飞书 CLI'), {code:'ENOENT'});
}

async function command(args, {cwd, timeout = 20000} = {}) {
  const [program, ...prefix] = process.platform === 'win32' ? await windowsCli() : ['lark-cli'];
  const {stdout} = await exec(program, [...prefix, ...args], {
    windowsHide: true, cwd, timeout, maxBuffer: 2 * 1024 * 1024,
    env: {...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'},
  });
  return stdout;
}

function parse(output) {
  try { return JSON.parse(output); } catch { return null; }
}

function documentUrl(link) {
  let url;
  try { url = new URL(link); } catch {}
  if (url?.protocol !== 'https:' || url.username || url.password || url.port
      || !/(^|\.)(feishu\.cn|larksuite\.com|doubao\.com)$/.test(url.hostname)
      || !/^\/(wiki|docx)\/[a-zA-Z0-9]+\/?$/.test(url.pathname)) {
    throw Error('请输入有效的飞书文档或知识库链接。');
  }
  return url.origin + url.pathname;
}

async function readDocuments(links, run = command, format = 'markdown') {
  if (!Array.isArray(links) || !links.length || links.length > 5) throw Error('请提供 1 至 5 个飞书文档链接。');
  const urls = [...new Set(links.map(documentUrl))];
  try {
    await run(['--version']);
  } catch (error) {
    if (error.code === 127 || error.code === 'ENOENT') {
      throw Error('未找到飞书 CLI。请运行 npm install -g @larksuite/cli，重启 Codex 后再试。');
    }
    throw Error('飞书 CLI 无法运行，请在终端检查 lark-cli --version。');
  }
  let status;
  try {
    status = parse(await run(['auth', 'status', '--json', '--verify']));
  } catch (error) {
    status = parse(error.stdout);
    if (!status) throw Error('无法验证飞书授权，请在终端检查 lark-cli auth status --json --verify。');
  }
  const user = status?.identities?.user;
  if (!status) throw Error('飞书 CLI 未返回有效的授权状态，请更新飞书 CLI 后重试。');
  if (status.identity === 'none' || !user || user.available === false || user.status === 'missing' || ['expired', 'revoked', 'invalid'].includes(user.tokenStatus)) {
    throw new AuthorizationRequired();
  }

  const documents = [];
  let total = 0;
  for (const url of urls) {
    let result;
    try {
      result = parse(await run(['docs', '+fetch', '--doc', url, '--as', 'user', '--doc-format', format, '--json']));
    } catch (error) {
      const details = parse(error.stderr)?.error;
      if (details?.type === 'auth' || details?.permission_violations?.length) throw new AuthorizationRequired();
      if (details?.type === 'api') throw Error(`无法读取第 ${documents.length + 1} 份文档，请确认已授权账号有该文档的阅读权限。`);
      throw Error(`读取第 ${documents.length + 1} 份飞书文档失败，请检查链接、网络或 CLI 状态。`);
    }
    const content = result?.data?.document?.content;
    if (result?.ok !== true || typeof content !== 'string' || !content.trim()) {
      throw Error(`第 ${documents.length + 1} 份飞书文档未返回正文。`);
    }
    total += content.length;
    if (total > 120000) throw Error('文档正文合计超过 12 万字符，请分批解读或使用较短文档。');
    documents.push({url, content});
  }
  return documents;
}

async function requestAuthorization(run = command) {
  let result;
  try {
    result = parse(await run(['auth', 'login', '--scope', 'docx:document:readonly', '--no-wait', '--json']));
  } catch {
    throw Error('无法发起飞书授权，请检查网络和飞书 CLI 配置。');
  }
  const {verification_url: url, device_code: deviceCode} = result ?? {};
  let verification;
  try { verification = new URL(url); } catch {}
  if (verification?.protocol !== 'https:' || verification.username || verification.password
      || !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(verification.hostname)
      || typeof deviceCode !== 'string' || !deviceCode) {
    throw Error('飞书 CLI 未返回有效的授权请求。');
  }
  let cwd;
  let qr = null;
  try {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'selfagent-lark-auth-'));
    await run(['auth', 'qrcode', url, '--output', 'authorization.png'], {cwd});
    const png = await fs.readFile(path.join(cwd, 'authorization.png'));
    qr = 'data:image/png;base64,' + png.toString('base64');
  } catch {
    // The browser verification link remains usable if local image generation fails.
  } finally {
    if (cwd) {
      await fs.rm(path.join(cwd, 'authorization.png'), {force:true}).catch(() => {});
      await fs.rmdir(cwd).catch(() => {});
    }
  }
  return {url, deviceCode, qr};
}

async function finishAuthorization(deviceCode, run = command) {
  try {
    await run(['auth', 'login', '--device-code', deviceCode, '--json'], {timeout:310000});
  } catch {
    throw Error('飞书授权未完成或已过期，请重新发起授权。');
  }
}

async function readDocumentImage(token, run = command) {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'selfagent-doc-image-'));
  try {
    try {
      await run(['docs','+media-preview','--token',token,'--as','user','--output','image','--json'],{cwd});
    } catch(error) {
      const issue=parse(error.stderr)?.error;
      if(issue?.permission_violations?.length||issue?.type==='auth'){
        throw Error('缺少飞书图片读取权限。可在终端运行 lark-cli auth login --scope docs:document.media:download，再重试图片。');
      }
      throw Error('飞书未能读取原图，请检查该账号的图片访问权限或在原文中查看。');
    }
    const file=(await fs.readdir(cwd)).find(name=>/^image(?:\.[a-z0-9]+)?$/i.test(name));
    if(!file)throw Error('飞书未返回图片文件。');
    const location=path.join(cwd,file);
    if((await fs.stat(location)).size>4*1024*1024)throw Error('效果图超过 4 MB，请在原文中查看。');
    const buffer=await fs.readFile(location);
    const kind=buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'png'
      :buffer.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))?'jpeg'
      :/^GIF8[79]a$/.test(buffer.toString('ascii',0,6))?'gif'
      :buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP'?'webp':null;
    if(!kind)throw Error('仅支持展示 PNG、JPEG、WebP 和 GIF 图片。');
    return 'data:image/'+kind+';base64,'+buffer.toString('base64');
  }finally{await fs.rm(cwd,{recursive:true,force:true});}
}

module.exports = {readDocuments, readDocumentImage, AuthorizationRequired, requestAuthorization, finishAuthorization};
