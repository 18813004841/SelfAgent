const string = {type:'string'};
const object = properties => ({type:'object', properties, required:Object.keys(properties), additionalProperties:false});
const list = items => ({type:'array',items});

const schema = object({
  title:string,
  directory:{type:'boolean'},
  blocks:list(object({
    id:string, kind:{type:'string',enum:['module','function']}, parentId:{type:['string','null']}, title:string, description:string,
    imageIds:list(string), translations:list(object({key:string,locale:string,text:string})),
    codeSnippets:list(object({title:string,language:string,code:string})),
    interfaces:list(object({name:string,request:string,response:string})),
    prefabs:list(object({name:string,usage:string})),
    configTables:list(object({name:string,fields:string,usage:string})),
    notApplicable:list({type:'string',enum:['interfaces','prefabs','translations','configTables']}),
    pending:list(string),
  })),
});

const defaultPrompt = [
  '按文档原有模块整理需求，逐项列出要开发的功能、来源和待补充项。',
  '分别判断每项功能是否需要消息接口、预制体、多语言和配置表。明确不需要的分类写入 notApplicable；需要但资料未提供的分类留空并列入 pending。仅凭缺少资料无法判断的，列入 pending 待确认。',
  '只返回符合约定结构的 JSON。模块使用 kind=module，功能使用 kind=function，parentId 指向先出现的父模块，最多三级。',
  '返回结构示例（值仅用来说明字段，不要照抄）：',
  JSON.stringify({
    title:'文档标题',directory:true,
    blocks:[{
      id:'module-id',kind:'module',parentId:null,title:'模块名称',description:'模块范围',
      interfaces:[],prefabs:[],translations:[],configTables:[],notApplicable:[],pending:[],imageIds:[],codeSnippets:[],
    },{
      id:'feature-id',kind:'function',parentId:'module-id',title:'功能名称',description:'操作、规则与验收条件',
      interfaces:[{name:'原文接口名',request:'请求字段',response:'返回字段'}],
      prefabs:[],translations:[{key:'原文键',locale:'zh-CN',text:'原文文案'}],
      configTables:[],notApplicable:['prefabs'],pending:['配置表及字段待确认'],
      imageIds:[],codeSnippets:[],
    }],
  },null,2),
].join('\n\n');

function indexImages(documents) {
  const images=new Map();
  const idsByToken=new Map();
  for(const doc of documents){
    doc.content=doc.content.replace(/<(?:img|image)(?=\s|\/?>)[^>]*>/gi,tag=>{
      const token=/\s(?:token|file[-_]token|src)\s*=\s*["']([a-zA-Z0-9_-]{1,128})["']/i.exec(tag)?.[1];
      if(!token)return tag;
      let id=idsByToken.get(token);
      if(!id){
        id='image-'+(images.size+1);
        idsByToken.set(token,id);
        images.set(id,token);
      }
      return tag+' [效果图引用 '+id+']';
    });
  }
  return images;
}

module.exports={schema,indexImages,defaultPrompt};
