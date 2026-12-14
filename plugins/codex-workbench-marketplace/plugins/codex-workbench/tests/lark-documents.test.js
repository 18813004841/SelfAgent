const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readDocuments} = require('../features/lark-documents');

const url = 'https://example.feishu.cn/wiki/ExampleToken';
const authorized = JSON.stringify({identity:'user', verified:true, identities:{user:{available:true}}});

test('missing CLI and missing authorization prevent document retrieval', async () => {
  await assert.rejects(readDocuments([url], async () => {
    throw Object.assign(Error('missing'), {code:127});
  }), /npm install/);
  const calls = [];
  await assert.rejects(readDocuments([url], async args => {
    calls.push(args);
    return JSON.stringify({identity:'none'});
  }), /需要飞书授权/);
  assert.deepEqual(calls, [['--version'], ['auth','status','--json','--verify']]);
});

test('authorized wiki links use user identity and return only document content', async () => {
  const calls = [];
  const documents = await readDocuments([url + '?from=share', url], async args => {
    calls.push(args);
    if (args[0] === 'auth') return authorized;
    if (args[0] === 'docs') return JSON.stringify({ok:true,data:{document:{content:'## 验收条件'}}});
    return 'lark-cli version 1.0.68';
  });
  assert.deepEqual(documents,[{url, content:'## 验收条件'}]);
  assert.deepEqual(calls.at(-1), ['docs','+fetch','--doc',url,'--as','user','--doc-format','markdown','--json']);
  await assert.rejects(readDocuments(['https://feishu.cn.example.org/wiki/ExampleToken'], async () => {
    assert.fail('Invalid URLs must not reach the CLI');
  }), /有效的飞书/);
});

test('device authorization returns the original link and QR, then completes with the device code', async () => {
  const {requestAuthorization, finishAuthorization} = require('../features/lark-documents');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const verification = 'https://accounts.feishu.cn/device?code=a%2Bb&test=1';
  const calls = [];
  const run = async (args, options) => {
    calls.push(args);
    if (args.includes('--no-wait')) return JSON.stringify({verification_url:verification,device_code:'device'});
    if (args[1] === 'qrcode') await fs.writeFile(path.join(options.cwd,'authorization.png'),'png');
  };
  const authorization = await requestAuthorization(run);
  assert.equal(authorization.url,verification);
  assert.equal(authorization.qr,'data:image/png;base64,cG5n');
  await finishAuthorization(authorization.deviceCode,run);
  assert.deepEqual(calls.map(args=>args[1]),['login','qrcode','login']);
  assert.deepEqual(calls[0],['auth','login','--scope','docx:document:readonly','--no-wait','--json']);
  assert.equal(calls[1][2],verification);
  assert.deepEqual(calls[2],['auth','login','--device-code','device','--json']);
});

test('authorization link remains available if QR generation fails', async () => {
  const {requestAuthorization} = require('../features/lark-documents');
  const verification = 'https://accounts.feishu.cn/device?code=example';
  const result = await requestAuthorization(async args => {
    if (args[1] === 'qrcode') throw Error('QR generation failed');
    return JSON.stringify({verification_url:verification,device_code:'device'});
  });
  assert.deepEqual(result,{url:verification,deviceCode:'device',qr:null});
});

test('document images use preview scope and recognize extensionless PNG data', async () => {
  const {readDocumentImage}=require('../features/lark-documents');
  const {indexImages}=require('../features/document-result');
  const fs=require('node:fs/promises'),path=require('node:path');
  const document={content:'<img src="sample_1"/> <image file_token="sample_2"/> <img token="sample_1"/>'};
  assert.deepEqual([...indexImages([document])],[['image-1','sample_1'],['image-2','sample_2']]);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==','base64');
  const image=await readDocumentImage('sample_1',async (args,{cwd})=>{
    assert.deepEqual(args,['docs','+media-preview','--token','sample_1','--as','user','--output','image','--json']);
    await fs.writeFile(path.join(cwd,'image'),png);
  });
  assert.equal(image,'data:image/png;base64,'+png.toString('base64'));
  await assert.rejects(readDocumentImage('sample_1',async()=>{
    throw Object.assign(Error('scope'),{stderr:JSON.stringify({error:{type:'auth'}})});
  }),/docs:document.media:download/);
});
