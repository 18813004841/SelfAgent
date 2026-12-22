const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const executable = process.env.SELFAGENT_SKYDIVE_CLI || String.raw`D:\koa_tree_2\Tools\Skydive\SendTask.exe`;
const unavailable={
 unsupported:'当前 Codex 不支持 Skydive 或无法确定唯一宿主。',
 quota:'Skydive 可用时间或额度已用尽。',
 unavailable:'Skydive 启动后未就绪。',
 missing:'本机未安装可用的 SendTask。'
};
function handoff(reason){
 if(!Object.hasOwn(unavailable,reason))return null;
 return {state:'manual',reason,message:unavailable[reason]+' 已暂停自动操作，请玩家操作 Unity 并反馈实际结果。'};
}
async function command(args,legacy=false) {
 if(!legacy&&args[0]==='status')args=['probe'];
 if(!path.isAbsolute(executable) || !fs.existsSync(executable))
  return 'missing';
 try {
  const {stdout}=await promisify(execFile)(executable,args,{windowsHide:true,timeout:15000,maxBuffer:16384});
  return stdout.trim();
 } catch(error) {
  const message=error.stderr||'';
  if(args[0]==='probe'&&message.includes('Usage: SendTask'))return command(['status'],true);
  if(['probe','status','wake'].includes(args[0])){
   if(message.includes('Skydive window hidden'))return 'hidden';
   if(message.includes('Skydive is not running'))return 'offline';
  }
  const blocked=message.match(/Skydive blocked: (unsupported|quota)/);
  if(blocked)return blocked[1];
  if(args[0]==='ensure'&&/Usage: SendTask|not running|window hidden/.test(message))return 'unavailable';
  if(/Different draft|Draft missing/.test(error.stderr||''))
   throw Error('Skydive 草稿已改变或不存在，未发送。请核对草稿后重新确认。');
  if(/Draft detected|Readback mismatch|Focus lost/.test(error.stderr||''))
   throw Error('未发送。请保留 Skydive 草稿，重新确认时会先核对内容。');
  throw Error('SendTask 未确认操作。请检查 Skydive 浮窗、焦点和草稿，勿重复投递。'+String(error.stderr||error.message).trim().slice(0,250));
 }
}

function createBridge(run=command) {
 let busy=false;
 return async function dispatch(action,body,resumeDraft=false){
  if(busy)throw Error('正在与 Skydive 通信，请稍后再试。');
  busy=true;
  try{
   if(!['status','run','append','stop'].includes(action)||(['run','append'].includes(action)&&!body?.trim()))throw Error('任务内容无效。');
   let state=await run(['status']);
   if(action==='status')return handoff(state)||(state==='offline'||state==='hidden'
    ?{state,message:'确认运行后将自动启动或唤醒 Skydive。'}:checked(state));
   if(state==='offline'&&action==='run'&&!resumeDraft)state=await run(['ensure']);
   else if(state==='hidden')state=await run(['wake']);
   if(handoff(state))return handoff(state);
   checked(state);
   if(action==='stop'){
    if(state!=='running')throw Error('当前没有运行中的任务。');
    if(await run(['stop'])!=='Skydive stopped.')throw Error('停止未确认，请检查浮窗。');
    return {state:'idle',message:'已停止当前 Skydive 任务。'};
   }
   const append=action==='append';
   if(append && state!=='running')throw Error('任务已结束，未追加。请检查状态后再决定是否运行新任务。');
   if(!append && state==='running')throw Error('Skydive 正在运行，请选择追加或等待任务结束。');
   if(resumeDraft && (append || state!=='draft'))throw Error('未找到待提交的草稿，已取消操作。请先查询当前任务状态。');
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-skydive-'));
   const file=path.join(dir,'request.txt');
   try{
    fs.writeFileSync(file,body,{flag:'wx',mode:0o600});
    if(state==='draft'&&!resumeDraft){
     if(await run(['check-file',file])!=='Matching draft')
      throw Error('Skydive 中有其他草稿，已保留，未发送。请核对目标和运行参数，或先在浮窗中处理已有草稿。');
     return {state:'draft',message:'已找到与本次任务一致的未发送草稿。确认后将直接提交原稿。'};
    }
    const output=await run([append?'append-file':resumeDraft?'submit-draft':'file',file]);
    if(handoff(output))return handoff(output);
    if(!output.includes(append?'Follow-up submitted.':'Skydive running.'))
     throw Error('未确认投递，请检查 Skydive，避免重复运行。');
    return {state:'running',message:append?'已向当前 Skydive 任务追加指令。':'已发送至 Skydive，任务正在运行。'};
   }finally{
    fs.rmSync(file,{force:true});
    fs.rmdirSync(dir);
   }
  }finally{busy=false;}
 };
}
function checked(state){
 if(!['running','idle','editing','draft'].includes(state))throw Error('无法确认 Skydive 状态，请检查浮窗。');
 return {state};
}
module.exports={createBridge,dispatch:createBridge(),probe:()=>command(['probe']),handoff};
