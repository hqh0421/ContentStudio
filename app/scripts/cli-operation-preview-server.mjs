/** Standalone launcher entry; deliberately cannot start the real workbench. */
import fs from 'node:fs';import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createSyntheticOperationHttp} from '../lib/cli-operation-http-preview.js';
import {nativeOperationPreviewPrompt} from '../lib/cli-operation-preview-candidate.js';
import {nativeExportPreviewPrompt} from '../lib/cli-file-exchange-preview-candidate.js';
import {fingerprintNativeBinary} from '../lib/cli-enrollment-candidate.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const port=Number(process.env.PORT);
const data=process.env.DATA_DIR||'';
const expected=path.join(path.dirname(app),'ContentStudio.exe');
const helper=process.env.CS_CLI_OPERATION_HELPER||'';
const selectedImport=process.env.CS_CLI_OPERATION_SELECTED_IMPORT==='1';
if(process.platform!=='win32'||process.env.CS_CLI_OPERATION_PREVIEW!=='1'||process.env.CS_DESKTOP_LOCAL_ONLY!=='1'||
 !Number.isSafeInteger(port)||port<1024||port>65535||port===8787||
 !path.isAbsolute(data)||!path.basename(data).startsWith('cs-operation-preview-')||path.basename(data).startsWith('cs-operation-preview-import-')!==selectedImport||
 !same(fs.realpathSync.native(data),path.normalize(data))||fs.readdirSync(data).length!==0||
 !same(path.normalize(helper),expected)||!same(fs.realpathSync.native(helper),expected)||
 !same(fs.realpathSync.native(process.execPath),path.join(path.dirname(app),'runtime','node.exe')))process.exit(2);
const helperPin=fingerprintNativeBinary(helper);
delete process.env.CS_CLI_OPERATION_SELECTED_IMPORT;delete process.env.CS_CLI_OPERATION_HELPER;delete process.env.CS_CLI_OPERATION_PREVIEW;
// Never respect an inherited database path. Startup is exclusive to the empty
// candidate directory; native launcher passes only a small explicit environment.
process.env.DB_PATH=path.join(data,'contentstudio.db');
const workspace=path.join(data,'workspace');fs.mkdirSync(workspace);
const {db}=await import('../lib/db.js');
const preview=createSyntheticOperationHttp({db,workspace,sandboxHelper:helper,selectedImport,confirmExportNative:(spec,{signal})=>{
  const fresh=fingerprintNativeBinary(helper);
  if(fresh.sha256!==helperPin.sha256||fresh.size!==helperPin.size)return false;
  return nativeExportPreviewPrompt(helper,spec,{signal});
},confirmNative:(spec,{signal})=>{
  const fresh=fingerprintNativeBinary(helper);
  if(fresh.sha256!==helperPin.sha256||fresh.size!==helperPin.size)return false;
  return nativeOperationPreviewPrompt(helper,spec,{signal});
}});
let stopped=false;
function shutdown(){if(stopped)return;stopped=true;void preview.close().then(()=>{try{db.close()}catch{};process.exit(0)},()=>{try{db.close()}catch{};process.exit(2)});setTimeout(()=>process.exit(2),26000).unref();}
preview.server.on('error',()=>{preview.close();try{db.close()}catch{};process.exit(2)});
preview.server.listen(port,'127.0.0.1');
setTimeout(shutdown,5*60*1000).unref();
process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
