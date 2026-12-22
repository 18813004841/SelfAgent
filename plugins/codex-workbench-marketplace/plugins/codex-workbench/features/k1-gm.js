const text={type:'string'};
const page={term:text,offset:{type:'integer',minimum:0}};
const definitions=[
 ['status','查看连接、当前测试环境、目录版本、同步状态和可用权限。'],
 ['addresses','查看当前用户收藏的服务器地址。'],
 ['address_save','申请收藏服务器地址，收藏不会改变授权或切服。',{address:text},['address']],
 ['address_delete','申请删除当前用户的指定地址收藏。',{address:text},['address']],
 ['ask','按用户原意检索 GM 方法和背包意图。只传必要的游戏需求。',{message:text,context:text},['message']],
 ['list','按关键词和分类浏览当前目录，每页最多 30 项。',{...page,tag:text}],
 ['detail','核对方法签名、参数、可执行字段和只读原因。',{id:text},['id']],
 ['sync','申请同步当前环境 GM 目录；用 status 检查进度。'],
 ['edit','申请修改目录方法的分类和别名。',{id:text,tags:{type:'array',items:text},aliases:text},['id','tags','aliases']],
 ['prepare','按已核对的方法 ID 和服务器开放的字段申请操作。缺少参数时弹出表单，预览后等待用户授权。',{id:text,uid:text,chapter_id:text,itemId:text,count:text,level:text},['id']],
 ['bag_list','按玩家 UID 查看背包，可按名称或 ID 筛选。',{uid:text,...page},['uid']],
 ['bag_catalog','按名称、道具 ID 或内部 ID 查找完整道具表。',page],
 ['bag_refresh','申请重新同步完整道具表。'],
 ['bag_prepare','申请背包操作。先查背包或道具表。新增未持有道具需同时提供 internal 和 itemId。',{uid:text,action:{type:'string',enum:['add','subtract','delete','clear']},internal:text,itemId:text,count:text},['action','uid']]
];
const gmTools=definitions.map(([action,description,properties={},required=[]])=>({
 type:'function',name:'k1_gm_'+action,description,
 inputSchema:{type:'object',properties,required,additionalProperties:false}
}));

function sliceItems(items,{term='',offset=0}){
 const filter=String(term).toLowerCase();
 const rows=filter?items.filter(item=>[item.name,item.internal,item.itemId].some(v=>String(v).toLowerCase().includes(filter))):items;
 if(!Number.isSafeInteger(offset)||offset<0)throw Error('分页起点无效。');
 return {total:rows.length,items:rows.slice(offset,offset+30),next:offset+30<rows.length?offset+30:null};
}

const labels={uid:'玩家 ID',chapter_id:'目标章节',level:'主堡等级',count:'数量',itemId:'道具 ID',internal:'内部 ID'};
class GmTools {
 constructor(connection,agent){this.client=connection;this.agent=agent;}
 async call(name,args={}){
  const action=name.slice('k1_gm_'.length);
  const c=this.client,signal=this.agent.abort.signal,generation=c.generation;
  const api=(op,body={})=>{
   signal.throwIfAborted();
   if(generation!==c.generation)throw Error('环境已切换，请重新查询。');
   return c.invoke(op,body,signal);
  };
  const status=async()=>{
   const {version,status,total,updated}=await api('list',{statusOnly:true});
   return {version,status,total,updated};
  };
  const {id,uid,term,tag,offset}=args;
  if(action==='status'){
   if(!c.options)return {connected:false,hint:'请在顶部 K1 GM 中连接 PhpRay，密码仅在连接窗口填写。'};
   return {connected:true,environment:c.environment||'源码示例',admin:c.options.admin,
    bag:c.options.bags?.[c.environment],actions:c.environment?c.options.actions:[],categories:c.options.categories,...await status()};
  }
  if(action==='ask'){
   const {intents,params,mode}=await api('ask',{message:args.message,context:args.context||'',allowBag:true});
   return {intents,params,mode};
  }
  if(action==='list'){
   const {items,version,status}=await api('list',{term,tag});
   return {version,status,...sliceItems(items,{offset})};
  }
  if(action==='detail')return (await api('detail',{id})).item;
  if(action==='bag_list'||action==='bag_catalog'){
   const {items}=await api(action==='bag_list'?'bag/list':'bag/catalog',action==='bag_list'?{uid}:{});
   return sliceItems(items,args);
  }
  if(!c.options)throw Error('请先通过 K1 GM 连接 PhpRay。');
  if(action==='addresses')return {addresses:c.options.addresses};
  const addressAction=action==='address_save'||action==='address_delete';
  if(!addressAction&&(!c.environment||(!c.options.admin&&action!=='sync')))throw Error('请先在 K1 GM 中选择管理员已授权的测试环境。');
  if(this.busy||this.blocked===signal)throw Error('有待处理或未核实的操作，本轮不得重复提交。');
  this.busy=true;
  try{
   const confirm=async(title,description,fields=[])=>{
    signal.throwIfAborted();
    const answers=await this.agent.authorize('assistant/gm',{native:true,approval:!fields.length,
     confirm:!!fields.length,title:'K1 GM · '+title,description,fields});
    signal.throwIfAborted();
    return answers;
   };
   if(addressAction){
    const remove=action==='address_delete';
    await confirm(remove?'删除地址收藏':'收藏服务器地址',args.address);
    const result=await api(remove?'address/delete':'address',remove?{url:args.address}:{serverAddress:args.address});
    c.options.addresses=result.addresses;
    return result;
   }
   const target=c.environment+' · '+c.options.environmentUrls[c.environment];
   if(action==='sync'||action==='bag_refresh'){
    await confirm(action==='sync'?'同步 GM 目录':'刷新道具表',target);
    return await api(action==='sync'?'sync':'bag/refresh');
   }
   if(action==='edit'){
    const {version}=await status();
    const {aliases,tags}=args;
    await confirm('修改目录',target+'\n'+id+'\n分类 '+tags.join('、')+'\n别名 '+aliases);
    return await api('edit',{version,id,tags,aliases});
   }
   let plan,execute;
   if(action==='prepare'){
    const {version}=await status();
    const {item}=await api('detail',{id});
    if(item.readOnlyReason||!item.fields?.length)throw Error(item.readOnlyReason||'该方法仅供查询。');
    const missing=item.fields.filter(key=>!args[key]);
    const supplied=missing.length?await confirm('补充参数',item.title+' · 仅用于生成预览',
     missing.map(key=>({id:key,label:labels[key]||key,type:'text'}))):{};
    const values=Object.fromEntries(item.fields.map(key=>[key,args[key]||supplied[key]]));
    plan=await api('prepare',{id,version,values});
    execute=()=>api('execute',{id,version,token:plan.token});
   }else if(action==='bag_prepare'){
    const {revision}=await api('bag/list',{uid});
    const {internal,itemId,count}=args;
    plan=await api('bag/prepare',{uid,revision,action:args.action,internal,itemId,count});
    execute=()=>api('bag/execute',{token:plan.token});
   }else throw Error('未知 GM 操作');
   if(!plan.token||!plan.preview)throw Error('预览不完整，已取消。');
   await confirm('确认执行',target+'\n'+plan.preview+'\n本次预览有效期为 120 秒。');
   try{
    const {result}=await execute();
    return {preview:plan.preview,result};
   }catch(error){
    this.blocked=signal;
    throw error;
   }
  }finally{this.busy=false;}
 }
}
module.exports={GmTools,gmTools};
