const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {health}=require('../features/assistant-health');

test('health uses confirmed project without executing project scripts or leaking GM data',async t=>{
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'assistant-health-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'Game/Assets'),{recursive:true});
 const session={agent:{unity:{selected:{root}},project:{root:'invalid'}},gm:{origin:'http://localhost',cookie:'private'}};
 const result=await health(session,{
  run:async file=>{if(file==='rg')throw Error('missing');},
  probe:async()=>{throw Error('Skydive window hidden');},
  request:async()=>({status:401})
 });
 assert.equal(result.root,root);
 const items=Object.fromEntries(result.items);
 assert.match(items['源码搜索'],/ripgrep/);
 assert.match(items['Unity 堆栈'],/缺少/);
 assert.match(items.Skydive,/显示浮窗/);
 assert.match(items['DM / K1 GM'],/连接 PhpRay/);
 assert.doesNotMatch(JSON.stringify(result),/private/);
});
