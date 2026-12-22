const fs=require('node:fs');
const path=require('node:path');
const menu='Game/Assets/_Script/Debugs/DebugMenu.cs';
const constants='Game/Assets/_Script/Network/ServerConst.cs';

// Read only these two source files. Never evaluate project code.
function read(root,file){
 const name=path.join(root,file);
 if(path.relative(root,fs.realpathSync.native(name))!==path.normalize(file))throw Error('工程配置路径重定向');
 const stat=fs.statSync(name);
 if(!stat.isFile()||stat.size>2097152)throw Error('无效配置文件');
 return fs.readFileSync(name,'utf8').replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
  token=>token.startsWith('"')?token:' ');
}
function servers(input){
 if(!input||!path.isAbsolute(input))return [];
 try{
  const root=fs.realpathSync.native(input);
  const body=read(root,menu).match(/_serverURLs\s*=\s*new\s+List\b([\s\S]*?)return\s+_serverURLs\s*;/)?.[1];
  if(!body||/^\s*#(?:if|else)/m.test(body))return [];
  const urls=new Map();
  for(const [,key,url] of read(root,constants).matchAll(/\bconst\s+string\s+(\w+)\s*=\s*"([^"\r\n]+)"\s*;/g))
   urls.set(key,urls.has(key)?null:url);
  const rows=[];
  const add=/_serverURLs\s*\.\s*Add\s*\(\s*new\s+KeyValuePair\s*<\s*string\s*,\s*string\s*>\s*\(\s*"([^"\r\n]+)"\s*,\s*(?:"([^"\r\n]*)"|ServerConst\.(\w+)|(NetApi\.ServerUrl))\s*\)\s*\)\s*;/g;
  for(const [,name,literal,key,current] of body.matchAll(add)){
   if(name==='Custom')continue;
   const url=literal??urls.get(key);
   if(current&&name==='Default')rows.push({name,url:'',label:'Default · 运行时地址'});
   else if(url&&/^https?:\/\/[a-z0-9.-]+(?::\d+)?\/[\w./-]*$/i.test(url))
    rows.push({name,url,label:name+' · '+url});
  }
  return rows.filter(row=>rows.filter(other=>other.name===row.name).length===1);
 }catch{return [];}
}
function resolveServer(root,choice){
 const rows=servers(root);
 const row=rows.find(x=>x.label===choice||x.name===choice);
 if(row)return row.label;
 if(rows.length||choice?.includes(' · '))throw Error('F1 服务器配置已变化，请重新选择工程和服务器。');
 return choice;
}
module.exports={servers,resolveServer,menu,constants};
