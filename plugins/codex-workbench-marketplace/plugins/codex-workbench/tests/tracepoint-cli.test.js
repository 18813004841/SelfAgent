const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {TracepointCli,traceEntry}=require('../features/tracepoint-cli');
const {inspect}=require('../features/project');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'selfagent-trace-'));
 const dir=path.join(root,'Game','Tools','UnityTracepoint');
 fs.mkdirSync(dir,{recursive:true});
 const cli=new TracepointCli(root);
 t.after(async()=>{await cli.close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,dir,cli};
}
test('MCP uses one initialized process, resolves local target and preserves tool errors',async t=>{
 const {root,dir,cli}=fixture(t);
 fs.writeFileSync(path.join(dir,'TraceBridge.cs'),'');
 fs.writeFileSync(path.join(dir,'server.py'),String.raw`
import sys,json
names=['debug_editor_target','debug_attach','debug_status','tracepoint_add','tracepoint_get_hits','tracepoint_remove','debug_detach']
i=0
for line in sys.stdin:
    req=json.loads(line)
    assert req['jsonrpc']=='2.0'
    i+=1
    if i==1:
        assert req['method']=='initialize'
        result={'protocolVersion':'2024-11-05'}
    elif i==2:
        assert req['method']=='notifications/initialized'
        continue
    elif i==3:
        assert req['method']=='tools/list'
        result={'tools':[{'name':n} for n in names]}
    else:
        assert req['method']=='tools/call'
        p=req['params']
        name=p['name']
        assert name in names
        if name=='debug_attach':
            assert p['arguments']=={'host':'127.0.0.1','port':55000}
        fail=p['arguments'].get('line')==0
        data={'name':name,'host':'127.0.0.1','port':55000,'args':p['arguments']}
        result={'isError':fail,'content':[{'type':'text','text':'无效行号' if fail else json.dumps(data)}]}
    print(json.dumps({'id':req['id'],'jsonrpc':'2.0','result':result}),flush=True)
`);
 assert.equal(inspect(root).trace,true);
 assert.equal((await cli.call('unity_trace_attach',{host:'ignored'})).name,'debug_attach');
 await assert.rejects(cli.call('unity_trace_add',{line:0}),/无效行号/);
 const data=await cli.call('unity_trace_add',{file:'Assets/战斗.cs',line:7});
 assert.equal(data.args.file,'Assets/战斗.cs');
 const ops=await Promise.all(['status','hits','remove','detach'].map(op=>cli.call('unity_trace_'+op,{})));
 assert.deepEqual(ops.map(op=>op.name),['debug_status','tracepoint_get_hits','tracepoint_remove','debug_detach']);
});
test('single-shot script alone cannot provide a session; legacy pair remains supported',async t=>{
 const {root,dir,cli}=fixture(t);
 fs.writeFileSync(path.join(dir,'capture.py'),`import sys,json
assert sys.argv[1]=='--session'
print('{"ready":true}',flush=True)
for line in sys.stdin:
    print(json.dumps({'ok':True,'result':json.loads(line)['command']}),flush=True)
`);
 assert.equal(traceEntry(root),null);
 fs.writeFileSync(path.join(dir,'tracepoint.py'),'');
 assert.equal(await cli.call('unity_trace_status',{}),'status');
});
