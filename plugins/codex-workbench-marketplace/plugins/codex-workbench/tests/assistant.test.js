const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {Session}=require('../features/session');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {inspect}=require('../features/project');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('F1 card uses only tab2 in source order and rejects stale addresses',async t=>{
 const project=fixture(t);
 const {menu,constants,resolveServer,servers}=require('../features/game-servers');
 const write=(file,data)=>{
  const target=path.join(project.root,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,data);
 };
 write(constants,'public const string SERVER_T1 = "https://one.test/api/";');
 write(menu,`_serverURLs = new List<KeyValuePair<string,string>>();
 _serverURLs.Add(new KeyValuePair<string,string>("Custom",""));
 _serverURLs.Add(new KeyValuePair<string,string>("Default",NetApi.ServerUrl));
 // _serverURLs.Add(new KeyValuePair<string,string>("Test",ServerConst.SERVER_T1));
 _serverURLs.Add(new KeyValuePair<string,string>("T1",ServerConst.SERVER_T1));
 _serverURLs.Add(
 new KeyValuePair<string,string>("Local","http://localhost:80/api/"));
 return _serverURLs;
 _serverToolURLs.Add(new KeyValuePair<string,string>("Other",ServerConst.SERVER_T1));`);
 const rows=servers(project.root);
 assert.deepEqual(rows.map(r=>r.name),['Default','T1','Local']);
 const {s,call}=await start(t,project);
 const inputs=[];
 s.agent.handle=async input=>{inputs.push(input);return input.action==='load'?{branch:'master'}:{state:'running'};};
 await call('skydive_run',{text:'选服启动'});
 const [req]=s.poll().requests;
 const server=req.card.fields.find(f=>f.id==='server');
 assert.equal(server.default,'');
 assert.deepEqual(server.options,['当前服务器',...rows.map(r=>r.label),'Custom 自定义']);
 s.respond(req.id,'accept',{root:project.root,text:'启动',branch:'master',server:rows[1].label});
 await settle();
 assert.equal(inputs[1].mode,'list');
 assert.equal(inputs[1].server,'T1 · https://one.test/api/');
 write(constants,'const string SERVER_T1 = "https://two.test/api/";');
 assert.throws(()=>resolveServer(project.root,rows[1].label),/重新选择/);
});
function fixture(t,trace=true){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assistant-project-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const file of ['Assets/Editor/ProfilerAnalysis/ProfileData/ProfilerWatchBridge.cs','Library/EditorInstance.json',
   'Tools/UnityTracepoint/profiler_watch.py',...(trace?['Tools/UnityTracepoint/server.py','Tools/UnityTracepoint/TraceBridge.cs']:[])]){
  const name=path.join(root,'Game',file);
  fs.mkdirSync(path.dirname(name),{recursive:true});
  fs.writeFileSync(name,'');
 }
 fs.writeFileSync(path.join(root,'Game/Assets/Example.cs'),'class Example {\n void OnShow() {}\n}');
 return inspect(root);
}

async function start(t,project){
 const child=Object.assign(new EventEmitter(),{
  stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}
 });
 let params,id=500;
 const replies=new Map();
 const emit=m=>child.stdout.write(JSON.stringify(m)+'\n');
 child.stdin.on('data',chunk=>{
  const m=JSON.parse(chunk);
  if(!m.method){replies.set(m.id,m.result);return;}
  if(m.id===undefined)return;
  if(m.method==='thread/start')params=m.params;
  const result={
   'model/list':{data:[{id:'local'}]},'thread/start':{thread:{id:'A'}},'turn/start':{turn:{id:'B'}}
  }[m.method]||{};
  emit({id:m.id,result});
 });
 const s=new Session(()=>child);
 t.after(()=>s.stop());
 await s.start(project?.root||os.tmpdir(),{assistant:true,project});
 await s.send('协助我完成工作');
 const call=async(tool,args={})=>{
  const request=++id;
  emit({id:request,method:'item/tool/call',params:{tool,arguments:args,turnId:'B'}});
  await settle();
  return replies.get(request);
 };
 return {s,call,params,replies,emit};
}

test('assistant routes tool results back to the same turn and completes',async t=>{
 const project=fixture(t);
 const {s,call,params,emit,replies}=await start(t,project);
 const names=params.dynamicTools.map(tool=>tool.name);
 assert.equal(new Set(names).size,names.length);
 for(const name of ['unity_trace_add','profiler_start','skydive_run','analysis_confirm_operation'])assert.ok(names.includes(name));
 assert.equal(params.config['features.shell_tool'],false);
 const seen=[];
 s.trace.call=async name=>{seen.push(name);return {attached:true};};
 s.profiler.call=async name=>{seen.push(name);return {status:'watching'};};
 s.agent.handle=async input=>{seen.push(input.action);return {state:'idle'};};
 await call('unity_trace_attach');
 const [card]=s.poll().requests;
 assert.equal(card.method,'assistant/project');
 assert.equal(card.card.fields[0].default,project.root);
 assert.deepEqual(seen,[]);
 assert.throws(()=>s.respond(card.id,'accept',{root:'relative'}),/绝对路径/);
 s.respond(card.id,'accept',{root:project.root});
 await settle();
 assert.equal(replies.get(501).success,true);
 assert.equal(s.poll().confirmedProject.root,project.root);
 for(const name of ['profiler_start','skydive_status']){
  const reply=await call(name);
  assert.equal(reply.success,true);
  assert.ok(JSON.parse(reply.contentItems[0].text));
 }
 assert.deepEqual(seen,['unity_trace_attach','profiler_start','status']);
 assert.equal(s.poll().trace.attached,true);
 assert.equal((await call('unknown')).success,false);
 emit({method:'turn/completed',params:{turn:{status:'completed'}}});
 assert.equal(s.poll().active,false);
 assert.equal((await call('skydive_status')).success,false);
});

test('no project required, only the pending card can authorize an operation',async t=>{
 const {s,call,params,replies}=await start(t);
 assert.ok(params.dynamicTools.some(tool=>tool.name==='unity_source_search'));
 assert.equal(s.poll().requests.length,0);
 const inputs=[];
 s.agent.handle=async input=>{
  inputs.push(input);
  if(input.action==='load')return {branch:'main',root:'D:/demo'};
  if(input.action==='feedback')return {ready:true,report:'完成'};
  return {state:'running',feedbackId:'owned'};
 };
 await call('skydive_run',{text:'探索',confirmed:true,account:'new'});
 assert.deepEqual(inputs,[{action:'load'}]);
 const [request]=s.poll().requests;
 assert.equal(request.method,'assistant/skydive');
 const values=Object.fromEntries(request.card.fields.map(f=>[f.id,f.default]));
 assert.equal(values.account,'当前账号');
 s.respond(request.id,'accept',{...values,text:'只验证登录',action:'stop'});
 assert.throws(()=>s.respond(request.id,'accept',values),/不存在/);
 await settle();
 assert.equal(replies.get(501).success,true);
 assert.equal(inputs[1].action,'run');
 assert.equal(inputs[1].text,'只验证登录');
 assert.equal(inputs[1].account,'current');
 assert.equal(inputs[1].confirmed,true);
 const report=await call('skydive_feedback',{feedbackId:'other'});
 assert.match(report.contentItems[0].text,/完成/);
 assert.deepEqual(inputs[2],{action:'feedback',feedbackId:'owned'});
 await call('skydive_stop');
 s.respond(s.poll().requests[0].id,'decline');
 await settle();
 assert.equal(replies.get(503).success,false);
 assert.equal((await call('skydive_stop')).success,false);
 assert.equal(inputs.length,3);
});

test('partial Unity capability, budget and cancellation',async t=>{
 const project=fixture(t,false);
 const {s,call,params,replies}=await start(t,project);
 assert.ok(params.dynamicTools.some(tool=>tool.name==='profiler_start'));
 await call('unity_trace_attach');
 s.respond(s.poll().requests[0].id,'accept',{root:project.root});
 await settle();
 assert.equal(replies.get(501).success,false);
 assert.match(replies.get(501).contentItems[0].text,/TraceBridge/);
 s.agent.remaining=1;
 await call('skydive_append',{text:'继续'});
 const [{id}]=s.poll().requests;
 assert.equal((await call('profiler_status')).success,false);
 await s.pause();
 assert.equal(s.poll().requests.length,0);
 assert.throws(()=>s.respond(id,'accept',{text:'继续'}),/不存在/);
});

test('project card gates concurrent access and refuses a different game root',async t=>{
 const a=fixture(t),b=fixture(t);
 const {s,call,replies}=await start(t,a);
 await call('unity_source_search',{query:'OnShow'});
 await call('unity_source_read',{file:'Assets/Example.cs',line:2});
 assert.equal(s.poll().requests.length,1);
 s.respond(s.poll().requests[0].id,'accept',{root:b.root});
 for(let i=0;i<100&&!replies.has(501);i++)await new Promise(resolve=>setTimeout(resolve,20));
 assert.match(replies.get(501).contentItems[0].text,/Example.cs:2/);
 assert.match(replies.get(502).contentItems[0].text,/OnShow/);
 assert.equal(s.trace.root,b.root);
 assert.equal(s.profiler.script,path.join(b.root,'Game','Tools','UnityTracepoint','profiler_watch.py'));
 await assert.rejects(s.agent.unity.call('unity_source_read',{file:path.join(a.root,'Game/Assets/Example.cs'),line:1}),/当前工程/);
 s.agent.handle=async()=>({branch:'test'});
 await call('skydive_run',{text:'打开背包，停在首页'});
 const [card]=s.poll().requests;
 assert.equal(card.card.fields.find(f=>f.id==='root').default,b.root);
 assert.throws(()=>s.respond(card.id,'accept',{root:a.root}),/监听工程一致/);
 s.respond(card.id,'decline');
});

test('declining project prevents access for this turn, unrelated questions need no card',async t=>{
 const {s,call,replies,params}=await start(t);
 for(const keyword of ['调用链','Profiler','Skydive','DM','PhpRay'])assert.ok(params.developerInstructions.includes(keyword));
 await call('unity_trace_target');
 s.respond(s.poll().requests[0].id,'decline');
 await settle();
 assert.equal(replies.get(501).success,false);
 assert.equal((await call('profiler_start',{marker:'Demo'})).success,false);
 assert.equal(s.poll().requests.length,0);
});
