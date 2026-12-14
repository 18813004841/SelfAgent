const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const project=require('../features/project');
test('project capability inspection reports missing files and unknown recording state',()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-project-'));try{const data=project.inspect(dir);assert.equal(data.trace,false);assert.equal(data.profiler,false);assert.equal(data.bridge,false);assert.equal(data.recording,'unknown');assert.throws(()=>project.inspect('relative'),/绝对路径/);}finally{fs.rmSync(dir,{recursive:true,force:true});}});

test('frontend and Unity project bindings persist independently',()=>{
 const config=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-project-bindings-'));
 const unity=path.join(config,'unity'),frontend=path.join(config,'frontend');
 fs.mkdirSync(unity);fs.mkdirSync(frontend);
 const previous=process.env.LOCALAPPDATA;
 process.env.LOCALAPPDATA=config;
 const entry=require.resolve('../features/project');
 delete require.cache[entry];
 try {
  const binding=require(entry);
  assert.equal(binding.load('frontend'),null);
  binding.save(unity);
  binding.save(frontend,'frontend');
  assert.equal(binding.load().root,fs.realpathSync(unity));
  assert.equal(binding.load('frontend').root,fs.realpathSync(frontend));
  assert.throws(()=>binding.save(path.join(config,'missing'),'frontend'),/不存在/);
  assert.equal(binding.load('frontend').root,fs.realpathSync(frontend));
 } finally {
  delete require.cache[entry];
  if(previous===undefined)delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA=previous;
  fs.rmSync(config,{recursive:true,force:true});
 }
});
