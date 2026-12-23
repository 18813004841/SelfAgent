const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const dir=path.join(require('./project').configDir,'game-tasks');

function folder(id){
 if(typeof id!=='string'||!/^[a-f0-9]{24}$/.test(id))throw Error('无效的反馈编号。');
 const root=path.join(dir,id);
 if(!fs.lstatSync(root).isDirectory())throw Error('任务目录无效。');
 return root;
}
function create(id,context){
 const root=path.join(dir,id);
 fs.mkdirSync(root,{mode:0o700});
 context={...context,requireCollectionStart:true};
 for(const [name,text] of Object.entries({'issues.txt':'','reply.txt':'','context.json':JSON.stringify(context)}))
  fs.writeFileSync(path.join(root,name),text,{flag:'wx',mode:0o600});
}
function read(root,name,limit){
 const file=path.join(root,name);
 const info=fs.lstatSync(file);
 if(!info.isFile()||info.nlink!==1||info.size>limit)throw Error(name+' 无效或过大。');
 return fs.readFileSync(file,'utf8').trim();
}
function hasAccountProgress(id){
 return read(folder(id),'issues.txt',65536).split(/\r?\n/).some(line=>
  ['建号已开始','新号已核实','开始采集'].includes(line.trim()));
}
function feedback(id){
 const root=folder(id);
 const text=read(root,'reply.txt',16384);
 const match=/^([\s\S]+?)\r?\n反馈结束$/.exec(text);
 if(!match||!match[1].trim())return {ready:false,report:text.slice(0,3000)};
 if(match[1].length>3000)throw Error('反馈过长，请将反馈缩短到 3000 字以内。');
 return {ready:true,report:match[1].trim()};
}
function plain(text){
 return String(text).replace(/[\r\n]+/g,' ').replace(/([\\*_\[\]<>!#~|])/g,'\\$1').replaceAll(String.fromCharCode(96),'&#96;');
}
function generate(id,report){
 const root=folder(id);
 const context=JSON.parse(read(root,'context.json',100000));
 const returned=report.match(/^任务目录[：:][ \t]*(.+)$/m)?.[1]?.trim();
 const warnings=[];
 if(!returned||path.normalize(returned)!==root)warnings.push('回执目录缺失或不匹配，仅整理本轮预建目录。');
 let raw='';
 try{raw=read(root,'issues.txt',65536);}catch{warnings.push('问题记录缺失、过大或不可读，请核对原文件。');}
 const excluded=new Set();
 let started=true;
 if(context.requireCollectionStart){
  const rows=raw.split(/\r?\n/);
  const verified=rows.findIndex(row=>row.trim()==='新号已核实');
  const start=rows.findIndex((row,i)=>row.trim()==='开始采集'&&
   (context.account!=='new'||(verified>=0&&i>verified)));
  started=start>=0;
  if(!started)warnings.push('未收到服务器与账号均已确认的采集标记，本轮未统计问题和截图。');
  for(const row of rows.slice(0,start))excluded.add(row.trim().split(/[|｜]/)[0].trim());
  raw=started?rows.slice(start+1).filter(row=>!['开始采集','新号已核实','建号已开始'].includes(row.trim())).join('\n'):'';
 }
 if(!started)report=report.replace(/^测试结束[：:][ \t]*流程卡死[ \t]*$/m,'准备未完成');
 const images=started?fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isFile()&&/^\d{3}(?:-\d+)?\.(png|jpe?g)$/i.test(e.name)&&!excluded.has(e.name.slice(0,3))).map(e=>e.name).sort():[];
 const unused=new Set(images);
 const entries=raw.split(/\r?\n/).filter(s=>s.trim()).map(line=>{
  const [number,impact,title,steps,expected,actual,...extra]=line.split(/[|｜]/).map(v=>v.trim());
  if(!/^\d{3}$/.test(number)||!title||!actual||extra.length)return '### 待核对记录\n\n'+plain(line);
  const shots=images.filter(name=>name.startsWith(number));
  shots.forEach(name=>unused.delete(name));
  return ['### '+number+' · '+plain(title),'**影响**　'+plain(impact||'未说明'),
   '**操作步骤**　'+plain(steps||'未记录'),'**预期**　'+plain(expected||'未记录'),
   '**实际**　'+plain(actual),shots.length?shots.map(n=>'![现场截图 '+number+'](./'+n+')').join('\n\n'):'截图未保存'].join('\n\n');
 });
 const lines=['# 游戏测试问题报告','**测试目标**　'+plain(context.goal),
  ...(context.loaded?['**项目与技能**　'+plain(context.loaded.join(' · '))]:[]),
  '**分支**　'+plain(context.branch)+'　 **预期服务器**　'+plain(context.server),
  '**任务编号**　'+id,'## 执行结果',plain(report.replace(/^任务目录[：:].*$/gm,'').trim())||'未收到结果',
  ...warnings,'## 问题记录','共 '+entries.length+' 条记录，'+images.length+' 张截图。',
  ...(entries.length?entries:['未收到问题记录，不能据此确认没有问题。'])];
 if(unused.size)lines.push('## 尚未关联的截图',...[...unused].map(n=>'![现场截图](./'+n+')'));
 const markdown=lines.join('\n\n')+'\n';
 const file=path.join(root,'问题报告.md');
 const tmp=path.join(root,randomUUID()+'.tmp');
 try{
  fs.writeFileSync(tmp,markdown,{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
 }finally{fs.rmSync(tmp,{force:true});}
 return {file,markdown,count:entries.length,images:images.length,started};
}
async function reportAction(id,action,execute=promisify(execFile)){
 const root=folder(id);
 const file=path.join(root,'问题报告.md');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024)throw Error('报告文件无效或过大。');
 const copying=action==='copy-report';
 if(!copying&&action!=='open-report')throw Error('无效的报告操作。');
 const script="$ErrorActionPreference='Stop'\n$file=$env:SELFAGENT_REPORT\n"+(copying?
  'Add-Type -AssemblyName System.Windows.Forms\n$text=[IO.File]::ReadAllText($file)\n[Windows.Forms.Clipboard]::SetText($text)':
  'try { Start-Process -FilePath $file -ErrorAction Stop } catch { Start-Process -FilePath "$env:SystemRoot\\System32\\notepad.exe" -ArgumentList (\'"\'+$file+\'"\') }');
 try{
  await execute(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
   ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
   {windowsHide:true,timeout:10000,env:{...process.env,SELFAGENT_REPORT:file}});
 }catch{throw Error(copying?'无法访问系统剪贴板，请展开报告手动复制。':'无法打开文档，请使用卡片中的报告路径。');}
 return copying?{copied:true}:{opened:true};
}
module.exports={dir,folder,create,feedback,generate,reportAction,hasAccountProgress};
