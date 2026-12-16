const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const limits=require('../features/chat-attachment-limits.json');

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
   setAttribute(){},addEventListener(){},focus(){},classList:{remove(){},toggle(){}},
   before(tray,pick,picker){Object.assign(this,{tray,pick,picker});},
   append(...nodes){this.children.push(...nodes);},
   replaceChildren(...nodes){this.children=nodes;},
   querySelector(selector){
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
 const document={getElementById:$,createElement:element,createTextNode:text=>({textContent:text})};
 vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{
  document,window,performance,setTimeout,clearTimeout,FileReader,atob,TextDecoder
 });
 return {
  $,calls,timers,
  submit:(form,input,value)=>{
   $(input).value=value;
   return $(form).onsubmit({preventDefault(){}});
  },
  tick:async()=>{for(const [fn,ms] of [...timers])if(ms===1000)void fn();await settle();},
  close:()=>emit('pagehide',{persisted:false})
 };
}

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
