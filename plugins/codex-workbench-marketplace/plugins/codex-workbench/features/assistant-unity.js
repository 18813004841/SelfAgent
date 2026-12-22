const path=require('node:path');
const fs=require('node:fs');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {inspect}=require('./project');
const {TracepointCli}=require('./tracepoint-cli');
const {ProfilerCli}=require('./profiler-cli');

const sourceTools=[
 ['unity_source_search','在已确认工程 Game/Assets 的 C# 文件中按字面量查找类、方法、事件或 Profiler 标记，返回相对 Game 的文件和行号。',{query:{type:'string',minLength:2,maxLength:160}}],
 ['unity_source_read','查看一处 C# 代码上下文，确认可执行源码行、调用关系和准确的性能标记。',{file:{type:'string'},line:{type:'integer',minimum:1}}]
].map(([name,description,properties])=>({name,description,type:'function',
 inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}}));

function inspectUnity(input){
 const project=inspect(input);
 const assets=path.join(project.root,'Game','Assets');
 if(!fs.statSync(assets,{throwIfNoEntry:false})?.isDirectory())throw Error('请选择包含 Game/Assets 的工程根目录，例如 D:\\koa-client-code。');
 const actual=fs.realpathSync.native(assets);
 if(path.relative(fs.realpathSync.native(project.root),actual)!==path.join('Game','Assets'))
  throw Error('请使用真实工程目录，不支持重定向的 Assets。');
 return project;
}

async function source(root,name,args,signal){
 const game=path.join(root,'Game');
 if(name==='unity_source_search'){
  const query=args?.query;
  if(typeof query!=='string'||query.trim().length<2||query.length>160||/[\0\r\n]/.test(query))throw Error('请输入 2 到 160 字的单行源码关键词。');
  let stdout;
  try{
   ({stdout}=await promisify(execFile)('rg',['--no-config','--no-follow','--color','never','--no-heading','--with-filename',
    '--line-number','-i','-F','-g','*.cs','-m','5','--max-columns','380','--max-columns-preview','--',query,'Assets'],
    {cwd:game,windowsHide:true,timeout:90000,maxBuffer:1024*1024,signal}));
  }catch(error){
   if(error.code===1)return {matches:[]};
   if(error.code==='ENOENT')throw Error('当前环境找不到 rg，无法搜索源码。');
   if(error.killed)throw Error('源码搜索超过 90 秒，请等待 Unity 导入完成后重试。');
   if(error.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw Error('源码搜索失败或超时，请缩小关键词范围。');
   stdout=error.stdout;
  }
  const rows=stdout.trimEnd().split(/\r?\n/);
  return {matches:rows.slice(0,35).map(row=>row.replace(/\\/g,'/')),truncated:rows.length>35};
 }
 const {file,line}=args;
 if(typeof file!=='string'||!file.endsWith('.cs')||!Number.isSafeInteger(line)||line<1)throw Error('请提供 C# 相对路径及行号。');
 if(path.isAbsolute(file)||file.includes(':')||file.split(/[\\/]/).includes('..'))throw Error('请使用当前工程内相对 Game 的路径。');
 const [resolved,assets]=await Promise.all([fs.promises.realpath(path.resolve(game,file)),fs.promises.realpath(path.join(game,'Assets'))]);
 const relative=path.relative(assets,resolved);
 if(path.isAbsolute(relative)||relative.startsWith('..')||!resolved.endsWith('.cs'))throw Error('只可读取当前工程 Assets 中的 C# 文件。');
 const stat=await fs.promises.stat(resolved);
 if(!stat.isFile()||stat.size>4*1024*1024)throw Error('目标不是可读取的源码文件或文件过大。');
 const rows=(await fs.promises.readFile(resolved,{encoding:'utf8',signal})).split(/\r?\n/);
 if(line>rows.length)throw Error('行号超过文件长度。');
 const start=Math.max(0,line-16);
 return {file:path.join('Assets',relative),lines:rows.slice(start,line+15).map((s,i)=>(start+i+1)+' '+s.slice(0,400))};
}

// One approved root for discovery, capture and reproduction; never accept a model-supplied root.
class UnityTools {
 constructor(agent){this.agent=agent;}
 async confirm(name,signal){
  if(this.selected)return this.selected;
  if(!this.waiting){
   const purpose=name.startsWith('profiler_')?'Profiler 性能采样':name.startsWith('unity_trace_')?'运行时堆栈监听':'只读源码定位';
   const card={native:true,confirm:true,title:'确认 Unity 工程',description:purpose+'。本对话将使用该工程读取 C# 源码并按任务调用工程自带的监听脚本。请确认这是你信任的工程。堆栈命中时游戏会短暂停顿。',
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
  const profiler=name.startsWith('profiler_');
  if(profiler&&(!project.profiler||!project.bridge))throw Error('该工程缺少 profiler_watch.py 或 ProfilerWatchBridge.cs，请检查分支。');
  if(!profiler&&!project.trace)throw Error('该工程缺少 UnityTracepoint/server.py 和 TraceBridge.cs，请检查分支。');
  if(!fs.existsSync(path.join(project.root,'Game','Library','EditorInstance.json')))
   throw Error('没有找到该工程的 Editor 实例，请确认已打开 '+project.root+'\\Game 并等待编译完成。');
  return (profiler?session.profiler:session.trace).call(name,args);
 }
}
module.exports={UnityTools,sourceTools,inspectUnity};
