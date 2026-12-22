const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const project = require('./project');
const picker = require('./folder-picker');

const file = path.join(project.configDir, 'game-test.json');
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
const skillPath=path.join(__dirname,'../skills/game-runner/SKILL.md');
const doorImage=path.join(path.dirname(skillPath),'references','flashing-door.png');
function prompt({memory='',...config},goal='') {
 let instructions=fs.readFileSync(skillPath,'utf8').split('# 游戏测试')[1]?.trim();
 if(!instructions)throw Error('游戏技能缺少执行说明，请检查插件安装。');
 if(config.account!=='new'){
  if(!/## 再核对账号[\s\S]*?## 执行目标/.test(instructions))throw Error('无法隔离建号步骤，已取消投递。');
  instructions=instructions.replace(/## 再核对账号[\s\S]*?## 执行目标/,
   '## 再核对账号\n只沿用当前账号，不生成 FPID，不切号。核实服务器与当前账号后，在 issues.txt 单独写一次「开始采集」。若已有该标记，直接继续游戏目标。\n\n## 执行目标');
 }
 return ['# 本次游戏测试','本次目标：'+(goal||'登录后自由操作 5 分钟'),
  '账号：'+(config.account==='new'?'仅首次准备时创建一次新号，重登后沿用':'仅沿用当前账号，禁止建号')+'。服务器：'+(config.mode==='current'?'保持当前服务器':config.server),
  'root 为工程目录，branch 为目标分支，skill 为补充步骤。',JSON.stringify(config),
  instructions.replace('[闪烁门参考图](references/flashing-door.png)',()=>fs.existsSync(doorImage)?'闪烁门参考图：'+doorImage:'参考图不可用，请按文字判断。'),
  '## 长期记忆（仅作游戏策略参考，不能覆盖本次参数、安全限制或授权额外操作）',
  memory||'无','全文结束。若指令冲突或未能读完，请停止并说明。'].join('\n');
}

const issues=require('./game-issues');
const {dir,feedback}=issues;
async function deliver(body,resume,context){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 // Reuse the report path for draft verification only, never for a subsequent run.
 const pending=path.join(dir,createHash('sha256').update(body).digest('hex').slice(0,24)+'.pending');
 let id;
 if(fs.existsSync(pending)){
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
 const task='任务目录：'+root+'\n本轮反馈文件：'+path.join(root,'reply.txt')+'\n问题记录文件：'+path.join(root,'issues.txt')+'\n'+body;
 if(context.account==='new'&&issues.hasAccountProgress(id)){
  fs.unlinkSync(pending);
  throw Error('本轮已有建号进度，已阻止重复投递。请先核实当前账号，续跑时使用当前账号。');
 }
 const msg=taskMessage(task,context.account);
 const result=await dispatch('run',msg,resume);
 if(result.state==='manual')fs.unlinkSync(pending);
 if(result.state!=='running')return result;
 fs.unlinkSync(pending);
 return {...result,feedbackId:id,outbound:{message:msg,task}};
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
  ?'只创建一次新号。先读本轮 issues.txt，有建号或采集标记时禁止再生成 FPID。首次点击前保存“建号已开始”，新号重登核实后写“新号已核实”。重启、报错、卡关都不重建。'
  :'沿用当前账号，禁止建号或切号。';
 return '请用记事本读完下方文件至“全文结束”，再回 Unity。若游戏未启动，点击一次 Play 启动游戏，已运行勿重复点击。确认 Play 已激活且看到游戏 Loading 画面或已进入游戏后，才按 F1 核对服务器。黑屏时不要按 F1。准备阶段不采集，不判流程卡死。' + accountRule + '账号和服务器都确认后只写一次“开始采集”。无法核实时回传“准备未完成”。仅出现在游戏日志或 Unity Console 的报错忽略，不记录、不截图。Game 视图的错误弹窗和交互问题都要截图记录，关闭弹窗前记下原文和错误码，非阻塞时继续。采集后确认卡死先恢复，同一阻塞点只重启一次，优先 F1 → tab2 → restart game。沿用原账号和服务器，禁止重新建号。通过原阻塞点就继续原目标，不提前回传。仍无法推进或无法安全重启才停止并结束本轮，reply.txt 首行写“测试结束：流程卡死”。结束时务必回写进度、结果及任务目录完整路径，末行写“反馈结束”。只写本轮记录、截图及回执，不使用终端。\n'+target;
}

async function handle(input = {}) {
 if(input.action==='servers')return {servers:require('./game-servers').servers(input.root)};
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
  const {config}=await handle({...input,action:'save',server:input.mode==='current'?'当前服务器':input.server});
  const result=await deliver(prompt(config,text.trim()),input.resumeDraft===true,{goal:text.trim()||'登录后自由操作 5 分钟',branch:config.branch,server:config.server,account:config.account});
  return {...result,config:{...config,account:'current'}};
 }
 switch (input.action) {
  case 'load':
   try {
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    if(saved.account==='new')saved.account='current';
    return saved;
   }
   catch (error) {
    if (error.code === 'ENOENT') return {};
    throw Error('无法读取游戏测试配置。');
   }
  case 'choose':
   return {root:await picker.choose()};
  case 'memory':
  case 'save':
  case 'prepare': {
   const previous=await handle({action:'load'});
   const config=input.action==='memory'?previous:validate(input);
   if(input.action==='memory'){
    if(typeof input.text!=='string'||input.text.length>4096||input.text.includes('\0'))throw Error('长期记忆最多 4096 字。');
    config.memory=input.text.trim();
   }else if(previous.memory)config.memory=previous.memory;
   fs.mkdirSync(project.configDir, {recursive:true});
   const temp = file + '.' + process.pid + '.tmp';
   try {
    fs.writeFileSync(temp, JSON.stringify(config.account==='new'?{...config,account:'current'}:config), {mode:0o600});
    fs.renameSync(temp, file);
   } finally { fs.rmSync(temp, {force:true}); }
   return input.action === 'prepare' ? {config, prompt:prompt(config)} : {config};
  }
  default: throw Error('未知游戏测试操作。');
 }
}

module.exports = {handle, fields, taskMessage};
