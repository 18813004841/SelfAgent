const fs=require('node:fs');
const path=require('node:path');
const games=['K2','K1','Legion'];
const labels={K2:'K2',K1:'K1',Legion:'军团'};
const key=root=>path.normalize(root).toLowerCase();
function bindingKey(root){
 try{return key(fs.realpathSync.native(root));}catch{return key(root);}
}
const names={K2:'Bone War',K1:'King of Avalon',Legion:'Last Fiefdom'};
function fromSettings(settings){
 const name=settings.match(/^[ \t]*productName:[ \t]*([^\r\n]+)/m)?.[1].trim();
 return games.find(id=>names[id]===name)||'';
}
// A linked worktree has its own HEAD. Only read small local metadata files.
function metadata(file){
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.size>8192)return '';
 return fs.readFileSync(file,'utf8').trim();
}
function currentBranch(root){
 if(typeof root!=='string'||!path.isAbsolute(root))return '';
 try{
  const dir=fs.realpathSync.native(root);
  let git=path.join(dir,'.git');
  if(!fs.lstatSync(git).isDirectory()){
   const target=metadata(git).match(/^gitdir: ([^\r\n]+)$/)?.[1];
   if(!target||/^[\\/]{2}/.test(target))return '';
   const linked=path.resolve(dir,target);
   if(key(fs.realpathSync.native(path.resolve(linked,metadata(path.join(linked,'gitdir')))))!==key(git))return '';
   git=linked;
  }
  const ref=metadata(path.join(git,'HEAD')).match(/^ref: refs\/heads\/([^\s\x00-\x1f\x7f]{1,255})$/);
  return ref?.[1]||'';
 }catch{return '';}
}
function product(root=''){
 if(path.isAbsolute(root)){
  try{root=fs.realpathSync.native(root);}catch{return '';}
  for(const base of ['Game','']){
   const target=path.join(root,base,'ProjectSettings','ProjectSettings.asset');
   try{
    if(key(fs.realpathSync.native(target))!==key(target)||!fs.lstatSync(target).isFile()||fs.statSync(target).size>2097152)continue;
    const id=fromSettings(fs.readFileSync(target,'utf8'));
    if(id)return id;
   }catch{/* Directory may still be incomplete while typing. */}
  }
 }
 return '';
}
function identify(root='',branch='',bindings={}){
 if(typeof root!=='string'||!root)return '';
 const name=product(root);
 if(name)return name;
 const bound=bindings[bindingKey(root)];
 if(games.includes(bound))return bound;
 const hint=value=>{
  if(/(?:^|[\\/_.-])(legion|军团)(?:$|[\\/_.-])/i.test(value))return 'Legion';
  if(/(?:^|[\\/_.-])(k2|koa_tree_2|koa_2)(?:$|[\\/_.-])/i.test(value))return 'K2';
  if(/(?:^|[\\/_.-])(k1|koa-client-code|koa_1)(?:$|[\\/_.-])/i.test(value))return 'K1';
  return '';
 };
 return hint(root)||hint(branch);
}
function describe(root,bindings={},fallback=''){
 const branch=currentBranch(root);
 return {game:identify(root,branch||fallback,bindings),branch};
}
module.exports={games,labels,key,bindingKey,product,fromSettings,currentBranch,identify,describe};
