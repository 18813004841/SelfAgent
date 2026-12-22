const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const executable = process.env.SELFAGENT_SKYDIVE_CLI || String.raw`D:\koa_tree_2\Tools\Skydive\SendTask.exe`;
async function command(args,wake=true) {
 if(!path.isAbsolute(executable) || !fs.existsSync(executable))
  throw Error('找不到 SendTask.exe，请先构建游戏工具或配置 SELFAGENT_SKYDIVE_CLI。');
 try {
  const {stdout}=await promisify(execFile)(executable,args,{windowsHide:true,timeout:15000,maxBuffer:16384});
  return stdout.trim();
 } catch(error) {
  if(wake&&args[0]==='status'&&error.stderr?.includes('Skydive window hidden'))
   return command(['wake']);
  if(/Different draft|Draft missing/.test(error.stderr||''))
   throw Error('Skydive 草稿已改变或不存在，未发送。请核对草稿后重新确认。');
  if(/Draft detected|Readback mismatch|Focus lost/.test(error.stderr||''))
   throw Error('未发送。请保留 Skydive 草稿，重新确认时会先核对内容。');
  throw Error('SendTask 未确认操作。请检查 Skydive 浮窗、焦点和草稿，勿重复投递。'+String(error.stderr||error.message).trim().slice(0,250));
 }
}

function createBridge(run=command) {
 let busy=false;
 async function status(){
  const state=await run(['status']);
  if(!['running','idle','editing','draft'].includes(state))throw Error('无法确认 Skydive 状态，请检查浮窗。');
  return state;
 }
 return async function dispatch(action,body,resumeDraft=false){
  if(busy)throw Error('正在与 Skydive 通信，请稍后再试。');
  busy=true;
  try{
   const state=await status();
   if(action==='status')return {state};
   if(action==='stop'){
    if(state!=='running')throw Error('当前没有运行中的任务。');
    if(await run(['stop'])!=='Skydive stopped.')throw Error('停止未确认，请检查浮窗。');
    return {state:'idle',message:'已停止当前 Skydive 任务。'};
   }
   if(!['run','append'].includes(action)||!body?.trim())throw Error('任务内容无效。');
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
module.exports={createBridge,dispatch:createBridge(),probe:()=>command(['status'],false)};
