const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const project = require('./project');
const picker = require('./folder-picker');

const knowledge=require('./game-knowledge');
const fields = {root:1024, branch:255, server:512, skill:4096};

function validate(input) {
 const config = {};
 for (const [key, limit] of Object.entries(fields)) {
  const value = input[key] ?? '';
  if (typeof value !== 'string' || value.length > limit || /\0/.test(value) ||
      (key !== 'skill' && /[\r\n]/.test(value))) throw Error('请检查游戏测试配置字段：' + key);
  config[key] = value.trim();
 }
 if (!config.branch || !config.server) throw Error('请填写分支和测试服务器。');
 for(const [key,choices] of Object.entries({account:['current','new'],mode:['current','list','custom']})){
  if(input[key]===undefined)continue;
  if(!choices.includes(input[key]))throw Error('无效的账号或服务器模式。');
  config[key]=input[key];
 }
 config.root = project.inspect(config.root).root;
 return config;
}

const {dispatch,probe,handoff}=require('./skydive');
let nextProbe=0;
const issues=require('./game-issues');
const {dir,feedback}=issues;
async function deliver(body,resume,context,lookup){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 // Reuse the report path for draft verification only, never for a subsequent run.
 const pending=path.join(dir,createHash('sha256').update(body).digest('hex').slice(0,24)+'.pending');
 let id;
 const existing=fs.existsSync(pending);
 if(lookup&&resume&&!existing)throw Error('原新号草稿已失效，未重新抽号。');
 if(existing){
  id=fs.readFileSync(pending,'utf8');
  if(!/^[a-f0-9]{24}$/.test(id)||!fs.existsSync(path.join(dir,id,'reply.txt'))||feedback(id).ready){
   fs.unlinkSync(pending);
   throw Error('上次草稿已失效或已有反馈。本次未发送，请先核对上次任务。');
  }
 }else{
  id=randomBytes(12).toString('hex');
  issues.create(id,context);
  fs.writeFileSync(pending,id,{flag:'wx',mode:0o600});
 }
 const root=issues.folder(id);
 if(context.account==='new'&&issues.hasAccountProgress(id)){
  fs.unlinkSync(pending);
  throw Error('本轮已有建号进度，已阻止重复投递。请先核实当前账号，续跑时使用当前账号。');
 }
 if(lookup){
  const saved=path.join(root,'candidate.json');
  const previous=existing&&fs.existsSync(saved)?JSON.parse(fs.readFileSync(saved,'utf8')):null;
  if(resume&&!previous)throw Error('未找到原候选号，已停止。');
  let candidate;
  try{candidate=await lookup(previous);}
  catch(error){
   if(!existing&&fs.existsSync(pending)&&fs.readFileSync(pending,'utf8')===id)fs.unlinkSync(pending);
   throw error;
  }
  if(!previous)fs.writeFileSync(saved,JSON.stringify(candidate),{flag:'wx',mode:0o600});
  if(issues.hasAccountProgress(id)||feedback(id).ready)throw Error('本轮已有建号进度或反馈，停止投递。');
  body='本轮 PhpRay 查重目标：'+candidate.api+'\n本轮候选 FPID：'+candidate.fpid+'\n'+body;
 }
 const task='任务目录：'+root+'\n本轮反馈文件：'+path.join(root,'reply.txt')+'\n问题记录文件：'+path.join(root,'issues.txt')+'\n'+body;
 const msg=taskMessage(task,context.account);
 const result=await dispatch('run',msg,resume);
 if(result.state==='manual')fs.unlinkSync(pending);
 if(result.state!=='running')return result;
 fs.unlinkSync(pending);
 return {...result,feedbackId:id,outbound:{message:msg,task:lookup?task.replace(/^本轮候选 FPID：\d+$/m,'本轮候选 FPID：已隐藏'):task}};
}

function taskMessage(body,account){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 // A retained draft must always point at the exact same instructions.
 const id=createHash('sha256').update(body).digest('hex').slice(0,24);
 const target=path.join(dir,id+'.txt');
 try{fs.writeFileSync(target,body,{flag:'wx',mode:0o600});}
 catch(error){
  if(error.code!=='EEXIST')throw error;
  if(fs.readFileSync(target,'utf8')!==body)throw Error('任务文件已改变，未投递。请检查插件数据目录。');
 }
 for(const name of fs.readdirSync(dir)){
  if(!/^[a-f0-9]{24}(?:\.pending|(?:\.reply)?\.txt)$/.test(name)||name===id+'.txt')continue;
  const old=path.join(dir,name);
  try{if(Date.now()-fs.statSync(old).mtimeMs>7*86400000)fs.unlinkSync(old);}catch{/* file in use */}
 }
 const accountRule=account==='new'
  ?'只创建一次新号。先读本轮 issues.txt，有建号或采集标记时禁止重复建号。首次点击前保存“建号已开始”，新号重登核实后写“新号已核实”。重启、报错、卡关都不重建。'
  :'沿用当前账号，禁止建号或切号。';
 return '请用记事本读完下方文件至“全文结束”，再回 Unity。若游戏未启动，点击一次 Play 启动游戏，已运行勿重复点击。确认 Play 已激活且看到游戏 Loading 画面或已进入游戏后，才按 F1 核对服务器。黑屏时不要按 F1。准备阶段不采集，不判流程卡死。' + accountRule + '账号和服务器都确认后只写一次“开始采集”。无法核实时回传“准备未完成”。仅出现在游戏日志或 Unity Console 的报错忽略，不记录、不截图。Game 视图的错误弹窗和交互问题都要截图记录，关闭弹窗前记下原文和错误码，非阻塞时继续。采集后确认卡死先恢复，同一阻塞点只重启一次，优先 F1 → tab2 → restart game。沿用原账号和服务器，禁止重新建号。通过原阻塞点就继续原目标，不提前回传。仍无法推进或无法安全重启才停止并结束本轮，reply.txt 首行写“测试结束：流程卡死”。结束时务必回写进度、结果及任务目录完整路径，末行写“反馈结束”。只写本轮记录、截图及回执，不使用终端。\n'+target;
}

async function handle(input = {}) {
 if(input.action==='servers'){
  const defaults=knowledge.defaults(knowledge.load(),input.root,input.branch);
  return {servers:require('./game-servers').servers(input.root),...defaults};
 }
 if(['open-report','copy-report'].includes(input.action))return issues.reportAction(input.feedbackId,input.action);
 if(input.action==='feedback'||input.action==='issue-report'){
  const data=feedback(input.feedbackId);
  if(!data.ready&&input.action==='feedback'&&Date.now()>=nextProbe){
   nextProbe=Date.now()+6000;
   const manual=handoff(await probe().catch(()=>'unknown'));
   if(manual&&['quota','unsupported'].includes(manual.reason))return {...manual,ready:false};
  }
  if(data.ready||input.action==='issue-report'){
   try{
    data.issues=issues.generate(input.feedbackId,data.report);
    if(!data.issues.started)data.report=data.report.replace(/^测试结束[：:][ \t]*流程卡死[ \t]*$/m,'准备未完成');
   }
   catch(error){data.issueError='生成问题报告失败：'+error.message;}
  }
  return data;
 }
 if(['run','append','stop','memory'].includes(input.action)&&input.confirmed!==true)
  throw Error('请先在游戏测试确认卡片中确认本次操作。');
 if(['status','stop'].includes(input.action))return dispatch(input.action);
 if(['run','append'].includes(input.action)){
  const text=input.text??'';
  if(typeof text!=='string'||text.length>12000||text.includes('\0'))throw Error('测试指令无效或过长。');
  if(input.action==='append'){
   const message=text.trim();
   const result=await dispatch('append',message);
   return {...result,outbound:{message}};
  }
  if(!input.account||!input.mode)throw Error('请在卡片中选择账号和服务器。');
  if(input.mode==='list')input={...input,server:require('./game-servers').resolveServer(input.root,input.server)};
  const state=knowledge.load();
  const config=knowledge.select(state,validate({...input,server:input.mode==='current'?'当前服务器':input.server}),input);
  const {body,loaded}=knowledge.compose(config,text.trim(),state);
  const lookup=config.game!=='K2'&&config.account==='new'
   ?previous=>require('./game-fpid').choose(config,input.allowHttp,previous):null;
  if(lookup)loaded.push('PhpRay 单号查重');
  knowledge.bind(state,config);
  const result=await deliver(body,input.resumeDraft===true,{goal:text.trim()||'登录后自由操作 5 分钟',branch:config.branch,server:config.server,account:config.account,game:config.game,loaded},lookup);
  return {...result,config:knowledge.current(state),loaded};
 }
 switch (input.action) {
  case 'load':return knowledge.current(knowledge.load());
  case 'choose':return {root:await picker.choose()};
  case 'memory':return knowledge.remember(knowledge.load(),input);
  case 'save':
  case 'prepare': {
   const state=knowledge.load();
   const config=knowledge.select(state,validate(input),input);
   const task=input.action==='prepare'?knowledge.compose(config,input.text||'',state):null;
   knowledge.bind(state,config);
   return task?{config,prompt:task.body,loaded:task.loaded}:{config};
  }
  default: throw Error('未知游戏测试操作。');
 }
}

module.exports = {handle, fields, taskMessage};
