/** Standalone external MCP client entry. Non-secret command configuration only.
 * Native host is located beside this packaged app, never from caller PATH. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {parseExternalPreviewArgs,requireDirectEmptyPreviewRoot,attachPrivateHost} from '../lib/external-mcp-private-handoff.js';
import {createPrivateMcpAdapter} from '../lib/external-mcp-private-adapter.js';
import {fingerprintNativeBinary} from '../lib/cli-enrollment-candidate.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),install=path.dirname(app),helper=path.join(install,'ContentStudio.exe');
const options=process.argv.slice(2);
const spec=parseExternalPreviewArgs(options);
if(process.platform!=='win32'||fs.realpathSync.native(process.execPath).toLowerCase()!==path.join(install,'runtime','node.exe').toLowerCase())process.exit(2);
// No ambient token or production DB settings are used by the native host.
const pin=fingerprintNativeBinary(helper);
requireDirectEmptyPreviewRoot(spec.root);
const adapter=createPrivateMcpAdapter(()=>{
 requireDirectEmptyPreviewRoot(spec.root);
 const fresh=fingerprintNativeBinary(helper);
 if(fresh.sha256!==pin.sha256||fresh.size!==pin.size)throw Error('Native helper changed');
 return attachPrivateHost(helper,['--external-mcp-host-preview',...options],{cwd:install,env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows'}});
});
process.stdin.once('end',adapter.stop);process.stdin.once('error',adapter.stop);
process.once('exit',adapter.stop);
serveStdio(()=>adapter.server);
