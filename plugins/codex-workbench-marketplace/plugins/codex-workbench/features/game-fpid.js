const {DirectGM}=require('./direct-gm');
const servers=require('./game-servers');
const localPolicy=require('node:path').join(require('./project').configDir,'test-fpid-policy.json');

async function choose(config,allowHttp,previous){
 const target=await servers.accountTarget(config);
 const {api,url,username,password}=target;
 if(previous&&previous.api!==api)throw Error('目标服已变化，不能沿用原草稿。');
 if(url.startsWith('http:')&&allowHttp!==true)throw Error('请先确认本次可信内网 HTTP 查重。');
 if(!process.env.SELFAGENT_K1_POLICY&&!require('node:fs').existsSync(localPolicy))
  throw Error('请在插件配置目录的 test-fpid-policy.json 或 SELFAGENT_K1_POLICY 中配置查重授权。');
 const gm=new DirectGM(undefined,localPolicy);
 try{
  await gm.configure({action:'login',url,username,password,allowHttp});
  const result=await gm.invoke('game/fpid',{game:config.game,previous:previous?.fpid});
  if(typeof result?.fpid!=='string'||!/^[1-9]\d{0,17}$/.test(result.fpid)||previous&&result.fpid!==previous.fpid)
   throw Error('查重结果无法核实，已取消投递。');
  if((await servers.accountTarget(config)).api!==api)throw Error('查重期间目标服已变化，已停止。');
  return {api,fpid:result.fpid};
 }finally{gm.close();}
}
module.exports={choose};
