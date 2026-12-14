const fs = require('node:fs');
const path = require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execute=promisify(execFile);
const {configDir} = require('./project');

function explorerPath(input) {
  if(/^\\\\\?\\UNC\\/i.test(input))return '\\\\'+input.slice(8);
  if(/^\\\\\?\\[a-z]:\\/i.test(input))return input.slice(4);
  return input;
}

const skillDir=explorerPath(path.join(__dirname,'..','skills'));
const bundled={
  document:'frontend-document-analysis',
  tests:'frontend-test-cases',
};
const installedSkill=name=>path.join(skillDir,name,'SKILL.md');
const bundledPaths=new Map(Object.values(bundled).map(name=>['builtin:'+name,installedSkill(name)]));
const defaults = [
  {id:'document', name:'文档解读', skills:[installedSkill(bundled.document)]},
  {id:'tests', name:'测试用例', skills:[installedSkill(bundled.tests)]},
  {id:'development', name:'功能开发', skills:[]},
];
const configFile = path.join(configDir, 'frontend-areas.json');

function validate(areas) {
  if (!Array.isArray(areas) || areas.length > 30) throw Error('最多配置 30 个功能区。');
  const ids = new Set();
  const result = areas.map(area => {
    const {id,name,skills,prompt=''} = area ?? {};
    if(typeof prompt!=='string'||prompt.length>60000)throw Error('功能提示词不能超过 60000 个字符。');
    if (typeof id !== 'string' || !/^(document|tests|development|custom-[a-z0-9-]{1,64})$/.test(id) || ids.has(id)) {
      throw Error('功能区标识无效或重复。');
    }
    ids.add(id);
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw Error('请输入 1 至 40 个字符的功能区名称。');
    if (!Array.isArray(skills) || skills.length > 11 || skills.some(p => typeof p !== 'string' || p.length > 1024 || !path.isAbsolute(p.trim()) || p.includes('\0'))) {
      throw Error('每个功能区最多配置 11 个 Skill，请填写 Skill 目录或 SKILL.md 的绝对路径。');
    }
    return {id,name:id==='document'?'文档解读':name.trim(),prompt,skills:[...new Set(skills.map(p=>p.trim()))]};
  });
  if (!ids.has('document')) throw Error('文档解读功能区不能删除。');
  return result;
}

function load() {
  let raw;
  try { raw=fs.readFileSync(configFile,'utf8'); }
  catch(error) {
    if(error.code==='ENOENT')return validate(structuredClone(defaults));
    throw Error('无法读取前端功能区设置。');
  }
  const config=JSON.parse(raw);
  const stored=Array.isArray(config)?config:config.areas;
  const areas=validate(stored.map(area=>({...area,skills:area.skills.map(entry=>bundledPaths.get(entry)||entry)})));
  if(config.defaultsVersion===1)return areas;
  return areas.map(area=>{
    const preset=defaults.find(item=>item.id===area.id)?.skills[0];
    if(!preset||area.skills.includes(preset)||area.skills.length>=11)return area;
    return {...area,skills:[preset,...area.skills.filter(entry=>entry!==path.dirname(preset))]};
  });
}

function save(areas) {
  const result=validate(areas);
  fs.mkdirSync(configDir,{recursive:true});
  const temporary=configFile+'.'+process.pid+'.tmp';
  try {
    const stored=result.map(area=>({...area,skills:area.skills.map(entry=>{
      const [key]=[...bundledPaths].find(([,file])=>entry===file||entry===path.dirname(file))||[];
      return key||entry;
    })}));
    fs.writeFileSync(temporary,JSON.stringify({defaultsVersion:1,areas:stored},null,2),{mode:0o600});
    fs.renameSync(temporary,configFile);
  } finally { fs.rmSync(temporary,{force:true}); }
  return result;
}

function withSkills(id, prompt, areas = load(), alreadyIncluded) {
  const area=areas.find(entry=>entry.id===id);
  if(!area)throw Error('该功能区已删除，请刷新设置。');
  let bytes=0;
  const skills=area.skills.map((entry,index)=>{
    try {
      const file=fs.statSync(entry).isDirectory()?path.join(entry,'SKILL.md'):entry;
      const actual=fs.realpathSync(file);
      if(alreadyIncluded&&actual===alreadyIncluded)return null;
      const stat=fs.statSync(actual);
      if(!stat.isFile()||path.basename(actual).toUpperCase()!=='SKILL.MD')throw Error();
      bytes+=stat.size;
      if(bytes>120000)throw Error('too-large');
      const content=fs.readFileSync(actual,'utf8');
      if(!content.trim())throw Error();
      return {path:actual,content};
    } catch(error) {
      if(error.message==='too-large')throw Error('该功能区的 Skill 总大小超过 120 KB。');
      throw Error(`无法读取「${area.name}」的第 ${index+1} 个 Skill，请在设置中检查 SKILL.md 路径。`);
    }
  }).filter(Boolean);
  const description=area.prompt?.trim();
  return prompt+(description?'\n\n功能提示词：\n'+description:'')+(skills.length?'\n\n当前功能区：'+area.name+'。请按用户为本功能区选定的 Skill 指导完成任务，遵守当前会话权限。\n'+JSON.stringify(skills):'');
}
function skillFolder(input='') {
  if(typeof input!=='string')throw Error('请输入 Skill 的绝对路径。');
  const entry=explorerPath(input.trim()||skillDir);
  if(!path.isAbsolute(entry))throw Error('请输入 Skill 的绝对路径。');
  try{
    const stat=fs.statSync(entry);
    if(stat.isDirectory())return entry;
    if(stat.isFile()&&path.basename(entry).toUpperCase()==='SKILL.MD')return path.dirname(entry);
  }catch{}
  throw Error('Skill 路径不存在或无法访问。');
}

async function openSkillFolder(input) {
  const target=skillFolder(input);
  if(process.platform!=='win32')throw Error('当前仅支持在 Windows 打开文件夹。');
  const quoted=target.replaceAll("'","''");
  const command=`Invoke-Item -LiteralPath '${quoted}' -ErrorAction Stop`;
  await execute('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{windowsHide:true,timeout:10000});
  return {ok:true};
}

module.exports={load,save,withSkills,skillFolder,openSkillFolder};
