const fs=require('node:fs');
const path=require('node:path');
const menu='Game/Assets/_Script/Debugs/DebugMenu.cs';
const constants='Game/Assets/_Script/Network/ServerConst.cs';

// Read fixed project files as text. Never evaluate project code.
function read(root,file){
 const name=path.join(root,file);
 if(path.relative(root,fs.realpathSync.native(name))!==path.normalize(file))throw Error('工程配置路径重定向');
 const stat=fs.statSync(name);
 if(!stat.isFile()||stat.size>2097152)throw Error('无效配置文件');
 return fs.readFileSync(name,'utf8').replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
  token=>token.startsWith('"')?token:' ');
}
function servers(input){
 if(!input||!path.isAbsolute(input))return [];
 try{
  const root=fs.realpathSync.native(input);
  const body=read(root,menu).match(/_serverURLs\s*=\s*new\s+List\b([\s\S]*?)return\s+_serverURLs\s*;/)?.[1];
  if(!body||/^\s*#(?:if|else)/m.test(body))return [];
  const urls=new Map();
  for(const [,key,url] of read(root,constants).matchAll(/\bconst\s+string\s+(\w+)\s*=\s*"([^"\r\n]+)"\s*;/g))
   urls.set(key,urls.has(key)?null:url);
  const rows=[];
  const add=/_serverURLs\s*\.\s*Add\s*\(\s*new\s+KeyValuePair\s*<\s*string\s*,\s*string\s*>\s*\(\s*"([^"\r\n]+)"\s*,\s*(?:"([^"\r\n]*)"|ServerConst\.(\w+)|(NetApi\.ServerUrl))\s*\)\s*\)\s*;/g;
  for(const [,name,literal,key,current] of body.matchAll(add)){
   if(name==='Custom')continue;
   const url=literal??urls.get(key);
   if(current&&name==='Default')rows.push({name,url:'',label:'Default · 运行时地址'});
   else if(url&&/^https?:\/\/[a-z0-9.-]+(?::\d+)?\/[\w./-]*$/i.test(url))
    rows.push({name,url,label:name+' · '+url});
  }
  return rows.filter(row=>rows.filter(other=>other.name===row.name).length===1);
 }catch{return [];}
}
function resolveServer(root,choice){
 const rows=servers(root);
 const row=rows.find(x=>x.label===choice||x.name===choice);
 if(row)return row.label;
 if(rows.length||choice?.includes(' · '))throw Error('F1 服务器配置已变化，请重新选择工程和服务器。');
 return choice;
}
async function editorServer(){
 const reg=path.join(process.env.SystemRoot||'C:\\Windows','System32','reg.exe');
 const key='HKCU\\Software\\Unity\\UnityEditor\\FunPlus\\King of Avalon';
 const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(
  reg,['query',key,'/v','ServerURL_h314922987'],{windowsHide:true,timeout:3000,maxBuffer:8192});
 const hex=stdout.match(/ServerURL_h314922987\s+REG_BINARY\s+([0-9a-f]+)\s*$/i)?.[1];
 if(!hex||hex.length%2)throw Error('无法读取当前服务器。');
 return Buffer.from(hex,'hex').toString('utf8').replace(/\0+$/,'');
}

async function currentPhpRay(input,getServer=editorServer){
 if(!input||!path.isAbsolute(input))throw Error('请先确认 K1 工程。');
 const root=fs.realpathSync.native(input);
 const settings=read(root,'Game/ProjectSettings/ProjectSettings.asset');
 if(!/^\s*companyName: FunPlus\s*$/m.test(settings)||!/^\s*productName: King of Avalon\s*$/m.test(settings))
  throw Error('当前工程不是 K1。');
 const api=await getServer();
 const row=servers(root).find(x=>x.url&&x.url===api);
 if(!row)throw Error('当前服务器不在工程 F1 列表中。');
 const target=new URL(api);
 if(!/^\/api\/?$/.test(target.pathname)||/线上|Online|Release/i.test(row.name))
  throw Error('当前服务器不支持自动连接。');
 if(/^koa-api-dev-\d+\.kingsgroup\.cc$/.test(target.hostname)){
  target.hostname=target.hostname.replace('koa-api-','koa-phpray-');
  target.pathname='/';
 }else if(/^(koa-(qa(-\d+)?|cn-review|cn-offline-stage|dev)\.kingsgroup\.cn|koa-(review|offline-stage)\.kingsgroupgames\.com|127\.0\.0\.1)$/.test(target.hostname)
   &&(!target.port||target.hostname==='koa-cn-review.kingsgroup.cn'&&target.port==='8000')){
  target.port='8092';
  target.pathname='/index.php';
 }else throw Error('当前服务器没有已知的 PhpRay 映射。');
 const code=read(root,menu);
 const auth=code.match(/UnityWebRequest\.Post\(\s*phpRayUrl\s*,[^;]+;\s*string\s+auth\s*=\s*Convert\.ToBase64String\(\s*Encoding\.UTF8\.GetBytes\("(\w+):(\w+)"\)/);
 if(!auth||auth[1]!=='test'||auth[2]!==auth[1])throw Error('工程缺少预期的测试认证配置。');
 return {root,name:row.name,api,url:target.href,username:auth[1],password:auth[2]};
}
module.exports={servers,resolveServer,menu,constants,currentPhpRay};
