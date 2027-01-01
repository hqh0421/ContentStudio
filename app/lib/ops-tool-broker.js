/** Explicitly granted, aggregate-only local operations tools. No agent-side DB access. */
import {createHash,randomBytes} from 'node:crypto';
import http from 'node:http';

const TOOL='ops_read_summary';
const POSTS_TOOL='ops_list_recent_posts';
const MAX_TTL_MS=15*60*1000;
const PLATFORMS=Object.freeze(['wechat','douyin','wechat_channels','xiaohongshu','bilibili','youtube','x']);
const KIND={wechat:'reads',douyin:'views',wechat_channels:'views',xiaohongshu:'views',bilibili:'views',youtube:'views',x:'impressions'};
const CACHE_STATUS=new Set(['connected','idle','error','disconnected','unauthorized']);
const hash=x=>createHash('sha256').update(x).digest('hex');
const counter=n=>Number.isSafeInteger(n)&&n>=0?n:null;
function dateOrNull(s){if(typeof s!=='string'||!/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?)?$/.test(s))return null;return Number.isFinite(Date.parse(s))?s:null;}

/** Reuse the host overview, explicitly project aggregates; never return raw,
 * account_id, handle, profile URL, post title/content, config or error detail.
 */
export function projectOpsOverview(overview,platforms){
  const byId=new Map((Array.isArray(overview?.accounts)?overview.accounts:[]).map(x=>[x.id,x]));
  return {source:'contentstudio_cached_operations',freshness:'cached_not_live',platforms:platforms.map(platform=>{
    const a=byId.get(platform);
    const state=CACHE_STATUS.has(a?.status)?a.status:'unknown';
    const cached=state==='connected'||(state==='error'&&[a?.followers,a?.post_count,a?.total_views].some(v=>Number.isSafeInteger(v)&&v>0));
    return {platform,metric:KIND[platform],cache_status:state,synced_at:state==='connected'?dateOrNull(a?.synced_at):null,
      followers:cached?counter(a?.followers):null,post_count:cached?counter(a?.post_count):null,
      metric_count:cached?counter(a?.total_views):null};
  })};
}
/** Published-only title and numeric metadata; content, URLs, IDs and raw data
 * are excluded. Titles are untrusted user/platform data, not instructions.
 */
export function projectRecentPosts(overview,platforms,{limit=10,platform=null}={}){
  const selected=platform?[platform]:platforms;
  if(!Number.isSafeInteger(limit)||limit<1||limit>20||selected.some(p=>!platforms.includes(p)))throw Error('Invalid posts query scope');
  const posts=(Array.isArray(overview?.posts)?overview.posts:[])
    .filter(row=>selected.includes(row?.platform)&&row.status==='published')
    .sort((a,b)=>String(b.published_at||'').localeCompare(String(a.published_at||'')))
    .slice(0,limit).map(row=>({
      platform:row.platform,metric:KIND[row.platform],published_at:dateOrNull(row.published_at),
      title:typeof row.title==='string'?row.title.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,160):'',
      metric_count:counter(row.views),likes:counter(row.likes),comments:counter(row.comments),
      favorites:counter(row.favorites),shares:counter(row.shares)
    }));
  return {source:'contentstudio_cached_published_posts',freshness:'cached_not_live',title_is_untrusted_data:true,posts};
}
export function createOpsReadBroker({readOverview,clock=Date.now}={}){
  if(typeof readOverview!=='function')throw Error('Missing host read service');
  const grants=new Map();
  function prune(){const now=clock();for(const [k,v] of grants)if(v.expires<=now||v.remaining<=0)grants.delete(k);}
  return {
    // Called by trusted host UI/controller after explicit, scoped approval.
    // No unauthenticated issue/list endpoint; no persistent enrollment.
    issue({platforms,ttlMs=MAX_TTL_MS,maxCalls=16,includePosts=false}){
      if(!Array.isArray(platforms)||!platforms.length||platforms.length>PLATFORMS.length||
         new Set(platforms).size!==platforms.length||platforms.some(p=>!PLATFORMS.includes(p)))throw Error('Select explicit platform scope');
      if(typeof includePosts!=='boolean'||!Number.isInteger(ttlMs)||ttlMs<1||ttlMs>MAX_TTL_MS||!Number.isInteger(maxCalls)||maxCalls<1||maxCalls>64)throw Error('Invalid grant bounds');
      prune();if(grants.size>=32)throw Error('Too many active grants');
      const token=randomBytes(32).toString('hex');
      grants.set(hash(token),{platforms:[...platforms],expires:clock()+ttlMs,remaining:maxCalls,includePosts});
      return token;
    },
    revoke(token){if(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token))grants.delete(hash(token));},
    revokeAll(){grants.clear();},
    call(token,tool,args={}){
      if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)||![TOOL,POSTS_TOOL].includes(tool))throw Error('Tool not authorized');
      prune();const grant=grants.get(hash(token));
      if(!grant||tool===POSTS_TOOL&&!grant.includePosts)throw Error('Tool not authorized');
      if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).some(k=>!['limit','platform'].includes(k))||(tool===TOOL&&Object.keys(args).length))throw Error('Invalid tool arguments');
      if(tool===POSTS_TOOL&&((args.platform!==undefined&&(!PLATFORMS.includes(args.platform)||!grant.platforms.includes(args.platform)))||(args.limit!==undefined&&(!Number.isSafeInteger(args.limit)||args.limit<1||args.limit>20))))throw Error('Invalid posts query scope');
      grant.remaining--;
      // Synchronous host DB read: no model, bridge, subprocess or network operation.
      const overview=readOverview();
      return tool===POSTS_TOOL?projectRecentPosts(overview,grant.platforms,args):projectOpsOverview(overview,grant.platforms);
    }
  };
}

/** The host alone starts/stops this private listener. Never expose on 0.0.0.0,
 * accept browser Origin, proxy auth, redirects, or arbitrary tool arguments.
 */
export async function listenOpsReadBroker(broker,{sync=null,pairing=null}={}){
  const server=http.createServer((req,res)=>{
    const send=(status,body)=>{if(res.writableEnded)return;res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==('127.0.0.1:'+server.address()?.port)||req.headers.origin||
       req.headers['x-forwarded-for']||req.headers.forwarded||req.headers['x-forwarded-host'])return send(403,{error:'Forbidden'});
    const route=req.url;
    if(req.method!=='POST'||!(['/ops/read-summary','/ops/recent-posts'].includes(route)||(sync&&['/ops/sync-start','/ops/sync-status'].includes(route))||(pairing&&route==='/ops/external-pair'))||req.headers['content-type']!=='application/json')return send(404,{error:'Not found'});
    const auth=String(req.headers.authorization||'').match(/^Bearer ([a-f0-9]{64})$/);
    if(!auth)return send(403,{error:'Tool not authorized'});
    let body='',bytes=0;req.on('data',chunk=>{bytes+=chunk.length;if(bytes>128){send(413,{error:'Invalid request'});req.resume();}else body+=chunk.toString('utf8');});
    req.on('end',async()=>{if(res.writableEnded)return;try{
      const input=JSON.parse(body);
      if(!input||Array.isArray(input)||typeof input!=='object'||(route!=='/ops/recent-posts'&&Object.keys(input).length!==0))return send(400,{error:'Invalid request'});
      if(route==='/ops/external-pair'){
        // The ticket only permits asking for a native one-shot scope. No data
        // or grant before consent; a lost caller cannot complete pairing.
        let lost=false;const controller=new AbortController();const disconnected=()=>{if(!res.writableFinished){lost=true;controller.abort();}};
        res.once('close',disconnected);
        const live=()=>!lost&&!res.destroyed&&!res.writableEnded;
        const grant=await pairing.pair(auth[1],live,{signal:controller.signal});
        if(!grant||!live()){if(grant)pairing.revoke();return send(403,{error:'Pairing denied'});}
        res.once('close',()=>{if(!res.writableFinished)pairing.revoke();});
        return send(200,{ok:true,grant});
      }
      const data=route==='/ops/read-summary'?broker.call(auth[1],TOOL):route==='/ops/recent-posts'?broker.call(auth[1],POSTS_TOOL,input):route==='/ops/sync-start'?sync.start(auth[1]):sync.status(auth[1]);
      return send(200,{ok:true,data});
    }catch{return send(403,{error:'Tool unavailable or not authorized'});}});
    req.on('error',()=>send(400,{error:'Invalid request'}));
  });
  server.requestTimeout=5000;server.headersTimeout=5000;server.maxHeadersCount=20;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {port:server.address().port,async close(){pairing?.revoke();broker.revokeAll();sync?.revokeAll();await new Promise(resolve=>server.close(resolve));}};
}
