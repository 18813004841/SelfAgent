const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

test('frontend areas persist paths, protect document interpretation and load only the selected skills',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-areas-'));
  process.env.LOCALAPPDATA=root;
  const areas=require('../features/frontend-areas');
  try {
    const initial=areas.load();
    assert.deepEqual(initial.map(area=>area.id),['document','tests','development']);
    assert.throws(()=>areas.save(initial.slice(1)),/不能删除/);
    assert.match(areas.withSkills('tests','生成用例'),/frontend-test-cases/);
    assert.equal(areas.skillFolder(),path.resolve(__dirname,'../skills'));
    assert.equal(areas.skillFolder(initial[0].skills[0]),path.dirname(initial[0].skills[0]));
    if(process.platform==='win32'){
      const extended='\\\\?\\'+initial[0].skills[0];
      assert.equal(areas.skillFolder(extended),path.dirname(initial[0].skills[0]));
    }
    const config=path.join(root,'SelfAgent','codex-plugin','frontend-areas.json');
    fs.mkdirSync(path.dirname(config),{recursive:true});
    fs.writeFileSync(config,JSON.stringify(initial.map(area=>({...area,skills:area.id==='tests'?[root]:[]}))));
    assert.deepEqual(areas.load()[1].skills,[initial[1].skills[0],root]);
    fs.writeFileSync(config,JSON.stringify({areas:initial.map(area=>({...area,skills:[]}))}));
    assert.deepEqual(areas.load().slice(0,2).map(area=>area.skills),initial.slice(0,2).map(area=>area.skills));
    areas.save([{...initial[0],skills:[]},initial[1]]);
    assert.deepEqual(areas.load()[0].skills,[]);
    assert.match(fs.readFileSync(config,'utf8'),/builtin:frontend-test-cases/);
    const skill=path.join(root,'SKILL.md');
    fs.writeFileSync(skill,'核对输入边界');
    const configured=[initial[0],{id:'custom-check',name:'检查',prompt:'应用于需求拆解并补充内容',skills:[root]}];
    assert.deepEqual(areas.save(configured),configured);
    assert.deepEqual(areas.load(),configured);
    assert.equal(areas.withSkills('document','读取文档',undefined,fs.realpathSync(initial[0].skills[0])),'读取文档');
    assert.match(areas.withSkills('custom-check','执行检查'),/核对输入边界/);
    assert.match(areas.withSkills('custom-check','执行检查'),/应用于需求拆解并补充内容/);
    assert.throws(()=>areas.save([initial[0],{...configured[1],prompt:'x'.repeat(60001)}]),/提示词/);
    fs.unlinkSync(skill);
    assert.throws(()=>areas.withSkills('custom-check','执行检查'),/无法读取/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});
