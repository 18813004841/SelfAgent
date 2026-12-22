const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createBridge}=require('../features/skydive');
test('draft recovery compares first and never falls back to a fresh send',async()=>{
 let state='draft',match=false;
 const calls=[];
 const send=createBridge(async ([cmd,file])=>{
  if(cmd==='status')return state;
  calls.push(cmd);
  assert.equal(fs.readFileSync(file,'utf8'),'第一行\n主堡');
  if(cmd==='check-file')return match?'Matching draft':'Different draft';
  return 'Skydive running.';
 });
 const run=resume=>send('run','第一行\n主堡',resume);
 await assert.rejects(run(false),/其他草稿/);
 match=true;
 assert.equal((await run(false)).state,'draft');
 assert.equal((await run(true)).state,'running');
 state='idle';
 await assert.rejects(run(true),/未找到/);
 state='running';
 await assert.rejects(run(true),/正在运行/);
 assert.deepEqual(calls,['check-file','check-file','submit-draft']);
});
test('CLI receives UTF-8 data outside the command line and cleans up even on failure',async()=>{
 let state='idle',file,fail=false;
 const goal='测试 "x" & echo %PATH%\n升级主堡';
 const send=createBridge(async ([command,arg])=>{
  if(command==='status')return state;
  if(command==='stop')return 'Skydive stopped.';
  file=arg;
  assert.equal(fs.readFileSync(file,'utf8'),goal);
  if(fail)throw Error('busy');
  return command==='file'?'Skydive running. Completion not verified.':'Follow-up submitted. Execution not verified.';
 });
 await assert.rejects(send('append',goal),/已结束/);
 assert.equal((await send('run',goal)).state,'running');
 assert.ok(!fs.existsSync(file));
 state='running';
 await assert.rejects(send('run',goal),/正在运行/);
 assert.match((await send('append',goal)).message,/追加/);
 assert.equal((await send('stop')).state,'idle');
 fail=true;
 await assert.rejects(send('append',goal),/busy/);
 assert.ok(!fs.existsSync(file));
});
test('busy, unknown and ambiguous delivery cannot claim success',async()=>{
 const send=createBridge(async ([cmd])=>cmd==='status'?'idle':'');
 const first=send('run','指令');
 await assert.rejects(send('run','重复指令'),/通信/);
 await assert.rejects(first,/未确认/);
 await assert.rejects(createBridge(async()=>'unknown')('status'),/无法确认/);
});
