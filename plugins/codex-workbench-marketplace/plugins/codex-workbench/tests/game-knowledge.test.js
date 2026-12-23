const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

test('project selection, migration and task snapshots isolate gameplay instructions',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'game-library-'));
 t.after(()=>fs.rmSync(base,{force:true,recursive:true}));
 process.env.LOCALAPPDATA=base;
 const {handle}=require('../features/game-test');
 const {configDir}=require('../features/project');
 const knowledge=require('../features/game-knowledge');
 const roots={};
 for(const [id,name] of Object.entries({K2:'Bone War',K1:'King of Avalon',Legion:'Last Fiefdom'})){
  const root=roots[id]=path.join(base,'workspace'+Object.keys(roots).length);
  const settings=path.join(root,'Game','ProjectSettings');
  fs.mkdirSync(settings,{recursive:true});
  fs.writeFileSync(path.join(settings,'ProjectSettings.asset'),'  productName: '+name+'\n');
  assert.equal((await handle({action:'servers',root,branch:'koa_2/master'})).game,id);
 }
 const file=path.join(configDir,'game-test.json');
 fs.mkdirSync(configDir,{recursive:true});
 fs.writeFileSync(file,JSON.stringify({root:roots.K2,branch:'master',server:'legacy',account:'new',memory:'旧版记忆'}));
 const old=await handle({action:'load'});
 assert.equal(old.game,'K2');
 assert.equal(old.account,'current');
 assert.equal(old.memory,'旧版记忆');
 const prepare={action:'prepare',root:roots.K1,branch:'main',mode:'current',account:'current',server:'当前服务器',text:'主堡升级'};
 await assert.rejects(handle({...prepare,game:'K2'}),/重新核对/);
 await assert.rejects(handle({...prepare,game:'all'}));
 await assert.rejects(handle({...prepare,skillMode:'../battle'}));
 await assert.rejects(handle({...prepare,root:base}),/无法识别/);
 assert.match((await handle({...prepare,account:'new'})).prompt,/PhpRay/);
 for(const [game,scope,text] of [['K1','city','城建记忆'],['K1','battle','副本记忆'],['all','general','共享策略']]){
  await handle({action:'memory',confirmed:true,game,scope,text});
 }
 const one=await handle(prepare);
 assert.deepEqual(one.loaded,['K1','启动与反馈','服务器','当前账号','主城','战斗副本']);
 assert.match(one.prompt,/共享策略[\s\S]*城建记忆[\s\S]*副本记忆/);
 const city=await handle({...prepare,skillMode:'city'});
 assert.match(city.prompt,/城建记忆/);
 assert.doesNotMatch(city.prompt,/副本记忆/);
 const legion=await handle({...prepare,root:roots.Legion,skillMode:'battle'});
 assert.match(legion.prompt,/Last Fiefdom/);
 assert.doesNotMatch(legion.prompt,/城建记忆|副本记忆|King of Avalon/);
 for(const item of [legion,one,city])assert.doesNotMatch(item.prompt,/旧版记忆|flashing-door|生成空闲FPID|四面墙都可能有门/);
 const k2=await handle({...prepare,root:roots.K2,text:''});
 assert.match(k2.prompt,/flashing-door\.png/);
 assert.match(k2.prompt,/旧版记忆/);
 assert.doesNotMatch(k2.prompt,/城建记忆|副本记忆/);
 const basic=await handle({...prepare,root:roots.K2,skillMode:'basic'});
 assert.doesNotMatch(basic.prompt,/flashing-door|战斗副本操作/);
 await handle({...prepare,root:base,account:'new',skill:'仅限本次建号',game:'Legion'});
 const current=await handle({action:'load'});
 assert.equal(current.account,'current');
 assert.equal(current.skill,'');
 assert.equal((await handle({action:'servers',root:base})).game,'Legion');
 assert.equal(knowledge.load().profiles.K1.root,fs.realpathSync(roots.K1));
 assert.equal(knowledge.identify('x','koa_2/master'),'K2');
 assert.equal(knowledge.identify('D:/legion'),'Legion');
 assert.equal(knowledge.identify('D:/koa-client-code'),'K1');
});

test('read the selected worktree HEAD on every card, never reuse a stale branch',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'project-identity-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const root=path.join(dir,'legion'),git=path.join(dir,'.git'),linked=path.join(git,'worktrees','legion');
 fs.mkdirSync(root);
 fs.mkdirSync(linked,{recursive:true});
 fs.writeFileSync(path.join(git,'HEAD'),'ref: refs/heads/master\n');
 fs.writeFileSync(path.join(root,'.git'),'gitdir: ../.git/worktrees/legion\n');
 fs.writeFileSync(path.join(linked,'gitdir'),path.join(root,'.git')+'\n');
 const head=path.join(linked,'HEAD');
 fs.writeFileSync(head,'ref: refs/heads/legion/legion_master\n');
 const identity=require('../features/project-identity');
 assert.equal(identity.currentBranch(dir),'master');
 assert.equal(identity.describe(root).branch,'legion/legion_master');
 const knowledge=require('../features/game-knowledge');
 const state={active:'Legion',profiles:{Legion:{root,branch:'old',skillMode:'battle'}},memories:{Legion:{general:'军团记忆'}}};
 assert.equal(knowledge.card(state).skillMode,'auto');
 assert.equal(knowledge.card(state).memory,'军团记忆');
 fs.writeFileSync(head,'ref: refs/heads/hotfix/test\n');
 assert.equal(knowledge.card(state).branch,'hotfix/test');
 fs.writeFileSync(head,'a'.repeat(40)+'\n');
 assert.equal(knowledge.card(state).branch,'');
});
