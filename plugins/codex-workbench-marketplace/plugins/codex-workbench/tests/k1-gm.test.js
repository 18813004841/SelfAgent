const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {DirectGM}=require('../features/direct-gm');
const {AssistantTools}=require('../features/assistant');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

test('current K1 server resolves F1 addresses and excludes live or unknown hosts',async t=>{
 const {currentPhpRay,menu,constants}=require('../features/game-servers');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gm-project-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 function write(file,body){
  const name=path.join(root,file);
  fs.mkdirSync(path.dirname(name),{recursive:true});
  fs.writeFileSync(name,body);
 }
 write('Game/ProjectSettings/ProjectSettings.asset','  companyName: FunPlus\n  productName: King of Avalon\n');
 write(constants,'');
 const hosts=['koa-qa.kingsgroup.cn','koa-api-dev-25.kingsgroup.cc','koa-cn-review.kingsgroup.cn:8000','koa-global.kingsgroupgames.com'];
 write(menu,'_serverURLs = new List<string>();\n'+hosts.map(h=>'_serverURLs.Add(new KeyValuePair<string,string>("'+h+'","http://'+h+'/api/"));').join('\n')+
  'return _serverURLs; UnityWebRequest.Post(phpRayUrl, form); string auth = Convert.ToBase64String(Encoding.UTF8.GetBytes("'+['test','test'].join(':')+'"));');
 const resolve=host=>currentPhpRay(root,async()=>'http://'+host+'/api/');
 assert.equal((await resolve(hosts[0])).url,'http://koa-qa.kingsgroup.cn:8092/index.php');
 assert.equal((await resolve(hosts[1])).url,'http://koa-phpray-dev-25.kingsgroup.cc/');
 assert.equal((await resolve(hosts[2])).url,'http://koa-cn-review.kingsgroup.cn:8092/index.php');
 await assert.rejects(resolve(hosts[3]));
 await assert.rejects(resolve('not-listed.invalid'));
 const {accountTarget}=require('../features/game-servers');
 for(const [game,product] of [['K1','King of Avalon'],['Legion','Last Fiefdom']]){
  write('Game/ProjectSettings/ProjectSettings.asset','companyName: FunPlus\nproductName: '+product+'\n');
  const lookup=host=>accountTarget({root,game,mode:'custom',server:'http://'+host+'/api/'});
  const qa=await lookup(hosts[0]);
  assert.equal(qa.username,'test');
  assert.equal(qa.password,qa.username);
  await assert.rejects(lookup(hosts[1]));
  await assert.rejects(lookup(hosts[3]));
 }
});

test('project connection keeps credentials in the bridge and blocks stale targets',async()=>{
 const gm=new DirectGM();
 const current={root:'D:/fixture',url:'http://qa.invalid/index.php',api:'http://qa.invalid/api/',name:'QA',username:'tester',password:'fixture-only'};
 gm.resolveCurrent=async()=>({...current});
 const calls=[];
 gm.start=()=>{};
 gm.request=async(op,body)=>{
  calls.push(op);
  if(op==='connect'){
   assert.equal(body.password,current.password);
   return {environmentUrls:{PhpRay:body.url}};
  }
  return {status:'ready',total:1};
 };
 const state=await gm.configure({action:'state'});
 assert.deepEqual(Object.keys(state.current).sort(),['name','root','url']);
 const args={action:'current',url:state.current.url,projectRoot:current.root};
 await assert.rejects(gm.configure(args),/HTTP/);
 args.allowHttp=true;
 await assert.rejects(gm.configure({...args,url:'http://other.invalid'}),/变化/);
 assert.equal(calls.length,0);
 assert.equal((await gm.configure(args)).connected,true);
 current.api='http://another.invalid/api/';
 await assert.rejects(gm.invoke('execute',{}),/变化/);
 await assert.rejects(gm.configure({action:'sync'}),/变化/);
 assert.deepEqual(calls,['connect','list']);
});

test('bundled K1 runtime connects directly, syncs, reads inventory and consumes plans once',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'direct-gm-'));
 const gm=new DirectGM(dir);
 const key='QA\\Legend::addAllLegends';
 const policy=path.join(dir,'policy.json'),old=process.env.SELFAGENT_K1_POLICY;
 delete process.env.SELFAGENT_K1_POLICY;
 const calls=[];
 const server=http.createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  const fields=Object.fromEntries(new URLSearchParams(body));
  calls.push(fields);
  assert.equal(req.url,'/index.php');
  assert.equal(req.headers.authorization,'Basic '+Buffer.from('tester:test-only').toString('base64'));
  const actions={
   'main.getFileTree':[{name:'Legend.php'}],
   'main.getClassesAndMethods':[{name:'QA\\Legend',children:[
    {name:'addAllLegends($uid)',shortName:'addAllLegends',description:'添加所有英雄',accessible:1}]}],
   'main.runTest':fields.project==='koa'?{return:{value:Buffer.from('[["4","1","wood","木材"]]').toString('base64')}}:{return:true}
  };
  res.end(JSON.stringify(actions[fields.action]));
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(async()=>{
  const child=gm.child;
  gm.close();
  if(child)await once(child,'exit');
  server.close();
  if(old===undefined)delete process.env.SELFAGENT_K1_POLICY;else process.env.SELFAGENT_K1_POLICY=old;
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
 });
 const url='http://127.0.0.1:'+server.address().port+'/index.php';
 const args={action:'login',url,username:'tester',password:'test-only'};
 const call=(op,body={})=>gm.invoke(op,body);
 await gm.configure({action:'offline'});
 assert.equal((await call('list')).total,8);
 assert.equal(calls.length,0);
 await gm.configure({action:'logout'});
 await assert.rejects(gm.configure(args),/HTTP/);
 assert.equal(calls.length,0);
 args.allowHttp=true;
 const state=await gm.configure({...args,admin:true,actions:[key]});
 assert.equal(state.admin,false);
 assert.doesNotMatch(JSON.stringify(state),/test-only/);
 await gm.configure({action:'sync'});
 let list;
 for(let i=0;i<100;i++){
  list=await call('list');
  if(list.status!=='同步中')break;
  await new Promise(r=>setTimeout(r,20));
 }
 assert.equal(list.total,1);
 assert.equal((await call('ask',{message:'添加所有英雄'})).intents[0].items[0].id,key);
 const plan={id:key,version:list.version,values:{uid:'123'}};
 await assert.rejects(call('prepare',plan),/管理员|授权/);
 await assert.rejects(call('bag/list',{uid:'123'}),/授权/);
 await gm.configure({action:'logout'});
 fs.writeFileSync(policy,JSON.stringify([{url,username:'tester',actions:[key],backpack:'read'}]));
 process.env.SELFAGENT_K1_POLICY=policy;
 await gm.configure(args);
 assert.equal((await call('bag/list',{uid:'123'})).items[0].name,'木材');
 const {preview,token}=await call('prepare',plan);
 assert.match(preview,/uid=123/);
 const execution={id:key,version:list.version,token};
 assert.match((await call('execute',execution)).result,/true/);
 await assert.rejects(call('execute',execution),/失效/);
 assert.equal(calls.filter(c=>c.action==='main.runTest'&&c.project==='qa').length,1);
});

async function setup(t){
 const requests=[];
 const options={admin:true,environmentUrls:{dev:'https://test.invalid/index.php'},bags:{dev:'write'},addresses:[]};
 const routes={
  'auth/login':{user:{username:'tester'}},'auth/logout':{},options,
  list:{version:7,items:[],status:'已同步'},detail:{item:{fields:['uid','level'],title:'升级主堡'}},
  prepare:{preview:'dev 玩家 123 主堡等级 2',token:'plan-secret'},execute:{result:'done'},
  'bag/list':{items:[{internal:'4',itemId:'wood',name:'木材'}],revision:'r1'},
  'bag/prepare':{preview:'减少木材',token:'bag-secret'},'bag/execute':{result:'done'}
 };
 const gm=new DirectGM();
 gm.start=()=>{};
 gm.request=async(op,body)=>{
  if(op==='connect')return options;
  requests.push({op,body});
  if(routes[op]==='disconnect')throw Error('执行结果未知');
  return routes[op];
 };
 const session={gm,requests:new Map()};
 const agent=new AssistantTools(session);
 const call=(name,args={})=>agent.registry.get('k1_gm_'+name).cli.call('k1_gm_'+name,args);
 const login=async()=>{
  const state=await gm.configure({action:'login',username:'tester',password:'test-only'});
  assert.doesNotMatch(JSON.stringify(state),/secret|test-only/);
  await gm.configure({action:'select',environment:'dev'});
 };
 const card=async()=>{
  for(let i=0;i<200&&!session.requests.size;i++)await new Promise(resolve=>setTimeout(resolve,5));
  const [request]=session.requests.values();
  assert.equal(request?.method,'assistant/gm');
  assert.doesNotMatch(JSON.stringify(request),/secret|test-only/);
  return request;
 };
 return {gm,requests,agent,call,login,card,routes};
}

test('GM connection is optional, environments are trusted only from options',async t=>{
 const {gm,call,login,requests}=await setup(t);
 assert.equal((await call('status')).connected,false);
 assert.equal(requests.length,0);
 await login();
 await assert.rejects(gm.configure({action:'select',environment:'invalid'}),/授权/);
 await call('list',{environment:'other',targetUrl:'invalid'});
 assert.equal(requests.at(-1).body.environment,'dev');
 assert.equal(requests.at(-1).body.targetUrl,'https://test.invalid/index.php');
 await gm.configure({action:'select',environment:''});
 await assert.rejects(call('prepare',{id:'x'}),/授权/);
 await gm.configure({action:'logout'});
 assert.equal(gm.state().connected,false);
});

test('GM missing values, authoritative preview and single-use consent',async t=>{
 const {call,login,requests,agent,card}=await setup(t);
 await login();
 const pending=call('prepare',{id:'QA\\Kingdom::upgrade',uid:'123',extra:'notAllowed',confirmed:true});
 const form=await card();
 assert.deepEqual(form.card.fields.map(f=>f.id),['level']);
 agent.respond(form.id,'accept',{level:'2',uid:'999'});
 const preview=await card();
 assert.match(preview.card.description,/玩家 123/);
 assert.equal(requests.at(-1).op,'prepare');
 assert.deepEqual(requests.at(-1).body.values,{uid:'123',level:'2'});
 agent.respond(preview.id,'accept',{token:'override'});
 assert.throws(()=>agent.respond(preview.id,'accept'),/失效/);
 const result=await pending;
 assert.equal(result.result,'done');
 assert.doesNotMatch(JSON.stringify(result),/secret/);
 assert.equal(requests.at(-1).body.token,'plan-secret');
 assert.equal(requests.at(-1).body.version,7);
});

test('bag revisions stay server-bound, rejection and switching targets prevent execution',async t=>{
 const {gm,call,agent,card,login,requests}=await setup(t);
 await login();
 assert.equal((await call('bag_list',{uid:'123',term:'木'})).items[0].itemId,'wood');
 const args={uid:'123',action:'subtract',internal:'4',count:'1',revision:'forged'};
 const pending=call('bag_prepare',args);
 const request=await card();
 assert.equal(requests.at(-1).body.revision,'r1');
 agent.respond(request.id,'decline');
 await assert.rejects(pending,/拒绝/);
 agent.begin();
 const second=call('bag_prepare',args);
 const stale=await card();
 await gm.configure({action:'select',environment:''});
 agent.respond(stale.id,'accept');
 await assert.rejects(second,/切换/);
 assert.ok(!requests.some(r=>r.op==='bag/execute'));
});

test('GM read-only reason, lost reply and interruption never repeat execution',async t=>{
 const {call,agent,card,login,requests,routes}=await setup(t);
 await login();
 const args={uid:'123',level:'2',id:'x'};
 routes.detail.item.readOnlyReason='仅供查询';
 await assert.rejects(call('prepare',args),/仅供查询/);
 delete routes.detail.item.readOnlyReason;
 const cancelled=call('prepare',args);
 await card();
 agent.cancel();
 await assert.rejects(cancelled,/取消/);
 agent.begin();
 routes.execute='disconnect';
 const pending=call('prepare',args);
 agent.respond((await card()).id,'accept');
 await assert.rejects(pending,/结果未知/);
 await assert.rejects(call('prepare',args),/不得重复/);
 assert.equal(requests.filter(r=>r.op==='execute').length,1);
});
