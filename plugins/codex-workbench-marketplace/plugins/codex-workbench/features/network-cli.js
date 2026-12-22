const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const types=['HttpRequest','HttpLoader','RtmServer','Watcher'];
const after={type:'integer',minimum:0};
const networkTools=[
 ['status','检查当前工程是否有网络监听工具，查询本会话监听状态、已保存与丢弃数量。'],
 ['start','在 Play 运行后、复现操作前申请限时只读监听。需用户确认范围，返回 watching 后再操作。',{
  type:{type:'string',enum:types},filter:{type:'string',maxLength:100},
  seconds:{type:'integer',minimum:1,maximum:300},limit:{type:'integer',minimum:1,maximum:1000},
  fields:{type:'boolean'},stack:{type:'boolean'}}],
 ['stop','结束当前会话监听并刷新剩余记录，仍可查询。'],
 ['list','按序号分页查看本次消息摘要，after 填上页最后的 seq。',{after}],
 ['search','从已脱敏记录中搜索协议、字段或发送方法。',{term:{type:'string',minLength:1,maxLength:100},after},['term']],
 ['detail','按 seq 查看单条记录，字段和堆栈仅在授权采集后可用。',{seq:{type:'integer',minimum:1}},['seq']],
 ['summary','按类型和协议统计次数与客户端处理耗时，最多 50 组。不是网络往返时间。']
].map(([op,description,properties={},required=[]])=>({name:'network_'+op,type:'function',description,
 inputSchema:{type:'object',properties,required,additionalProperties:false}}));

function invoke(root,id,op,args={}){
 const file=path.join(root,'Game/Tools/UnityTracepoint/network_watch.py');
 return new Promise((resolve,reject)=>{
  const child=spawn('python',['-I','-B','-X','utf8',file],{windowsHide:true,timeout:12000,stdio:['pipe','pipe','ignore']});
  let result='';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',part=>{result+=part;if(result.length>131072)child.kill();});
  child.on('error',reject);
  child.stdin.on('error',reject);
  child.once('close',code=>{
   try{
    const data=JSON.parse(result);
    if(code||data.error)reject(Error(data.error||'监听调用失败'));
    else resolve(data);
   }catch{reject(Error('网络监听脚本无响应，请检查 Python 和工程版本。'));}
  });
  child.stdin.end(JSON.stringify({op,id,args}));
 });
}

function parameters(v){
 const type=v.type==='全部'?'':v.type,seconds=Number(v.seconds),limit=Number(v.limit);
 const filter=(v.filter||'').trim();
 if(!Number.isInteger(seconds)||seconds<1||seconds>300||!Number.isInteger(limit)||limit<1||limit>1000||
    !['',...types].includes(type)||filter.length>100)throw Error('请核对消息类型、协议、时长和条数。');
 return {type,seconds,limit,filter,fields:v.fields===true,stack:v.stack===true};
}

class NetworkWatch{
 constructor(agent,run=invoke){this.agent=agent;this.run=run;}
 async call(project,name,args={},signal){
  const op=name.slice(8),root=project.root;
  if(op==='status'&&!this.id)return {installed:!!project.network,status:'idle',
   editorInstance:fs.existsSync(path.join(root,'Game/Library/EditorInstance.json'))};
  if(!project.network)throw Error('当前工程没有 NetworkWatchBridge.cs 或 network_watch.py。');
  if(op!=='start'){
   if(!this.id)throw Error('本会话尚未开始监听。');
   const result=await this.run(root,this.id,op,args);
   if(result.status&&result.status!=='watching')this.active=false;
   return result;
  }
  if(this.starting)throw Error('正在启动监听。');
  this.starting=true;
  try{
   if(this.active&&(await this.run(root,this.id,'status')).status==='watching')throw Error('请先停止当前监听。');
   const params=await this.agent.authorize('assistant/network',{native:true,confirm:true,title:'网络消息监听',
    description:root+' · 只读采集。默认仅摘要，脱敏字段只保留结构和部分数值。结果缓存在本工程 Library，24 小时后下次启动时清理。',
    fields:[
     {id:'type',type:'select',label:'消息类型',options:['全部',...types],default:args.type||'全部'},
     {id:'filter',type:'text',label:'协议包含',required:false,default:args.filter||'',placeholder:'留空监听全部'},
     {id:'seconds',type:'number',label:'时长（秒）',min:1,max:300,default:args.seconds??60},
     {id:'limit',type:'number',label:'最大条数',min:1,max:1000,default:args.limit??500},
     {id:'fields',type:'boolean',label:'脱敏字段',required:false,default:args.fields===true},
     {id:'stack',type:'boolean',label:'发送方法栈',required:false,default:args.stack===true}
    ]},parameters);
   signal.throwIfAborted();
   const id=randomBytes(16).toString('hex');
   const cancel=()=>{if(this.id===id&&this.active)this.run(root,id,'stop').catch(()=>{});};
   this.id=id;
   this.active=true;
   signal.addEventListener('abort',cancel,{once:true});
   try{
    const result=await this.run(root,id,'start',params);
    signal.throwIfAborted();
    this.active=result.status==='watching';
    return result;
   }catch(error){cancel();this.active=false;throw error;}
  }finally{this.starting=false;}
 }
}
module.exports={networkTools,NetworkWatch};
