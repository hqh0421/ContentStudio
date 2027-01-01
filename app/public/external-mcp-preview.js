const el=id=>document.getElementById(id);
const local=s=>/^[a-zA-Z]:\\[^\r\n\x00-\x1f<>:"|?*]+$/.test(s)&&!s.split('\\').some(x=>x==='.'||x==='..')&&!s.endsWith('\\');
el('config').addEventListener('submit',e=>{
 e.preventDefault();el('error').textContent='';el('result').hidden=true;el('output').value='';
 const install=el('install').value.trim(),root=el('root').value.trim();
 const platforms=[...document.querySelectorAll('input[name=platform]:checked')].map(x=>x.value);
 if(!platforms.length){el('error').textContent='请选择至少一个平台。';return;}
 if(!local(install)||!local(root)||!root.split('\\').at(-1).startsWith('cs-external-mcp-preview-')){el('error').textContent='请输入有效的本机候选安装目录与独立空预览目录。';return;}
 const ttl=el('ttl').value,calls=el('calls').value;
 const config={mcpServers:{contentstudio_preview:{command:install+'\\runtime\\node.exe',args:[install+'\\app\\scripts\\contentstudio-external-preview.mjs','--data-root',root,'--platforms',platforms.join(','),'--ttl-ms',ttl,'--max-calls',calls]}}};
 el('output').value=JSON.stringify(config,null,2);el('result').hidden=false;
});
el('select').addEventListener('click',()=>{el('output').focus();el('output').select();});
