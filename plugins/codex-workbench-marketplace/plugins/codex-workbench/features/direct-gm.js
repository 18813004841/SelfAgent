const {spawn}=require('node:child_process');
const readline=require('node:readline');
const path=require('node:path');
const {configDir}=require('./project');

class DirectGM {
 constructor(dataDir=path.join(configDir,'k1-gm')){
  this.dataDir=dataDir;
  this.generation=0;
  this.sequence=0;
  this.pending=new Map();
  this.close();
 }
 close(reason='已断开 PhpRay'){
  const child=this.child;
  this.child=null;
  this.options=null;
  this.environment='';
  this.generation++;
  for(const p of this.pending.values())p.reject(Error(reason));
  this.pending.clear();
  child?.kill();
 }
 start(){
  const child=this.child=spawn('python',['-I','-B','-X','utf8','-u',path.join(__dirname,'k1','bridge.py')],{
   env:{...process.env,SELFAGENT_GM_DATA:this.dataDir},stdio:['pipe','pipe','ignore'],windowsHide:true
  });
  const failed=()=>{if(child===this.child)this.close('K1 GM 进程不可用，请检查 Python 3 和插件安装。');};
  child.once('error',failed);
  child.once('exit',failed);
  child.stdin.on('error',failed);
  readline.createInterface({input:child.stdout}).on('line',line=>{
   if(child!==this.child)return;
   try{
    const {id,error,result}=JSON.parse(line),p=this.pending.get(id);
    if(error)p?.reject(Error(error));else p?.resolve(result);
   }catch{failed();}
  });
 }
 async request(op,body,signal){
  signal?.throwIfAborted();
  if(!this.child)throw Error('请先连接 PhpRay。');
  const id=++this.sequence,writing=op.endsWith('execute');
  let timer;
  const cancel=()=>this.close('K1 GM 请求已取消或超时，连接已关闭。');
  try{
   return await new Promise((resolve,reject)=>{
    timer=setTimeout(cancel,op==='connect'?15000:op.startsWith('bag/')?150000:75000);
    signal?.addEventListener('abort',cancel,{once:true});
    this.pending.set(id,{resolve,reject});
    this.child.stdin.write(JSON.stringify({id,op,body})+'\n');
   });
  }catch(error){
   if(writing)throw Error('GM 执行结果未知，请先核对游戏状态，勿重复提交。'+error.message);
   throw error;
  }finally{
   clearTimeout(timer);
   this.pending.delete(id);
   signal?.removeEventListener('abort',cancel);
  }
 }
 state(){
  const opts=this.options;
  return {origin:opts?.environmentUrls?.PhpRay||'',connected:!!opts,environment:this.environment,
   environments:Object.entries(opts?.environmentUrls||{}).map(([name,url])=>({name,url})),
   admin:!!opts?.admin,actions:opts?.actions||[],bag:opts?.bags?.[this.environment]||''};
 }
 async configure({action,url,username,password,allowHttp,environment}){
  if(this.configuring)throw Error('正在处理 PhpRay 连接。');
  this.configuring=true;
  try{
   if(action==='login'||action==='offline'){
    if(this.options)throw Error('请先断开当前连接。');
    this.start();
    try{
     this.options=await this.request('connect',action==='offline'?{offline:true}:{url,username,password,allowHttp});
     this.environment=Object.keys(this.options.environmentUrls)[0]||'';
     this.generation++;
    }catch(error){this.close();throw error;}
   }else if(action==='sync'){
    if(!this.environment)throw Error('请先连接 PhpRay。');
    await this.request('sync',{environment:this.environment,targetUrl:this.options.environmentUrls[this.environment]});
   }else if(action==='logout')this.close();
   else if(action==='select'){
    if(!this.options||typeof environment!=='string'||(environment&&!Object.hasOwn(this.options.environmentUrls,environment)))
     throw Error('请重新选择已授权的环境。');
    this.environment=environment;
    this.generation++;
   }else if(action!=='state')throw Error('未知连接操作。');
   const state=this.state();
   if(this.environment){
    const {status,total}=await this.request('list',{statusOnly:true,environment:this.environment,targetUrl:state.origin});
    state.catalog={status,total};
   }
   return state;
  }finally{this.configuring=false;}
 }
 async invoke(op,params,signal){
  if(!this.options||this.configuring)throw Error('请在 K1 GM 面板连接 PhpRay，或选择只读示例。');
  const environment=this.environment,generation=this.generation;
  if(!environment&&!['list','ask','detail','address','address/delete'].includes(op))
   throw Error('源码示例仅供查询，请选择已授权的测试环境。');
  const result=await this.request(op,{...params,environment,targetUrl:this.options.environmentUrls[environment]},signal);
  if(generation!==this.generation)throw Error('环境已切换，请重新查询。');
  return result;
 }
}
module.exports={DirectGM};
