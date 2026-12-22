const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),readline=require('node:readline');
const update=require('../features/update');
const limits=require('../features/chat-attachment-limits.json');
// Opt in only. Uses the signed-in CLI, including the locally saved test context.
test('live game discussion through plugin MCP', {skip:process.env.SELFAGENT_GAME_LIVE!=='1',timeout:120000},async t=>{
 const child=spawn(process.execPath,['server.js'],{cwd:path.resolve(__dirname,'..'),stdio:['pipe','pipe','inherit']});
 t.after(()=>child.stdin.end());
 const lines=readline.createInterface({input:child.stdout})[Symbol.asyncIterator]();
 let id=0;
 async function call(name,args={}){
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args}})+'\n');
  const {result,error}=JSON.parse((await lines.next()).value);
  assert.ifError(error);
  assert.ok(!result.isError,result.content[0].text);
  return JSON.parse(result.content[0].text);
 }
 await call('game_start');
 try{
  await call('game_send',{text:'这是一条只读连接检查，请只回复：测试连接成功'});
  let poll;
  do{
   await new Promise(resolve=>setTimeout(resolve,500));
   poll=await call('game_poll');
  }while(poll.active);
  assert.equal(poll.events.at(-1)?.text,'本轮completed',JSON.stringify(poll.events));
  assert.match(poll.events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/测试连接成功/);
 }finally{await call('game_stop');}
});
test('version check and installation use the registered source',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-plugin-'));try{const dir=path.join(root,'plugins','codex-workbench','.codex-plugin');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'plugin.json'),JSON.stringify({version:'1.2.0'}));const calls=[];const run=async args=>{calls.push(args);if(args[1]==='list')return JSON.stringify({installed:[]});if(args[1]==='add')return JSON.stringify({version:'1.2.0'});return JSON.stringify({marketplaces:[{name:'selfagent-workbench',root}]});};assert.deepEqual(await update.check('1.0.0',run),{current:'1.0.0',latest:'1.2.0',available:true});assert.equal((await update.install('1.0.0',run)).version,'1.2.0');assert.deepEqual(calls.at(-1),['plugin','add','codex-workbench@selfagent-workbench','--json']);const installed=async args=>{assert.notEqual(args[1],'add');return args[1]==='list'?JSON.stringify({installed:[{pluginId:'codex-workbench@selfagent-workbench',enabled:true,version:'1.2.0'}]}):run(args);};assert.equal((await update.install('1.0.0',installed)).version,'1.2.0');await assert.rejects(update.install('1.2.0',run),/没有可安装/);await assert.rejects(update.check('1.0.0',async()=>'{"marketplaces":[]}'),/未配置/);assert.throws(()=>update.compare('bad','1.0.0'),/版本号/);}finally{fs.rmSync(root,{recursive:true,force:true});}});
test('MCP exposes standalone home and version without workbench tools',async()=>{const child=spawn(process.execPath,['server.js'],{cwd:path.resolve(__dirname,'..'),stdio:['pipe','pipe','pipe']});const lines=readline.createInterface({input:child.stdout})[Symbol.asyncIterator]();let id=0;async function rpc(method,params={}){child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');return JSON.parse((await lines.next()).value);}try{
 const tools=(await rpc('tools/list')).result.tools;
 for(const name of ['analysis_send','frontend_send','assistant_send']){
  const schema=tools.find(tool=>tool.name===name).inputSchema;
  assert.equal(schema.properties.images.items.type,'string');
  assert.equal(schema.properties.images.maxItems,limits.max_images);
  assert.equal(schema.properties.images.items.maxLength,'data:image/jpeg;base64,'.length+4*Math.ceil(limits.image_mib*1024*1024/3));
  assert.equal(schema.properties.files.maxItems,limits.max_files);
  assert.equal(schema.properties.files.items.properties.data.maxLength,4*Math.ceil(Math.min(limits.total_mib*1024*1024,limits.max_text_chars*4+3)/3));
  assert.deepEqual(schema.properties.files.items.required,['name','data']);
 }
 const list=tools.map(x=>x.name);assert.deepEqual(list,['open_workbench','plugin_info','plugin_check_updates','plugin_install_update','plugin_restart','analysis_project','analysis_choose_project','analysis_start','analysis_send','analysis_poll','analysis_stop','analysis_pause','analysis_respond','frontend_start','frontend_send','frontend_poll','frontend_stop','frontend_pause','frontend_respond','frontend_document','frontend_document_auth','frontend_settings','frontend_open_skill_folder','frontend_document_image','frontend_project','game_start','game_send','game_poll','game_stop','game_pause','game_respond','assistant_start','assistant_send','assistant_poll','assistant_stop','assistant_pause','assistant_respond','assistant_gm','assistant_health','game_test']);assert.equal((await rpc('tools/call',{name:'game_test',arguments:{action:'prepare',root:'relative',branch:'main',server:'test'}})).result.isError,true);const info=(await rpc('tools/call',{name:'plugin_info'})).result;assert.equal(JSON.parse(info.content[0].text).version,require('../.codex-plugin/plugin.json').version);const resource=(await rpc('resources/read',{uri:'ui://selfagent/home'})).result.contents[0].text;assert.match(resource,/功能中心/);assert.match(resource,/超级助手/);
 assert.deepEqual(JSON.parse((await rpc('tools/call',{name:'assistant_poll'})).result.content[0].text).events,[]);
 assert.equal((await rpc('tools/call',{name:'assistant_send',arguments:{text:'hello'}})).result.isError,true);assert.match(resource,/分析状态/);assert.match(resource,/前端开发助手/);assert.match(resource,/需求拆解/);assert.match(resource,/任务说明/);assert.match(resource,/绑定 Skill/);assert.deepEqual(JSON.parse((await rpc('tools/call',{name:'frontend_poll'})).result.content[0].text).events,[]);assert.ok(tools.find(t=>t.name==='assistant_gm')._meta.ui.visibility.includes('app'));assert.match(resource,/K1 GM/);assert.doesNotMatch(resource,/登录/);
 const gm=JSON.parse((await rpc('tools/call',{name:'assistant_gm',arguments:{action:'state'}})).result.content[0].text);
 assert.equal(gm.connected,false);
 assert.equal(gm.cookie,undefined);}finally{child.kill();}});
