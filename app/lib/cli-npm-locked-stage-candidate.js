import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const N=/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/;
const V=/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const S=/^sha512-[A-Za-z0-9+/]{86}==$/;
function fail(){throw Error('Untrusted npm lock or installed closure');}
const keyPath=p=>process.platform==='win32'?p.toLowerCase():p;
function local(p){if(!path.isAbsolute(p)||keyPath(fs.realpathSync.native(p))!==keyPath(path.normalize(p)))fail();}
function smallJson(p){local(p);const s=fs.lstatSync(p);if(!s.isFile()||s.nlink!==1||s.size>8*1024*1024)fail();return fs.readFileSync(p);}
function pkgName(key){
 const parts=key.split('node_modules/');
 if(parts.shift()!==''||!parts.length)fail();
 for(let i=0;i<parts.length;i++){
   const x=i<parts.length-1?parts[i].replace(/\/$/,''):parts[i];
   if(!N.test(x)||x.split('/').some(t=>t==='.'||t==='..'||t.startsWith('.')))fail();
 }
 return parts.at(-1);
}
function sri(s){return typeof s==='string'&&S.test(s)&&Buffer.from(s.slice(7),'base64').toString('base64')===s.slice(7);}
export function auditLockedStage({root,pin}){
 local(root);
 const raw=smallJson(path.join(root,'package-lock.json'));
 if(!pin||! /^[a-f0-9]{64}$/.test(pin.lockSha256||'')||createHash('sha256').update(raw).digest('hex')!==pin.lockSha256||!N.test(pin.name||'')||!V.test(pin.version||'')||!sri(pin.integrity))fail();
 const lock=JSON.parse(raw), manifest=JSON.parse(smallJson(path.join(root,'package.json')));
 const dependencies=manifest.dependencies||{}, declared=lock.packages?.['']?.dependencies||{};
 if(lock.lockfileVersion!==3||Object.keys(dependencies).length!==1||Object.keys(declared).length!==1||dependencies[pin.name]!==pin.version||declared[pin.name]!==pin.version||manifest.scripts||manifest.devDependencies||manifest.optionalDependencies||manifest.workspaces||(lock.packages?.['node_modules/'+pin.name]?.integrity!==pin.integrity||lock.packages?.['node_modules/'+pin.name]?.version!==pin.version))fail();
 const rows=[];
 for(const [key,p] of Object.entries(lock.packages)){
   if(!key)continue;
   const name=pkgName(key);
   if(!V.test(p.version||'')||p.link||p.inBundle||!sri(p.integrity)||p.resolved!=='https://registry.npmjs.org/'+name+'/-/'+name.split('/').at(-1)+'-'+p.version+'.tgz')fail();
   rows.push(Object.freeze({key,name,version:p.version,integrity:p.integrity,optional:p.optional===true,os:p.os||null,cpu:p.cpu||null}));
 }
 if(!rows.length||rows.length>2000)fail();
 return Object.freeze(rows);
}
function compatible(list,value){if(list===null)return true;if(!Array.isArray(list)||list.some(x=>typeof x!=='string'))fail();return !list.includes('!'+value)&&(!list.some(x=>!x.startsWith('!'))||list.includes(value));}
function installed(root,rows){
 const found=new Set();
 const rowMap=new Map(rows.map(x=>[x.key,x]));
 function packages(nm,rel){
   local(nm);
   for(const name of fs.readdirSync(nm)){
     if(name==='.package-lock.json'&&rel==='node_modules/'){if(!fs.lstatSync(path.join(nm,name)).isFile())fail();continue;}
     const abs=path.join(nm,name);local(abs);
     if(!fs.lstatSync(abs).isDirectory())fail();
     if(name.startsWith('@')){
       for(const child of fs.readdirSync(abs))one(path.join(abs,child),rel+name+'/'+child);
     }else one(abs,rel+name);
   }
 }
 function one(abs,key){
   const row=rowMap.get(key);if(!row||found.has(key))fail();
   local(abs);
   if(!fs.lstatSync(abs).isDirectory())fail();
   const file=path.join(abs,'package.json');local(file);
   const p=JSON.parse(smallJson(file));
   if(p.name!==row.name||p.version!==row.version||!compatible(row.os,process.platform)||!compatible(row.cpu,process.arch))fail();
   found.add(key);
   const nested=path.join(abs,'node_modules');
   if(fs.existsSync(nested))packages(nested,key+'/node_modules/');
 }
 packages(path.join(root,'node_modules'),'node_modules/');
 // Omission is permitted only for explicitly incompatible optional packages.
 for(const row of rows)if(!found.has(row.key)&&!(row.optional&&(!compatible(row.os,process.platform)||!compatible(row.cpu,process.arch))))fail();
 return rows.filter(r=>found.has(r.key));
}
export async function verifyInstalledStageArchives({root,pin,cache}){
 const rows=auditLockedStage({root,pin}), actual=installed(root,rows);
 local(cache);let total=0;
 for(const row of actual){
   const hex=Buffer.from(row.integrity.slice(7),'base64').toString('hex');
   const file=path.join(cache,'_cacache','content-v2','sha512',hex.slice(0,2),hex.slice(2,4),hex.slice(4));
   local(file);
   const before=fs.lstatSync(file);if(!before.isFile()||before.nlink!==1||before.size>512*1024*1024)fail();
   const h=createHash('sha512');for await(const b of fs.createReadStream(file))h.update(b);
   if(h.digest('hex')!==hex||fs.statSync(file).size!==before.size||fs.statSync(file).mtimeMs!==before.mtimeMs||fs.statSync(file).ctimeMs!==before.ctimeMs)fail();
   total+=before.size;if(total>2*1024*1024*1024)fail();
 }
 return Object.freeze({locked:rows.length,installed:actual.length,archiveBytes:total,platform:process.platform,arch:process.arch});
}
