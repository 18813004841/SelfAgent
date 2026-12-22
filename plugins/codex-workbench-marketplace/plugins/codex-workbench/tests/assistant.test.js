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

test('reproduction uses a reversible comparison plan and keeps current account and server',async t=>{
 const project=fixture(t);
 const {s,call,params}=await start(t,project);
 assert.match(params.developerInstructions,/优先自行复现/);
 assert.ok(params.dynamicTools.find(x=>x.name==='skydive_run').inputSchema.properties.reproduce);
 const actions=[];
 s.agent.handle=async args=>{
  actions.push(args);
  if(args.action==='load')return {root:project.root,branch:'master',mode:'custom',server:'https://old.invalid/',account:'new'};
  if(args.action==='feedback')return {ready:true,report:'已复现，人物正常'};
  return {state:'running',feedbackId:'fixture'};
 };
 await call('skydive_run',{reproduce:true,text:'保持当前账号和服务器，不建号、不切服。打开装扮，对比切换页签和图鉴返回后的城堡显示'});
 const [req]=s.poll().requests;
 const values=Object.fromEntries(req.card.fields.map(f=>[f.id,f.default]));
 assert.match(values.text,/首次异常步骤/);
 assert.equal(values.server,'当前服务器');
 assert.equal(values.account,'当前账号');
 assert.deepEqual(actions.map(x=>x.action),['load']);
 s.respond(req.id,'accept',values);
 await settle();
 assert.equal(actions[1].mode,'current');
 assert.equal(actions[1].account,'current');
 assert.equal(actions[1].text,values.text);
 const result=JSON.parse((await call('skydive_feedback')).contentItems[0].text);
 assert.match(result.nextStep,/复现只完成现象验证/);
 assert.match(result.nextStep,/结束前自检/);
 assert.match(params.developerInstructions,/单个工具失败只阻塞该路径/);
 assert.equal(result.report,'已复现，人物正常');
});

test('debugger timeout leaves source analysis available and guides the next check',async t=>{
 const project=fixture(t);
 const {s,call}=await start(t,project);
 s.agent.unity.confirm=async()=>project;
 s.trace.call=async()=>{throw Error('Debugger connection timed out');};
 const failed=await call('unity_trace_attach');
 assert.equal(failed.success,false);
 assert.match(failed.contentItems[0].text,/unity_source_read/);
 const result=await s.agent.unity.call('unity_source_read',{file:'Assets/Example.cs',line:2});
 assert.match(JSON.stringify(result),/OnShow/);
});

test('unsupported preflight uses a player observation card instead of a ready button',async t=>{
 const {s,call,replies}=await start(t,fixture(t));
 s.agent.handle=async()=>({state:'manual',reason:'unsupported',message:'当前版本不支持'});
 await call('skydive_status');
 await call('analysis_confirm_operation',{instruction:'请打开背包'});
 const [req]=s.poll().requests;
 assert.equal(req.method,'assistant/player');
 assert.match(req.card.description,/打开背包/);
 s.respond(req.id,'accept',{observation:'背包已显示'});
 await settle();
 assert.match(replies.get(502).contentItems[0].text,/背包已显示/);
});

test('quota handoff waits for player feedback and disables further automation this turn',async t=>{
 const {s,call,replies}=await start(t,fixture(t));
 const calls=[];
 s.agent.handle=async args=>{
  calls.push(args.action);
  if(args.action==='load')return {branch:'master'};
  return {state:'manual',reason:'quota',message:'额度用尽'};
 };
 await call('skydive_run',{text:'打开装扮'});
 const [request]=s.poll().requests;
 s.respond(request.id,'accept',Object.fromEntries(request.card.fields.map(f=>[f.id,f.default])));
 await settle();
 const [manual]=s.poll().requests;
 assert.equal(manual.method,'assistant/player');
 assert.match(manual.card.description,/打开装扮/);
 s.respond(manual.id,'accept',{observation:'城堡未显示'});
 await settle();
 assert.match(replies.get(501).contentItems[0].text,/城堡未显示/);
 await call('skydive_run',{text:'重试'});
 assert.deepEqual(calls,['load','run']);
});

test('network tools require a confirmed project and bounded watch parameters',async t=>{
 const project=fixture(t,false);
 const dir=path.join(project.root,'Game/Assets/Editor/NetworkAnalysis');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'NetworkWatchBridge.cs'),'');
 fs.writeFileSync(path.join(project.root,'Game/Tools/UnityTracepoint/network_watch.py'),'');
 const {s,call,params}=await start(t,project);
 assert.equal(params.dynamicTools.filter(tool=>tool.name.startsWith('network_')).length,7);
 const calls=[];
 s.agent.unity.network.run=async(root,id,op,args)=>{
  calls.push({root,id,op,args});
  return {status:op==='start'?'watching':'stopped'};
 };
 await call('network_start',{fields:true});
 s.respond(s.poll().requests[0].id,'accept',{root:project.root});
 await settle();
 const [req]=s.poll().requests;
 assert.equal(req.method,'assistant/network');
 const values={type:'Watcher',filter:'item',limit:50,seconds:5};
 assert.throws(()=>s.respond(req.id,'accept',{...values,seconds:999}),/时长/);
 assert.equal(calls.length,0);
 s.respond(req.id,'accept',values);
 await settle();
 assert.deepEqual(calls[0].args,{...values,fields:false,stack:false});
 s.agent.cancel();
 assert.equal(calls[1].op,'stop');
 assert.equal(calls[0].id,calls[1].id);
});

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

test('confirmed project exposes resource names, serialized assets and text tables only',async t=>{
 const project=fixture(t);
 const {s,params}=await start(t,project);
 assert.match(params.developerInstructions,/scope=editor/);
 s.agent.unity.selected=project;
 const write=(name,value)=>{
  const file=path.join(project.root,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,value);
 };
 write('Game/Assets/City.prefab','m_Name: CastleTest');
 write('Game/Assets/Collector.asset','prefabName: CastleTest');
 write('Game/Assets/Fake.asset','binary\0data');
 write('DBConfig/City/city','message CastleTest');
 write('Design/City.json','{"id":"CastleTest"}');
 write('Game/Assets/City.csv','id,CastleTest');
 write('DBConfig/Other.bin','CastleTest');
 const search=args=>s.agent.unity.call('unity_source_search',{query:'CastleTest',...args});
 assert.equal((await search({})).matches.length,0);
 assert.equal((await search({scope:'resource'})).matches.length,2);
 assert.deepEqual((await search({scope:'resource',mode:'name',query:'City'})).matches,['Assets/City.prefab']);
 assert.equal((await search({scope:'config'})).matches.length,3);
 const read=file=>s.agent.unity.call('unity_source_read',{file,line:1});
 for(const file of ['DBConfig/City/city','Design/City.json','Assets/Collector.asset'])assert.match((await read(file)).lines[0],/CastleTest/);
 for(const file of ['Assets/../Other.json','Assets/Fake.asset','DBConfig/Other.bin','Library/EditorInstance.json'])await assert.rejects(read(file));
 await assert.rejects(search({scope:'config',directory:'DBConfig/..'}));
 await assert.rejects(search({scope:'config',directory:'--files'}));
 await assert.rejects(search({scope:'bogus'}));
});

test('editor search verifies project and returns error context with masked credentials',async t=>{
 const project=fixture(t);
 const {s}=await start(t,project);
 s.agent.unity.selected=project;
 const previous=process.env.LOCALAPPDATA;
 t.after(()=>{if(previous===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previous;});
 process.env.LOCALAPPDATA=project.root;
 const dir=path.join(project.root,'Unity','Editor');
 fs.mkdirSync(dir,{recursive:true});
 const log=game=>fs.writeFileSync(path.join(dir,'Editor.log'),'Successfully changed project path to: '+game+'\r\n\r\n找不到加载Key: CastleTest\r\naccess_token=privateValue\r\nPreview:LoadCastle\r\nCityView:Show\r\n\r\nunrelated');
 const search=()=>s.agent.unity.call('unity_source_search',{scope:'editor',query:'LoadCastle'});
 log(path.join(project.root,'Game2'));
 await assert.rejects(search(),/工程/);
 log(path.join(project.root,'Game'));
 const r=await search();
 assert.equal(r.matchingLines,1);
 assert.match(r.matches[0],/找不到加载Key/);
 assert.match(r.matches[0],/CityView:Show/);
 assert.doesNotMatch(r.matches[0],/privateValue|unrelated/);
});
