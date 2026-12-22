const fs=require('node:fs');
const path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {inspectUnity}=require('./assistant-unity');

function live(root){
 try{
  const {process_id:pid}=JSON.parse(fs.readFileSync(path.join(root,'Game/Library/EditorInstance.json'),'utf8'));
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  process.kill(pid,0);
  return true;
 }catch{return false;}
}
async function health(session,{probe=require('./skydive').probe,run=exec}={}){
 let project,root;
 try{
  root=(session.agent?.unity?.selected||session.agent?.project||require('./project').load())?.root;
  if(root)project=inspectUnity(root);
 }catch{}
 const editor=project&&live(root);
 const need='请绑定包含 Game/Assets 的工程';
 const wait='等待 Unity 打开工程并完成编译';
 const check=file=>run(file,['--version'],{timeout:3000,windowsHide:true}).then(()=>true,()=>false);
 const [sky,gm,rg,python]=await Promise.all([
  probe().then(state=>({offline:'确认运行后自动启动',hidden:'确认运行后唤醒',unsupported:'当前版本不支持，请玩家操作',missing:'缺少 SendTask，请玩家操作',quota:'额度用尽，请玩家操作',idle:'空闲，可投递',running:'任务运行中',editing:'请检查输入框',draft:'已有草稿，请先核对'}[state]||'状态未知'),
   e=>/not running/.test(e.message)?'请从侧栏启动 Skydive':/hidden/.test(e.message)?'请显示浮窗':/找不到/.test(e.message)?'请配置 SendTask.exe':'请检查浮窗和 SendTask 连接'),
  session.gm?.options?(session.gm.environment?'PhpRay 已连接 · '+session.gm.state().origin:'源码示例（只读）'):'请在 K1 GM 连接 PhpRay',check('rg'),check('python')
 ]);
 const runtime=!python?'请检查 Python':!editor?wait:'';
 return {root,items:[
  ['源码读取',project?'工程已识别':need],['源码搜索',!project?need:rg?'rg 可用':'请安装 ripgrep'],
  ['Unity 堆栈',!project?need:!project.trace?'缺少堆栈工具':runtime||'已检测到进程，调试连接待验证'],
  ['Profiler',!project?need:!project.profiler||!project.bridge?'缺少采样脚本或编辑器桥接':runtime||'已检测到进程，Record 待验证'],
  ['网络监听',!project?need:!project.network?'未安装 K1 网络监听':runtime||'需在 Play 中开始监听'],
  ['Skydive',sky],['DM / K1 GM',python?gm:'请检查 Python']
 ]};
}
module.exports={health};
