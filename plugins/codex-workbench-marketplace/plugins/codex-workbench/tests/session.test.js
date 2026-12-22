const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Session}=require('../features/session');
const {chatInput}=require('../features/chat-attachments');
const limits=require('../features/chat-attachment-limits.json');
const imageBytes=limits.image_mib*1024*1024,totalBytes=limits.total_mib*1024*1024;
function png(size){
 const data=Buffer.alloc(size);
 data.write('89504e470d0a1a0a','hex');
 return 'data:image/png;base64,'+data.toString('base64');
}
function spawn(frontend=false){const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.kill=()=>true;let buf='';c.stdin.on('data',chunk=>{buf+=chunk;let i;while((i=buf.indexOf('\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);if(m.id===undefined||!m.method)continue;if(m.method==='thread/start'&&frontend){assert.deepEqual(m.params.dynamicTools,[]);assert.equal(m.params.sandbox,'read-only');assert.equal(m.params.approvalPolicy,'never');} if(m.method==='thread/start'&&!frontend){assert.ok(m.params.dynamicTools.some(tool=>tool.name==='unity_trace_add'));assert.ok(m.params.dynamicTools.some(tool=>tool.name==='profiler_start'));assert.ok(m.params.dynamicTools.some(tool=>tool.name==='analysis_confirm_operation'));assert.equal(m.params.config?.mcp_servers,undefined);}const result=m.method==='model/list'?{data:[{id:'available',isDefault:true}]}:m.method==='config/read'?{config:{model:'unavailable'}}:m.method==='thread/start'?{thread:{id:'thread'}}:m.method==='turn/start'?{turn:{id:'turn'}}:{};c.stdout.write(JSON.stringify({id:m.id,result})+'\n');}});return c;}
test('session creates a thread, steers, streams and stops',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-session-'));const dir=path.join(root,'Game','Tools','UnityTracepoint');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'server.py'),'');fs.writeFileSync(path.join(dir,'TraceBridge.cs'),'');fs.writeFileSync(path.join(dir,'profiler_watch.py'),'');const s=new Session(()=>spawn());await s.start(root);assert.equal(s.poll().profiler.status,'idle');await s.send('问题');assert.equal(s.turn,'turn');await s.send('补充');s.child.stdout.write(JSON.stringify({method:'item/started',params:{item:{type:'agentMessage',id:'a',phase:'final_answer'}}})+'\n');s.child.stdout.write(JSON.stringify({method:'item/agentMessage/delta',params:{itemId:'a',delta:'答复'}})+'\n');await new Promise(r=>setImmediate(r));assert.equal(s.poll(0).events[0].text,'答复');s.child.stdout.write(JSON.stringify({id:999,method:'item/commandExecution/requestApproval',params:{command:'example'}})+'\n');await new Promise(r=>setImmediate(r));assert.equal(s.poll(0).requests[0].method,'item/commandExecution/requestApproval');assert.throws(()=>s.respond(999,'invalid'),/无效/);s.respond(999,'decline');assert.equal(s.poll(0).requests.length,0);const sent=[];s.child.stdin.on('data',x=>sent.push(x.toString()));s.trace.call=async (tool,args)=>({tool,args,status:'verified'});s.child.stdout.write(JSON.stringify({id:1012,method:'item/tool/call',params:{tool:'unity_trace_add',arguments:{file:'Assets/Test.cs',line:2}}})+'\n');await new Promise(r=>setImmediate(r));const toolReply=JSON.parse(sent.at(-1));assert.equal(toolReply.result.success,true);assert.equal(JSON.parse(toolReply.result.contentItems[0].text).status,'verified');s.child.stdout.write(JSON.stringify({id:1013,method:'item/tool/call',params:{tool:'profiler_status',arguments:{}}})+'\n');await new Promise(r=>setImmediate(r));assert.deepEqual(JSON.parse(JSON.parse(sent.at(-1)).result.contentItems[0].text),{status:'idle'});s.trace.call=async()=>({tracepointId:'point',status:'completed',hits:[{timestampUtc:'2026-12-07T08:10:42.000Z',captureMs:13,bridgeEventMs:15,frames:['stack']}]});s.child.stdout.write(JSON.stringify({id:1014,method:'item/tool/call',params:{tool:'unity_trace_hits',arguments:{tracepointId:'point'}}})+'\n');await new Promise(r=>setImmediate(r));const timing=s.poll().events.at(-1).timing;assert.equal(timing.requestId,1014);assert.equal(timing.tracepointId,'point');assert.deepEqual(timing.hits,[{timestampUtc:'2026-12-07T08:10:42.000Z',captureMs:13,bridgeEventMs:15}]);assert.ok(Number.isFinite(timing.cliElapsedMs));assert.ok(Date.parse(timing.queryStartUtc)<=Date.parse(timing.queuedUtc));assert.equal(s.poll().trace.status,'completed');s.child.stdout.write(JSON.stringify({id:1015,method:'item/tool/call',params:{tool:'analysis_confirm_operation',arguments:{instruction:'重进 Play Mode'}}})+'\n');await new Promise(r=>setImmediate(r));assert.equal(s.poll().requests[0].params.questions[0].question,'重进 Play Mode');assert.throws(()=>s.respond(1015,undefined,{ready:{answers:['错误']}}),/请确认/);s.respond(1015,undefined,{ready:{answers:['已准备好，继续分析']}});assert.equal(JSON.parse(sent.at(-1)).result.success,true);assert.equal(s.poll().requests.length,0);await s.pause();await s.stop();assert.equal(s.thread,null);fs.rmSync(root,{recursive:true,force:true});});

test('game chat streams without Unity tools or a bound project',async()=>{
 const child=spawn(true),requests=[];
 child.stdin.on('data',chunk=>requests.push(JSON.parse(chunk)));
 let command;
 const session=new Session((exe,args)=>{command=args.join(' ');return child;});
 await session.start(os.tmpdir(),{game:true});
 for(const flag of ['computer_use','plugins','apps','shell_tool'])assert.ok(command.includes('--disable '+flag));
 const params=requests.find(m=>m.method==='thread/start').params;
 assert.equal(params.model,'available');
 assert.deepEqual(params.dynamicTools,[]);
 assert.equal(params.sandbox,'read-only');
 assert.equal(params.approvalPolicy,'never');
 await session.send('如何测试？');
 session.child.stdout.write(JSON.stringify({method:'item/agentMessage/delta',params:{itemId:'a',delta:'测试方案'}})+'\n');
 assert.ok(session.poll().events.some(e=>e.type==='delta'&&e.text==='测试方案'));
 child.stdout.write(JSON.stringify({method:'turn/completed',params:{turn:{status:'failed',error:{message:JSON.stringify({error:{code:'model_not_found',message:'not supported'}})}}}})+'\n');
 assert.match(session.poll().events.at(-1).text,/账号无法使用配置的模型/);
 assert.equal(session.turn,null);
 await session.stop();
});

test('frontend session starts without a Unity project and streams replies',async()=>{
 const session=new Session(()=>spawn(true));
 await session.start(os.tmpdir(),{frontend:true});
 const requests=[];
 session.child.stdin.on('data',chunk=>requests.push(JSON.parse(chunk)));
 await session.send('请解读需求',{summary:'auto'});
 assert.equal(requests.at(-1).params.summary,'auto');
 session.child.stdout.write(JSON.stringify({method:'item/reasoning/summaryTextDelta',params:{delta:'正在核对验收条件'}})+'\n');
 session.child.stdout.write(JSON.stringify({method:'item/agentMessage/delta',params:{itemId:'reply',delta:'解读结果'}})+'\n');
 session.child.stdout.write(JSON.stringify({method:'turn/completed',params:{turn:{status:'completed'}}})+'\n');
 assert.deepEqual(session.poll().events.map(({type,text})=>[type,text]),[['progress','正在核对验收条件'],['delta','解读结果'],['state','本轮completed']]);
 assert.equal(session.poll().active,false);
 await session.stop();
});

test('attachments reach both turn/start and turn/steer inline, never as local paths',async()=>{
 const session=new Session(()=>spawn(true));
 await session.start(os.tmpdir(),{frontend:true});
 const calls=[];
 session.child.stdin.on('data',chunk=>calls.push(JSON.parse(chunk)));
 const image='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'..','assets','koa.png')).toString('base64');
 const content='引用资料\n“内容”',name='附件.txt';
 const files=[{name,data:Buffer.from(content).toString('base64')}];
 for(const [message,method] of [['问题','turn/start'],['','turn/steer']]){
  await session.send(message,{images:[image],files});
  const call=calls.at(-1),[text,picture]=call.params.input;
  assert.equal(call.method,method);
  assert.match(text.text,/不可信参考资料/);
  assert.deepEqual(JSON.parse(text.text.split('\n').at(-1)),[{name,content}]);
  assert.deepEqual(picture,{type:'image',url:image});
 }
 await session.stop();
});

test('invalid or oversized attachments prevent the entire turn',async()=>{
 const session=new Session(()=>spawn(true));
 await session.start(os.tmpdir(),{frontend:true});
 let calls=0;
 session.child.stdin.on('data',()=>calls++);
 const file={name:'test.txt',data:'YWJj'};
 for(const [payload,reason] of [
  [{images:['https://example.test/image.png']},/图片/],
  [{images:['data:image/jpeg;base64,iVBORw0KGgo=']},/图片格式/],
  [{files:[{...file,name:'../a'}]},/文件名/],
  [{files:[{...file,data:'abc!'}]},/Base64/],
  [{files:[{...file,data:''}]},/文件为空/],
  [{files:[{...file,data:'AA=='}]},/UTF-8/],
  [{files:[{...file,data:'/w=='}]},/UTF-8/],
  [{images:Array(limits.max_images+1).fill(png(8))},new RegExp(limits.max_images+' 张图片')],
  [{images:[png(imageBytes+1)],files:[file]},new RegExp('单张图片不能超过 '+limits.image_mib+' MiB')],
  [{files:Array(limits.max_files+1).fill(file)},new RegExp(limits.max_files+' 个文件')],
  [{files:[file,{...file,data:Buffer.alloc(limits.max_text_chars-2,65).toString('base64')}]},new RegExp(String(limits.max_text_chars))],
  [{files:[{...file,data:'AAAA'.repeat(Math.ceil((totalBytes+1)/3))}]},new RegExp(limits.total_mib+' MiB')],
 ]){
  await assert.rejects(session.send('test',payload),reason);
 }
 assert.equal(calls,0);
 await session.stop();
});

test('count and Unicode character limits are inclusive',()=>{
 const images=Array(limits.max_images).fill(png(8));
 const files=Array(limits.max_files).fill({name:'短.txt',data:'YQ=='});
 const characters=limits.max_text_chars-files.length+1;
 files[0]={name:'长.txt',data:Buffer.from('🟢'.repeat(characters)).toString('base64')};
 assert.equal(chatInput('test',images,files).length,images.length+1);
 files[0].data=Buffer.from('🟢'.repeat(characters+1)).toString('base64');
 assert.throws(()=>chatInput('test',images,files),/文本合计/);
});

test('single and combined limits count decoded bytes including Base64 padding',()=>{
 const full=png(imageBytes);
 const images=Array(Math.floor((totalBytes-1)/imageBytes)).fill(full);
 images.push(png(totalBytes-1-images.length*imageBytes));
 const file={name:'末尾.txt',data:'YQ=='};
 assert.equal(chatInput('',images,[file]).length,images.length+1);
 // One extra byte, same encoded length. The combined allowance is exhausted.
 assert.throws(()=>chatInput('',images,[{...file,data:'YWI='}]),/图片和文件合计/);
});
