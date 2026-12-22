// Package the canonical K1 modules, just as we ship the shared chat modules.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
const out=new URL('../plugins/codex-workbench/features/k1/runtime/',import.meta.url);
const src=new URL('../../../workbench/machine-dashboard-server/src/',import.meta.url);
for(const name of ['k1_gm.py','k1_bag.py','k1_intent.py','k1_phpray.py']){
 const code=fs.readFileSync(new URL(name,src),'utf8').replaceAll('\r\n','\n');
 const dest=new URL(name,out);
 if(process.argv.includes('--check')){
  if(fs.readFileSync(dest,'utf8').replaceAll('\r\n','\n')!==code)throw Error('K1 module outdated: '+fileURLToPath(dest));
 }else{
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(dest,code);
 }
}
