const path=require('node:path');
const fs=require('node:fs');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {inspect}=require('./project');
const {TracepointCli}=require('./tracepoint-cli');
const {ProfilerCli}=require('./profiler-cli');

const resourceExt=['prefab','asset','unity','mat','controller','anim','meta'];
const configExt=['json','csv','tsv','xml','yaml','yml','txt','fbs','proto'];
const scopes=['code','resource','config','editor'];
const sourceTools=[
 ['unity_source_search','按关键词只读检索。scope 默认 code 查 C#，resource 查 Prefab、Asset、场景和 meta，config 查 Assets、DBConfig、Design 文本配置。mode=name 按文件名找资源或表，directory 可缩小目录，如 Assets/__ArtData。editor 从本工程 Editor.log 最近片段提取报错与调用栈，用类名、资源名或错误关键词。',{query:{type:'string',minLength:2,maxLength:160},scope:{type:'string',enum:scopes},mode:{type:'string',enum:['content','name']},directory:{type:'string'}},['query']],
 ['unity_source_read','按检索结果中的 Assets/、DBConfig/ 或 Design/ 路径和行号读取源码、文本资源或配置上下文。文件名检索后从第 1 行开始。',{file:{type:'string'},line:{type:'integer',minimum:1}},['file','line']]
].map(([name,description,properties,required])=>({name,description,type:'function',
 inputSchema:{type:'object',properties,required,additionalProperties:false}}));

function redact(text){
 return text.replace(/(["']?(?:[\w-]{0,48}(?:token|password|secret|api[_-]?key|authorization|cookie|sessionid))["']?\s*[:=]\s*).*/ig,'$1[已隐藏]')
  .replace(/\bBearer\s+\S+/ig,'Bearer [已隐藏]').replace(/(https?:\/\/[^\s?]+)\?\S+/ig,'$1?[已隐藏]');
}

async function editorMatches(root,query,signal){
 const file=path.join(process.env.LOCALAPPDATA||'', 'Unity','Editor','Editor.log');
 if(!path.isAbsolute(file))throw Error('找不到本机 Unity 日志目录。');
 const handle=await fs.promises.open(file,'r').catch(()=>{throw Error('无法读取 Unity Editor.log。');});
 try{
  const {size}=await handle.stat();
  const read=async(position,length)=>{
   const buf=Buffer.alloc(length);
   const {bytesRead}=await handle.read(buf,0,length,position);
   if(bytesRead!==length)throw Error('Unity 日志正在轮换，请重新查询。');
   return buf.toString('utf8');
  };
  const head=await read(0,Math.min(size,65536));
  const project=/^Successfully changed project path to: (.+)$/m.exec(head)?.[1]?.trim();
  if(!project||!path.isAbsolute(project)||path.relative(path.join(root,'Game'),project)!=='')throw Error('Editor.log 不属于已确认工程或缺少工程标识，已跳过。');
  const length=Math.min(size,32*1024*1024);
  signal.throwIfAborted();
  const tail=await read(size-length,length);
  const matches=[],needle=query.toLowerCase();
  let count=0,end=tail.length;
  while(end>0){
   const start=tail.lastIndexOf('\n',end-1)+1;
   if(!start&&size>length)break;
   if(tail.slice(start,end).toLowerCase().includes(needle)){
    count++;
    if(matches.length<5){
     const before=tail.slice(Math.max(0,start-6000),start).split(/\r?\n/).slice(0,-1);
     const context=before.slice(before.lastIndexOf('')+1).slice(-20);
     const after=tail.slice(start,Math.min(tail.length,end+5000)).split(/\r?\n/);
     const block=[...context,...after.slice(0,12)].join('\n').split(/\n\s*\n/)[0];
     const snippet=block.split('\n').map(l=>redact(l.slice(0,600)).slice(0,280)).join('\n').slice(0,4200);
     if(!matches.includes(snippet))matches.push(snippet);
    }
   }
   end=start-1;
  }
  return {file:'Editor.log',tailBytes:length,partial:length<size,matchingLines:count,matches};
 }finally{await handle.close();}
}

function inspectUnity(input){
 const project=inspect(input);
 const assets=path.join(project.root,'Game','Assets');
 if(!fs.statSync(assets,{throwIfNoEntry:false})?.isDirectory())throw Error('请选择包含 Game/Assets 的工程根目录，例如 D:\\koa-client-code。');
 const actual=fs.realpathSync.native(assets);
 if(path.relative(fs.realpathSync.native(project.root),actual)!==path.join('Game','Assets'))
  throw Error('请使用真实工程目录，不支持重定向的 Assets。');
 return project;
}

function location(root,file){
 if(typeof file!=='string'||/[:"\0\r\n]/.test(file)||file.split(/[\\/]/).some(p=>!p||p.startsWith('.')||/[. ]$/.test(p)))
  throw Error('请使用当前工程内相对路径。');
 const base=file.split(/[\\/]/)[0];
 if(!['Assets','DBConfig','Design'].includes(base))throw Error('路径不在当前工程允许范围。');
 const canonical=fs.realpathSync.native(root);
 const cwd=base==='Assets'?path.join(canonical,'Game'):canonical;
 return {base,cwd,target:path.resolve(cwd,file)};
}
async function verify(target){
 if(path.relative(target,await fs.promises.realpath(target))!=='')throw Error('不读取重定向的目录或文件。');
}
async function source(root,name,args,signal){
 if(name==='unity_source_search'){
  const {query,scope='code',mode='content',directory}=args;
  if(typeof query!=='string'||query.trim().length<2||query.length>160||/[\0\r\n]/.test(query))throw Error('请输入 2 到 160 字的单行关键词。');
  if(!scopes.includes(scope)||!['content','name'].includes(mode))throw Error('未知的检索范围或方式。');
  if(scope==='editor'){
   if(directory!==undefined||mode!=='content')throw Error('日志仅支持按内容检索。');
   return editorMatches(root,query,signal);
  }
  const byName=mode==='name';
  if(byName&&/[\\/*?[\]{}!]/.test(query))throw Error('请提供普通文件名片段。');
  const extensions=scope==='code'?['cs']:scope==='resource'?resourceExt:configExt;
  const folders=directory===undefined?(scope==='config'?['DBConfig','Design','Assets']:['Assets']):[directory];
  const matches=[];
  let truncated=false;
  for(const folder of folders){
   const {base,cwd,target}=location(root,folder);
   if(base!=='Assets'&&scope!=='config')throw Error('DBConfig 和 Design 仅用于配置检索。');
   if(!fs.statSync(target,{throwIfNoEntry:false})?.isDirectory()){
    if(directory===undefined)continue;
    throw Error('检索目录不存在。');
   }
   await verify(target);
   const suffix=extensions.length===1?extensions[0]:'{'+extensions.join(',')+'}';
   const globs=byName?['*'+query+'*']:base==='DBConfig'?['*','!*.*','*.'+suffix,'!.*']:['*.'+suffix];
   const flags=['--no-config','--no-follow','--color','never','--max-filesize','32M',...globs.flatMap(g=>['--iglob',g])];
   if(byName)flags.push('--files','--',folder);
   else flags.push('--no-heading','--with-filename','--line-number','-i','-F','-m','5','--max-columns','380','--max-columns-preview','--',query,folder);
   let stdout;
   try{
    ({stdout}=await promisify(execFile)('rg',flags,{cwd,windowsHide:true,timeout:90000,maxBuffer:1024*1024,signal}));
   }catch(error){
    if(error.code===1)continue;
    if(error.code==='ENOENT')throw Error('当前环境找不到 rg，无法搜索。');
    if(error.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw Error('检索中断或超时，请缩小目录范围。');
    stdout=error.stdout;truncated=true;
   }
   for(const row of stdout.split(/\r?\n/)){
    if(!row)continue;
    if(byName){
     const ext=path.extname(row).slice(1).toLowerCase();
     if(!extensions.includes(ext)&&!(base==='DBConfig'&&!ext))continue;
     if(!path.basename(row).toLowerCase().includes(query.toLowerCase()))continue;
    }
    if(matches.length>=35){truncated=true;break;}
    const normalized=row.replace(/^[^:]+/,file=>file.replace(/\\/g,'/'));
    matches.push(byName?normalized:redact(normalized));
   }
   if(matches.length>=35){truncated=true;break;}
  }
  return {matches,truncated};
 }
 const {file,line}=args;
 const {base,target}=location(root,file);
 const ext=path.extname(file).slice(1).toLowerCase();
 if(!Number.isSafeInteger(line)||line<1||!(configExt.includes(ext)||base==='Assets'&&(ext==='cs'||resourceExt.includes(ext))||base==='DBConfig'&&!ext))
  throw Error('请提供允许的文本文件及有效行号。');
 await verify(target);
 const stat=await fs.promises.stat(target);
 if(!stat.isFile()||stat.size>32*1024*1024)throw Error('目标不是普通文件或超过 32 MiB。');
 const text=await fs.promises.readFile(target,{encoding:'utf8',signal});
 if(text.includes('\0'))throw Error('不支持二进制资源。');
 const rows=text.split(/\r?\n/);
 if(line>rows.length)throw Error('行号超过文件长度。');
 const start=Math.max(0,line-16);
 return {file,lines:rows.slice(start,line+15).map((s,i)=>(start+i+1)+' '+redact(s.slice(0,800)).slice(0,400))};
}

// One approved root for discovery, capture and reproduction; never accept a model-supplied root.
class UnityTools {
 constructor(agent){this.agent=agent;this.network=new (require('./network-cli').NetworkWatch)(agent);}
 async confirm(name,signal){
  if(this.selected)return this.selected;
  if(!this.waiting){
   const purpose=name.startsWith('network_')?'网络消息监听':name.startsWith('profiler_')?'Profiler 性能采样':name.startsWith('unity_trace_')?'运行时堆栈监听':'只读工程检索';
   const card={native:true,confirm:true,title:'确认 Unity 工程',description:purpose+'。本对话将使用该工程读取 C#、资源、配置和本工程 Editor.log 片段，结果会发送到助手会话。可按任务调用工程自带的监听脚本。请确认这是你信任的工程。堆栈命中时游戏会短暂停顿。',
    fields:[{id:'root',label:'工程根目录（包含 Game）',type:'path',default:this.agent.project?.root||'',placeholder:'D:\\koa-client-code'}]};
   this.waiting=this.agent.authorize('assistant/project',card,values=>inspectUnity(values.root))
    .then(project=>{
     signal.throwIfAborted();
     const {session}=this.agent;
     if(project.root!==session.trace.root){
      session.trace=new TracepointCli(project.root);
      session.profiler=new ProfilerCli(project.root);
     }
     this.selected=project;
     session.event('activity','本次已确认工程 '+project.root);
     return project;
    }).finally(()=>{this.waiting=null;});
  }
  return this.waiting;
 }
 async call(name,args){
  const {session,abort:{signal}}=this.agent;
  const project=await this.confirm(name,signal);
  signal.throwIfAborted();
  if(name.startsWith('unity_source_'))return source(project.root,name,args,signal);
  if(name.startsWith('network_'))return this.network.call(project,name,args,signal);
  const profiler=name.startsWith('profiler_');
  if(profiler&&(!project.profiler||!project.bridge))throw Error('该工程缺少 profiler_watch.py 或 ProfilerWatchBridge.cs，请检查分支。');
  if(!profiler&&!project.trace)throw Error('该工程缺少 UnityTracepoint/server.py 和 TraceBridge.cs，请检查分支。');
  if(!fs.existsSync(path.join(project.root,'Game','Library','EditorInstance.json')))
   throw Error('没有找到该工程的 Editor 实例，请确认已打开 '+project.root+'\\Game 并等待编译完成。');
  if(name==='unity_trace_attach'){
   try{return await session.trace.call(name,args);}
   catch(error){
    if(error.message!=='Debugger connection timed out')throw error;
    throw Error(error.message+'。已找到监听端口，但调试连接未在时限内完成，未获得堆栈。不要重复连接。若在排查原因，先用 unity_source_search 的 editor 范围检查相关报错和调用栈，再结合 resource、config 和 unity_source_read 检查调用方、失败分支及返回值，结合对照验证。结束前区分已确认事实和待验证假设。');
   }
  }
  return (profiler?session.profiler:session.trace).call(name,args);
 }
}
module.exports={UnityTools,sourceTools,inspectUnity};
