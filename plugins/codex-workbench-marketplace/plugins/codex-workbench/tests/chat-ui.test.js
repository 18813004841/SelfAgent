const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const limits=require('../features/chat-attachment-limits.json');
test('K1 GM uses current project without browser credentials',async()=>{
 const current={name:'QA',root:'D:/Game',url:'http://qa.invalid/index.php'};
 const {$,calls}=mount({assistant_gm:()=>({connected:false,current})});
 $('assistant-gm').onclick();
 await settle();
 assert.equal($('gm-fields').hidden,true);
 assert.equal($('gm-origin').textContent,current.url);
 assert.equal($('gm-http').checked,false);
 $('gm-http').checked=true;
 await $('gm-connection').onsubmit({preventDefault(){}});
 assert.deepEqual({...calls.at(-1)[1]},{action:'current',url:current.url,projectRoot:current.root,allowHttp:true});
 $('gm-manual').onclick();
 assert.equal($('gm-fields').hidden,false);
 assert.equal($('gm-http').checked,false);
});
test('K1 GM form connects directly, clears the password and shows the catalog',async()=>{
 const { $,calls }=mount({assistant_gm:args=>({
  connected:args.action!=='state',origin:'https://qa.invalid/index.php',
  environment:'PhpRay',environments:[{name:'PhpRay',url:'https://qa.invalid/index.php'}],
  actions:[],catalog:{status:'已同步',total:21}
 })});
 $('assistant-gm').onclick();
 await settle();
 $('gm-url').value='https://qa.invalid/index.php';
 $('gm-user').value='qa';
 $('gm-password').value='fixture';
 await $('gm-connection').onsubmit({preventDefault(){}});
 assert.equal(calls.at(-1)[1].url,'https://qa.invalid/index.php');
 assert.equal($('gm-password').value,'');
 assert.equal($('gm-sync').hidden,false);
 await $('gm-sync').onclick();
 assert.equal(calls.at(-1)[1].action,'sync');
 assert.match($('gm-catalog').textContent,/21 个方法/);
});
test('game picker clears old addresses and reloads when the project changes',async()=>{
 const rows=[{name:'QA2',label:'QA2 · http://qa.test/api/'}];
 const {$,submit}=mount({game_test:a=>a.action==='servers'?{servers:[{name:'T1',label:'T1 · http://other.test/api/'}]}:
  {root:'D:/Game',mode:'current',branch:'master',servers:rows}});
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','在QA2跑到主堡10级');
 const list=$('game-server-list');
 assert.equal(list.value,rows[0].label);
 $('game-root').value='D:/Other';
 $('game-root').oninput();
 await new Promise(resolve=>setTimeout(resolve,380));
 assert.equal(list.value,'');
 assert.deepEqual(list.children.map(c=>c.textContent),['请选择服务器','T1 · http://other.test/api/']);
});

test('embedded app version matches the standalone manifest',()=>{
 const {version}=require('../.codex-plugin/plugin.json');
 assert.ok(html.includes("appInfo:{name:'SelfAgent 插件',version:'"+version+"'}"));
});

// Run the shipped, standalone script and simulate the MCP host at postMessage.
function mount(tools){
 const calls=[],timers=new Map(),listeners=new Map();
 function element(){
  return {
   value:'',textContent:'',children:[],scrollHeight:100,clientHeight:100,scrollTop:0,
   showModal(){this.open=true;},close(){this.open=false;},
   setAttribute(name,value){this[name]=value;},addEventListener(){},focus(){},classList:{remove(){},toggle(){}},
   before(tray,pick,picker){Object.assign(this,{tray,pick,picker});},
   append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},
   querySelector(selector){
    if(selector==='.codex-images')return null;
    assert.equal(selector,'button[type=submit]');
    return this.submitButton??=element();
   },
  };
 }
 const nodes=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,element()]));
 function $(id){assert.ok(nodes.has(id),'Missing element '+id);return nodes.get(id);}
 for(const [input,form] of [['message','chat-form'],['frontend-message','frontend-form']]){
  $(input).form=$(form);
  $(input).required=true;
 }
 class FileReader{
  readAsDataURL(file){
   this.result='data:'+file.type+';base64,'+file.data;
   setImmediate(()=>this.onloadend());
  }
 }
 function emit(type,event){for(const handler of listeners.get(type)||[])handler(event);}
 const window={
  addEventListener(type,handler){
   if(!listeners.has(type))listeners.set(type,[]);
   listeners.get(type).push(handler);
  },
  setInterval(fn,ms){timers.set(fn,ms);return fn;},
  clearInterval(fn){timers.delete(fn);},
  parent:{
   async postMessage({id,method,params}){
    if(!id)return;
    const data={id,jsonrpc:'2.0',result:{}};
    if(method==='ui/message'){
     calls.push([method,params]);
     data.result=await tools[method](params);
    }
    if(method==='tools/call'){
     const {name,arguments:args}=params;
     calls.push([name,args]);
     try{
      const value=await tools[name]?.(args);
      data.result={content:[{type:'text',text:JSON.stringify(value??{})}]};
     }catch(error){data.error={message:error.message};}
    }
    emit('message',{source:window.parent,data});
   },
  }
 };
 const document={getElementById:$,createElement:element,createTextNode:text=>({textContent:text}),body:element()};
 vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{
  document,window,performance,setTimeout,clearTimeout,FileReader,atob,TextDecoder
 });
 return {
  $,calls,timers,body:document.body,
  submit:(form,input,value)=>{
   $(input).value=value;
   return $(form).onsubmit({preventDefault(){}});
  },
  tick:async()=>{for(const [fn,ms] of [...timers])if(ms===1000)void fn();await settle();},
  close:()=>emit('pagehide',{persisted:false})
 };
}

test('assistant pauses, resumes in the same thread and sends a replacement draft',async()=>{
 let active=false,interrupted=false;
 const {$,calls,submit,close}=mount({
  assistant_send:()=>{active=true;},
  assistant_pause:()=>{active=false;interrupted=true;},
  assistant_poll:()=>{
   const events=interrupted?[{seq:1,type:'state',text:'本轮interrupted'}]:[];
   interrupted=false;
   return {threadId:'thread',active,events};
  }
 });
 const field=$('assistant-message'),button=$('assistant-form').querySelector('button[type=submit]');
 const click=async(value='')=>{await submit('assistant-form','assistant-message',value);await settle();};
 await click('排查问题');
 assert.equal(button['data-action'],'pause');
 assert.equal(button.disabled,false);
 assert.equal(button.formNoValidate,true);
 await click();
 assert.equal(button['data-action'],'resume');
 assert.equal(button.formNoValidate,true);
 await click();
 assert.equal(button['data-action'],'pause');
 await click();
 field.value='改查资源';
 field.oninput();
 assert.equal(button['data-action'],'send');
 assert.equal(button.formNoValidate,false);
 field.value='';
 field.oninput();
 assert.equal(button['data-action'],'resume');
 await click('改查资源');
 const sent=calls.filter(([name])=>name==='assistant_send').map(([,args])=>args.text);
 assert.equal(sent.length,3);
 assert.match(sent[1],/继续上次暂停/);
 assert.equal(sent[2],'改查资源');
 assert.equal(calls.filter(([name])=>name==='assistant_start').length,1);
 assert.equal(calls.filter(([name])=>name==='assistant_pause').length,2);
 close();
});

test('超级助手 pastes two images, sends them in order and previews them after polling',async()=>{
 const {$,calls,submit,body,close}=mount({
  assistant_poll:()=>({threadId:'thread',active:false,events:[{seq:1,type:'delta',text:'已收到'}]})
 });
 $('features').children[3].onclick();
 await settle();
 const field=$('assistant-message');
 const files=['iVBORw0KGgo=','iVBORw0KGgoA'].map((data,i)=>({name:i+'.png',size:8+i,type:'image/png',data}));
 await field.onpaste({preventDefault(){},clipboardData:{files}});
 await settle();
 await submit('assistant-form','assistant-message','');
 await settle();
 const urls=files.map(f=>'data:image/png;base64,'+f.data);
 assert.deepEqual(Array.from(calls.find(([name])=>name==='assistant_send')[1].images),urls);
 assert.equal(field.tray.children.length,0);
 const gallery=$('assistant-chat').children[0].children[0];
 assert.deepEqual(gallery.children.map(button=>button.children[0].src),urls);
 gallery.children[1].onclick();
 const dialog=body.children.at(-1);
 assert.equal(dialog.open,true);
 assert.equal(dialog.children[0].src,urls[1]);
 dialog.children[1].onclick();
 assert.equal(dialog.open,false);
 close();
});

test('超级助手 routes all goals to its own thread and preserves the game draft',async()=>{
 assert.doesNotMatch(html,/id="assistant-(?:bind|pause)"/);
 const {$,calls,submit}=mount({
  analysis_project:()=>({root:'E:/Game',profiler:true,bridge:true,trace:false}),
  assistant_health:()=>({root:'E:/Game',items:[['Profiler','等待 Unity']]}),
  assistant_poll:()=>({threadId:'thread',active:false,events:[{seq:1,type:'delta',text:'工作计划'}]})
 });
 const [, ,game,assistant]=$('features').children;
 assert.equal(assistant.children[1].children[0].textContent,'超级助手');
 let focused=false;
 assistant.focus=()=>{focused=true;};
 $('back').click=()=>$('back').onclick();
 $('game-message').value='游戏草稿';
 assistant.onclick();
 await settle();
 assert.equal($('game').hidden,true);
 assert.equal($('assistant').hidden,false);
 assert.match($('health-result').textContent,/Profiler · 等待 Unity/);
 assert.match($('assistant-tools').textContent,/Profiler/);
 assert.doesNotMatch($('assistant-tools').textContent,/堆栈/);
 await submit('assistant-form','assistant-message','运行游戏并分析性能');
 await settle();
 assert.deepEqual(calls.filter(([name])=>name.startsWith('assistant_')).map(([name])=>name),
  ['assistant_health','assistant_start','assistant_send','assistant_poll']);
 assert.equal(calls.some(([name])=>name.startsWith('game_')),false);
 assert.equal($('assistant-chat').children.length,2);
 assert.equal($('assistant-form').querySelector('button[type=submit]')['data-action'],'send');
 await $('assistant-new').onclick();
 assert.equal($('assistant-chat').children.length,0);
 $('assistant-back').onclick();
 assert.equal(focused,true);
 game.onclick();
 assert.equal($('assistant').hidden,true);
 assert.equal($('game-message').value,'游戏草稿');
});
test('remembering requires a card, survives new chat and does not launch a game',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev',memory:'先走门'};
 const {$,calls,submit}=mount({game_test:args=>args.action==='load'?config:{config:{...config,memory:args.text}}});
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','记住：先完成引导');
 assert.equal($('game-goal').value,'先走门\n先完成引导');
 $('game-cancel').onclick();
 assert.deepEqual(calls.filter(([n])=>n==='game_test').map(([,a])=>a.action),['load']);
 await submit('game-form','game-message','记住：先完成引导');
 await $('game-test').onsubmit({preventDefault(){}});
 assert.equal(calls.at(-1)[1].action,'memory');
 assert.equal(calls.at(-1)[1].confirmed,true);
 await $('game-new').onclick();
 $('game-memory').onclick();
 assert.equal($('game-goal').value,'先走门\n先完成引导');
 $('game-cancel').onclick();
 await $('game-form').onsubmit({preventDefault(){}});
 assert.equal($('game-recall-text').textContent,'先走门\n先完成引导');
 assert.ok(!calls.some(([,args])=>args.action==='run'));
});

test('an old-account popup before new account verification is a setup failure',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev',account:'new',mode:'list'};
 const issues={started:false,count:0,images:0,file:'D:/test/问题报告.md',markdown:'准备未完成'};
 const {$,submit,calls,timers}=mount({
  game_test:a=>a.action==='load'?config:a.action==='feedback'?{ready:true,report:'准备未完成\n旧号报错 6003',issues}:{config,state:'running',feedbackId:'abc'}
 });
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','创建新号跑到主堡10级');
 await $('game-test').onsubmit({preventDefault(){}});
 for(const [fn,ms] of timers)if(ms===3000)await fn();
 assert.match($('game-engine').textContent,/准备未完成/);
 assert.ok(!calls.some(([name])=>name==='game_send'));
 assert.equal(calls.filter(([,a])=>a.action==='run').length,1);
});

test('terminal game blockage shows the result and report without scheduling another step',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev'};
 const report='测试结束：流程卡死\r\n已到第 3 关，无法进入下一关';
 const issues={count:1,images:1,file:'D:/test/问题报告.md',markdown:'# 报告'};
 const {$,submit,calls,timers}=mount({
  game_test:a=>a.action==='load'?config:a.action==='feedback'?{ready:true,report,issues}:{config,state:'running',feedbackId:'abc'}
 });
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','完成副本');
 await $('game-test').onsubmit({preventDefault(){}});
 for(const [fn,ms] of timers)if(ms===3000)await fn();
 const chat=$('game-chat').children;
 assert.ok(chat.some(n=>n.textContent.includes(report)));
 assert.ok(chat.some(n=>n.className==='issue-report'));
 assert.equal($('game-test').hidden,true);
 assert.match($('game-engine').textContent,/测试已结束/);
 assert.ok(!calls.some(([name])=>name==='game_send'));
 assert.ok(![...timers.values()].includes(3000));
});

test('Skydive feedback enters discussion once and proposes a safe next step without sending it',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev',account:'new',mode:'list',skill:'建号'};
 let ready=false;
 const outbound={message:'请打开任务文件',task:'完整原文 <test>'};
 const issues={count:1,images:2,file:'D:/test/问题报告.md',markdown:'# 游戏测试问题报告'};
 const {$,submit,calls,timers}=mount({
  game_test:a=>a.action==='open-report'?{opened:true}:a.action==='copy-report'?{copied:true}:a.action==='load'?config:a.action==='feedback'?{ready,issues:ready?issues:undefined,report:ready?'受阻，缺少木材':'受阻'}:{config,state:'running',feedbackId:'123',outbound},
  game_poll:()=>({threadId:'game',active:false,events:[{seq:1,type:'delta',text:'缺少材料。\n下一步指令：领取木材后继续升级'}]})
 });
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','主堡10级');
 await $('game-test').onsubmit({preventDefault(){}});
 const chat=$('game-chat').children;
 assert.ok(chat.some(n=>n.textContent==='插件 → Skydive · 运行指令\n'+outbound.message));
 assert.equal(chat.find(n=>n.className==='game-file').children[0].children[1].textContent,outbound.task);
 for(const [fn,ms] of timers)if(ms===3000)await fn();
 const incoming=chat.at(-1);
 assert.match(incoming.textContent,/反馈写入中\n受阻/);
 assert.ok(!calls.some(([n])=>n==='game_send'));
 ready=true;
 for(const [fn,ms] of timers)if(ms===3000)await fn();
 await settle();
 assert.equal(incoming.textContent,'Skydive → 插件 · 执行反馈\n受阻，缺少木材');
 const panel=chat.find(n=>n.className==='issue-report');
 assert.match(panel.children[0].textContent,/1 条记录 · 2 张截图/);
 assert.equal(panel.children[1].textContent,issues.file);
 assert.equal(panel.children[4].children[1].textContent,issues.markdown);
 await panel.children[2].onclick();
 assert.equal(calls.at(-1)[1].action,'open-report');
 assert.equal(calls.at(-1)[1].feedbackId,'123');
 assert.equal(panel.children[2].textContent,'打开 Markdown 文档');
 assert.match(panel.children[5].textContent,/打开问题报告/);
 await panel.children[3].onclick();
 assert.equal(calls.at(-1)[1].action,'copy-report');
 assert.match(panel.children[5].textContent,/已复制 Markdown 全文/);
 assert.equal(chat.filter(n=>n.textContent.includes('受阻，缺少木材')).length,1);
 assert.ok(!chat.some(n=>n.textContent.includes('请审核本轮游戏反馈')));
 const sends=calls.filter(([name])=>name==='game_send');
 assert.equal(sends.length,1);
 assert.match(sends[0][1].text,/主堡10级.*缺少木材/);
 assert.equal($('game-heading').textContent,'确认下一步');
 assert.equal($('game-goal').value,'领取木材后继续升级');
 assert.equal($('game-account').value,'current');
 assert.equal($('game-mode').value,'current');
 assert.equal($('game-skill').value,'');
 assert.equal(calls.filter(([,a])=>a.action==='run').length,1);
 assert.ok(![...timers.values()].includes(3000));
});

test('feedback stays in chat if review fails, with no duplicates after retry',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev'};
 const {$,submit,timers}=mount({
  game_test:a=>a.action==='load'?config:a.action==='feedback'?{ready:true,report:'原始报告'}:
   a.action==='append'?{state:'running',outbound:{message:a.text}}:{config,state:'running',feedbackId:'123'},
  game_send:()=>{throw Error('会话离线');}
 });
 $('features').children[2].onclick();
 await settle();
 for(const text of ['主堡10级','不要用钻石']){
  await submit('game-form','game-message',text);
  await $('game-test').onsubmit({preventDefault(){}});
 }
 const chat=$('game-chat').children;
 assert.ok(chat.some(n=>n.textContent==='插件 → Skydive · 追加指令\n不要用钻石'));
 for(let i=0;i<2;i++){
  for(const [fn,ms] of timers)if(ms===3000)await fn();
  assert.equal(chat.filter(n=>n.textContent.includes('原始报告')).length,1);
  if(!i)await $('game-check').onclick();
 }
});

test('single submit button opens the free-play card without dispatching',async()=>{
 const {$,submit,calls}=mount({game_test:()=>({root:'E:/Game',branch:'qa'})});
 assert.doesNotMatch(html,/id="game-run"/);
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','');
 assert.equal($('game-test').hidden,false);
 assert.equal($('game-goal').value,'');
 assert.match($('game-goal-label').textContent,/5 分钟/);
 assert.ok(!calls.some(([n,a])=>n==='game_send'||a.action==='run'));
});

test('matching Skydive draft stays on the card until explicitly submitted',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev',skill:'技能',game:'K2',skillMode:'auto'};
 const runs=[];
 const {$}=mount({game_test:args=>{
  if(args.action==='load')return config;
  runs.push(args);
  return args.resumeDraft?{config,state:'running',message:'已发送'}:{config,state:'draft',message:'已有草稿'};
 }});
 $('features').children[2].onclick();
 await settle();
 $('game-message').value='检查背包';
 await $('game-form').onsubmit({preventDefault(){}});
 const confirm=()=>$('game-test').onsubmit({preventDefault(){}});
 await confirm();
 assert.equal(runs.length,1);
 assert.equal($('game-save').textContent,'确认提交草稿');
 assert.equal($('game-test').hidden,false);
 assert.equal($('game-message').value,'检查背包');
 await confirm();
 assert.equal(runs[1].resumeDraft,true);
 assert.equal(runs[1].text,'检查背包');
 assert.equal($('game-test').hidden,true);
});

test('K1 and Legion request an explicit HTTP decision and submit no user-supplied FPID',async()=>{
 for(const game of ['K1','Legion']){
  const {$,calls,submit}=mount({game_test:a=>a.action==='load'?{game,root:'D:/test',branch:'qa'}:{state:'idle'}});
  $('features').children[2].onclick();
  await settle();
  await submit('game-form','game-message','创建新账号，主堡升级');
  assert.equal($('game-save').textContent,'查重并运行');
  assert.equal($('game-fpid-http').checked,false);
  $('game-fpid-http').checked=true;
  await $('game-test').onsubmit({preventDefault(){}});
  const args=calls.at(-1)[1];
  assert.equal(args.action,'run');
  assert.equal(args.allowHttp,true);
  assert.equal(args.account,'new');
  assert.equal(args.fpid,undefined);
 }
});

test('switching project and memory scope only submits the chosen profile',async()=>{
 const config={root:'D:/k2',game:'K2',skill:'K2步骤',branch:'master',mode:'custom',server:'old',
  library:{profiles:{Legion:{root:'D:/legion',branch:'beta',mode:'current'}},
   memories:{Legion:{battle:'军团副本'},K2:{general:'K2记忆'}}}};
 const {$,calls,submit}=mount({game_test:a=>a.action==='load'?config:a.action==='servers'?{servers:[],branch:'live/legion'}:{config,state:'idle'}});
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','进入战斗副本');
 $('game-project').value='Legion';
 await $('game-project').onchange();
 assert.equal($('game-root').value,'D:/legion');
 assert.equal($('game-branch').value,'live/legion');
 assert.equal($('game-skill').value,'');
 assert.equal($('game-server').value,'');
 $('game-skill-mode').value='battle';
 $('game-skill-mode').onchange();
 assert.equal($('game-recall-text').textContent,'军团 · 战斗副本\n军团副本');
 await $('game-test').onsubmit({preventDefault(){}});
 assert.equal(calls.at(-1)[1].game,'Legion');
 assert.equal(calls.at(-1)[1].skillMode,'battle');
 await submit('game-form','game-message','记住：清点奖励');
 $('game-project').value='Legion';
 await $('game-project').onchange();
 $('game-scope').value='battle';
 $('game-scope').onchange();
 assert.equal($('game-goal').value,'军团副本\n清点奖励');
 await $('game-test').onsubmit({preventDefault(){}});
 assert.equal(calls.at(-1)[1].scope,'battle');
 assert.equal(calls.at(-1)[1].game,'Legion');
});

test('game dispatch serializes submissions, preserves failed drafts and never delegates to the host',async()=>{
 const config={root:'E:/Game',branch:'qa',server:'dev',skill:'技能',game:'K2',skillMode:'auto'};
 let reject=true;
 const {$,calls,submit}=mount({game_test:args=>{
  if(args.action==='load')return config;
  if(args.action==='save')return {config};
  if(reject)throw Error('未确认投递');
  return {state:'running',message:'已发送至 Skydive'};
 }});
 $('features').children[2].onclick();
 await settle();
 const confirm=()=>$('game-test').onsubmit({preventDefault(){}});
 $('game-message').value='检查背包';
 await $('game-form').onsubmit({preventDefault(){}});
 assert.equal($('game-test').hidden,false);
 assert.equal($('game-goal').value,'检查背包');
 $('game-skill').value='未保存';
 $('game-cancel').onclick();
 assert.equal($('game-test').hidden,true);
 assert.equal($('game-message').value,'检查背包');
 await $('game-form').onsubmit({preventDefault(){}});
 assert.equal($('game-skill').value,'技能');
 assert.equal(calls.filter(([,a])=>a.action==='run'||a.action==='save').length,0);
 await Promise.all([confirm(),confirm()]);
 assert.equal(calls.filter(([,a])=>a.action==='run').length,1);
 assert.equal($('game-message').value,'检查背包');
 assert.match($('game-error').textContent,/未确认/);
 assert.equal($('game-test').hidden,false);
 reject=false;
 $('game-goal').value='跑到主堡10级';
 $('game-mode').value='current';
 $('game-mode').onchange();
 assert.equal($('server-field').hidden,true);
 await confirm();
 assert.deepEqual({...calls.at(-1)[1]},{action:'run',confirmed:true,...config,mode:'current',server:'当前服务器',account:'current',text:'跑到主堡10级'});
 assert.equal($('game-message').value,'');
 await submit('game-form','game-message','不要使用钻石');
 assert.equal(calls.at(-1)[1].action,'run');
 assert.equal($('game-parameters').disabled,true);
 await confirm();
 assert.equal(calls.at(-1)[1].action,'append');
 await submit('game-form','game-message','现在进度怎么样');
 assert.equal(calls.at(-1)[1].action,'status');
 await $('game-new').onclick();
 assert.equal(calls.at(-1)[0],'game_stop');
 assert.equal($('game-chat').children.length,0);
 assert.ok(!calls.some(([name,args])=>name==='ui/message'||args.action==='stop'));
 await submit('game-form','game-message','停止游戏测试');
 assert.equal($('game-goal').disabled,true);
 assert.ok(!calls.some(([,args])=>args.action==='stop'));
 await confirm();
 assert.equal(calls.at(-1)[1].action,'stop');
});
test('imperative level targets require confirmation with saved defaults',async()=>{
 const config={root:'D:/Game',branch:'koa_2/master',mode:'list',server:'test',account:'new'};
 for(const text of ['跑到主堡10级','请帮我跑到主堡 １０ 级！','把主堡升至十级','帮我将指挥部升级到20级']){
  const {$,calls,submit}=mount({game_test:args=>args.action==='load'?config:{state:'running',message:'已发送'}});
  $('features').children[2].onclick();
  await settle();
  await submit('game-form','game-message',text);
  assert.equal($('game-account').value,'current');
  assert.equal($('game-goal').value,text);
  assert.ok(!calls.some(([,a])=>a.action==='run'));
  await $('game-test').onsubmit({preventDefault(){}});
  const actions=calls.filter(([name])=>!name.startsWith('plugin_'));
  assert.deepEqual(actions.map(([name,args])=>[name,args.action]),[['game_test','load'],['game_test','run']]);
  assert.equal(calls.at(-1)[1].text,text);
  await submit('game-form','game-message','查询当前任务状态');
  assert.equal(calls.at(-1)[1].action,'status');
 }
});
test('free-form goals always open local parameter controls before dispatch',async()=>{
 for(const [text,account,mode,server] of [
  ['主堡20级','current','current'],
  ['继续用刚创建的新账号升主堡','current','current'],
  ['完成新手引导并领取邮件奖励','current','current'],
  ['用新账号在 K2Master 跑到主堡10级，不要用钻石','new','list','K2Master'],
  ['测试目标：检查是否能进入主城','current','current'],
  ['新号，服务器 http://k2-master.kingsgroup.cn/api/，跑5分钟','new','custom','http://k2-master.kingsgroup.cn/api/']
 ]){
  const {$,calls,submit}=mount({game_test:()=>({root:'D:/Game',branch:'qa',game:'K2',account:'current',mode:'current'})});
  $('features').children[2].onclick();
  await settle();
  await submit('game-form','game-message',text);
  assert.equal($('game-test').hidden,false,text);
  assert.equal($('game-parameters').disabled,false);
  assert.equal($('game-account').value,account);
  assert.equal($('game-mode').value,mode);
  if(server)assert.equal($('game-server').value,server);
  assert.equal($('game-goal').value,text);
  $('game-cancel').onclick();
  assert.equal($('game-message').value,text);
  assert.deepEqual(calls.filter(([n])=>n.startsWith('game_')).map(([n,a])=>[n,a.action]),[['game_test','load']]);
 }
});

test('unsupported Skydive hands game test to player and routes replies to discussion',async()=>{
 const config={root:'D:/Game',branch:'master',mode:'current',server:'当前服务器'};
 const {$,calls,submit}=mount({game_test:args=>args.action==='load'?config:
  {config,state:'manual',reason:'unsupported',message:'请玩家操作 Unity'},game_poll:()=>({active:false,events:[]})});
 $('features').children[2].onclick();
 await settle();
 await submit('game-form','game-message','打开背包');
 await $('game-test').onsubmit({preventDefault(){}});
 assert.equal($('game-mode-chat').value,'talk');
 assert.equal($('game-engine').textContent,'玩家操作');
 await submit('game-form','game-message','我打开了背包');
 assert.equal(calls.filter(([n,a])=>n==='game_test'&&a.action==='run').length,1);
 assert.ok(calls.some(([n])=>n==='game_send'));
});

test('questions, progress reports and explicit discussion never launch level tasks',async()=>{
 for(const text of ['怎么跑到主堡10级？','跑到主堡10级要多久','跑到主堡10级后闪退','不要跑到主堡10级','跑到主堡10级']){
  const {$,calls,submit}=mount({game_poll:()=>({active:false,events:[]})});
  if(text==='跑到主堡10级')$('game-mode-chat').value='talk';
  await submit('game-form','game-message',text);
  await settle();
  assert.ok(calls.some(([name])=>name==='game_send'),text);
  assert.ok(!calls.some(([name])=>name==='game_test'),text);
 }
});
test('failed new conversation preserves game discussion and draft',async()=>{
 const {$}=mount({game_stop(){throw Error('无法结束');}});
 $('game-chat').append({textContent:'上轮'});
 $('game-message').value='草稿';
 await $('game-new').onclick();
 assert.equal($('game-message').value,'草稿');
 assert.equal($('game-chat').children.length,1);
 assert.match($('game-status').textContent,/无法结束/);
});

test('game chat streams its own responses without launching a desktop run',async()=>{
 const {$,calls,submit}=mount({
  game_poll:()=>({threadId:'game',active:false,events:[{seq:1,type:'delta',text:'先检查连接'}]})
 });
 await submit('game-form','game-message','如何测试？');
 await settle();
 assert.deepEqual(calls.map(([name])=>name).filter(name=>name.startsWith('game_')||name==='ui/message'),['game_start','game_send','game_poll']);
 assert.equal($('game-chat').children.at(-1).children[0].children[0].textContent,'先检查连接');
 assert.equal($('frontend-chat').children.length,0);
});

test('analysis accepts steering, keeps one poller, and discards old events after reset',async()=>{
 let release;
 const ui=mount({
  analysis_poll:({after})=>after===2?new Promise(resolve=>{release=resolve;}):{
   threadId:'a',active:true,events:[{seq:after+1,type:'delta',text:'回复'+after}]
  }
 });
 const {submit,$,timers,calls}=ui;
 const send=message=>submit('chat-form','message',message);
 const first=send('检查');
 await send('编辑中的草稿');
 await first;
 await settle();
 assert.equal($('message').value,'编辑中的草稿');
 assert.equal($('chat').children[0].className,'chat-user');
 await send('追加');
 await settle();
 assert.equal($('message').value,'');
 assert.equal(calls.filter(([name])=>name==='analysis_start').length,1);
 assert.deepEqual(calls.filter(([name])=>name==='analysis_send').map(([,args])=>args.text),['检查','追加']);
 assert.deepEqual($('chat').children.map(node=>node.textContent),['检查','回复0','追加','回复1']);
 assert.equal(timers.size,1);
 await ui.tick();
 await ui.tick();
 assert.equal(calls.filter(([name])=>name==='analysis_poll').length,3);
 await $('new-chat').onclick();
 release({threadId:'a',active:true,events:[{seq:3,type:'delta',text:'过期回复'}]});
 await settle();
 assert.equal($('chat').children.length,0);
 assert.equal(timers.size,0);
 assert.equal($('start-analysis').hidden,false);
});

test('frontend retains a failed draft, retries polling, pauses and leaves analysis independent',async()=>{
 let attempts=0,polls=0;
 const ui=mount({
  analysis_poll:()=>({threadId:'a',active:false,events:[]}),
  frontend_send:()=>{if(++attempts===1)throw Error('提交失败');},
  frontend_poll:()=>{
   if(++polls===1)throw Error('暂时断开');
   return {threadId:'f',active:polls===2,events:[{seq:polls-1,type:'delta',text:'回复'+polls}]};
  }
 });
 const {submit,$,timers,calls}=ui;
 await $('start-analysis').onclick();
 await submit('frontend-form','frontend-message','草稿');
 assert.equal($('frontend-message').value,'草稿');
 assert.equal($('frontend-status').textContent,'提交失败');
 assert.equal($('frontend-chat').children.length,0);
 await submit('frontend-form','frontend-message','草稿');
 await settle();
 assert.equal($('frontend-status').textContent,'暂时断开');
 assert.equal(timers.size,2);
 await ui.tick();
 assert.equal($('frontend-pause').disabled,false);
 assert.equal($('frontend-form').submitButton.disabled,true);
 await $('frontend-pause').onclick();
 await settle();
 assert.equal(calls.filter(([name])=>name==='frontend_pause').length,1);
 assert.deepEqual($('frontend-chat').children.map(node=>node.textContent),['草稿','回复2','回复3']);
 assert.equal($('frontend-form').submitButton.disabled,false);
 assert.equal(timers.size,1);
 await $('frontend-reset').onclick();
 assert.equal($('frontend-chat').children.length,0);
 assert.equal($('chat').children.length,1);
 ui.close();
 assert.equal(timers.size,0);
});

for(const [tool,form,input,log,reset] of [
 ['analysis','chat-form','message','chat','new-chat'],
 ['frontend','frontend-form','frontend-message','frontend-chat','frontend-reset']
]){
 test(tool+' refuses oversized and excess images before starting a session',async()=>{
  const ui=mount({});
  const image={name:'图.png',size:8,type:'image/png',data:'iVBORw0KGgo='};
  for(const files of [[{...image,size:limits.image_mib*1024*1024+1}],Array(limits.max_images+1).fill(image)]){
   ui.$(form).ondrop({preventDefault(){},dataTransfer:{files}});
   await settle();
   await ui.submit(form,input,'草稿');
   assert.equal(ui.$(input).value,'草稿');
   assert.ok(ui.$(input).tray.children.some(button=>button.className?.includes('attachment-error')));
   assert.ok(!ui.calls.some(([name])=>name===tool+'_start'||name===tool+'_send'));
   ui.$(input).tray.children.slice().forEach(button=>button.onclick());
  }
  ui.close();
 });

 test(tool+' drop forwards files and images, retaining them until success or reset',async()=>{
  const sent=[];
  const ui=mount({
   [tool+'_send']:args=>{
    sent.push(JSON.parse(JSON.stringify(args)));
    if(sent.length===1)throw Error('附件提交失败');
   },
   [tool+'_poll']:()=>({threadId:'s',active:false,events:[]}),
  });
  const {$,submit}=ui,field=$(input);
  const image={name:'图.png',size:8,type:'image/png',data:'iVBORw0KGgo='};
  const file={name:'记录.txt',size:3,type:'text/plain',data:'YWJj'};
  const drop=()=>$(form).ondrop({preventDefault(){},dataTransfer:{files:[image,file]}});
  drop();
  await submit(form,input,'');
  assert.equal(sent.length,0,'refuse a partial read');
  await settle();
  assert.equal(field.required,false);
  await submit(form,input,'');
  assert.equal(field.tray.children.length,2);
  assert.equal(sent[0].images[0],'data:image/png;base64,'+image.data);
  assert.deepEqual(sent[0].files,[{name:file.name,data:file.data}]);
  assert.ok(sent[0].text);
  await submit(form,input,'重试');
  await settle();
  assert.deepEqual(sent[1],{...sent[0],text:'重试'});
  const gallery=$(log).children.at(-1).children[0];
  assert.equal(gallery.children[0].children[0].src,sent[1].images[0]);
  assert.equal(field.tray.children.length,0);
  assert.equal(field.required,true);
  assert.match($(log).children.at(-1).textContent,/记录\.txt/);
  drop();
  await settle();
  await $(reset).onclick();
  assert.equal(field.tray.children.length,0);
  assert.equal(field.required,true);
  ui.close();
 });
}
