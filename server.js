// Team rooms backed by Supabase. Works locally (node server.js) and on Vercel.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {createClient}=require('@supabase/supabase-js');

class HttpError extends Error{constructor(s,m){super(m);this.status=s}}
let sb=null;
function db(){
  if(!sb){
    const u=process.env.SUPABASE_URL,k=process.env.SUPABASE_KEY;
    if(!u||!k)throw new HttpError(500,'Server is missing SUPABASE_URL or SUPABASE_KEY');
    sb=createClient(u,k,{auth:{persistSession:false,autoRefreshToken:false}});
  }
  return sb;
}
const fail=e=>{if(e){console.error(e);throw new HttpError(500,'Database error')}};

// ---- input cleaning: only ever store well-formed data ----
function clean(s){
  s=s&&typeof s==='object'?s:{};
  const str=(v,n)=>String(v??'').slice(0,n);
  const int=v=>{if(v===''||v==null)return '';const n=Number(v);return Number.isFinite(n)&&n>=0&&n<=999?Math.floor(n):''};
  const players=(Array.isArray(s.players)?s.players:[]).slice(0,15).map(p=>str(p,30));
  if(!players.length)players.push('');
  const games=Array.from({length:30},(_,k)=>{
    const g=(Array.isArray(s.games)&&s.games[k])||{};
    let d='';
    if(/^\d{4}-\d{2}-\d{2}$/.test(g.d)){const t=new Date(g.d+'T00:00:00Z');if(!isNaN(t)&&t.toISOString().slice(0,10)===g.d)d=g.d}
    const p=Array.isArray(g.p)?g.p:[];
    return{d,o:str(g.o,60),t:int(g.t),p:players.map((_,i)=>int(p[i]))};
  });
  return{team:str(s.team,40),players,games};
}

// ---- PINs: hashed with scrypt, 5 wrong tries locks the team for 15 minutes ----
const hashPin=pin=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(pin,salt,32).toString('hex')};
const validPin=p=>typeof p==='string'&&/^\d{4,8}$/.test(p);
async function checkPin(code,pin){
  const {data:t,error}=await db().from('teams').select('pin_hash,pin_fails,locked_until').eq('code',code).maybeSingle();
  fail(error);
  if(!t)throw new HttpError(404,'No team with that code');
  if(t.locked_until&&new Date(t.locked_until)>new Date())throw new HttpError(429,'Too many wrong PINs. Try again in 15 minutes.');
  const [salt,h]=t.pin_hash.split(':');
  const ok=validPin(pin)&&crypto.timingSafeEqual(Buffer.from(h,'hex'),crypto.scryptSync(pin,salt,32));
  if(!ok){
    const f=t.pin_fails+1;
    const {error:e2}=await db().from('teams').update(f>=5?{pin_fails:0,locked_until:new Date(Date.now()+15*60000).toISOString()}:{pin_fails:f}).eq('code',code);
    fail(e2);
    throw new HttpError(403,'Wrong PIN');
  }
  if(t.pin_fails){const {error:e3}=await db().from('teams').update({pin_fails:0}).eq('code',code);fail(e3)}
}

async function getState(code){
  const {data,error}=await db().rpc('get_team',{p_code:code});
  fail(error);
  if(!data)throw new HttpError(404,'No team with that code');
  return{state:data,v:crypto.createHash('md5').update(JSON.stringify(data)).digest('hex')};
}

const ALPHA='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode=()=>Array.from(crypto.randomBytes(6),b=>ALPHA[b%ALPHA.length]).join('');

// ---- http plumbing ----
function send(res,status,obj){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))}
async function readBody(req){
  if(req.body!==undefined&&req.body!==null)return typeof req.body==='string'?JSON.parse(req.body||'{}'):req.body; // Vercel pre-parses
  return new Promise((ok,no)=>{let b='';req.on('data',d=>{b+=d;if(b.length>400000){no(new HttpError(413,'Too much data'));req.destroy()}});
    req.on('end',()=>{try{ok(JSON.parse(b||'{}'))}catch(e){no(new HttpError(400,'Bad JSON'))}});req.on('error',no)});
}
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.ico':'image/x-icon','.svg':'image/svg+xml'};

async function api(req,res,m,url){
  const code=(m[1]||'').toUpperCase(),action=m[2]||'';
  const pin=req.headers['x-mod-pin'];
  if(req.method==='POST'&&!code){
    const b=await readBody(req);
    if(!validPin(b.pin))throw new HttpError(400,'PIN must be 4 to 8 digits');
    const state=clean(b.state),pin_hash=hashPin(b.pin);
    for(let i=0;i<5;i++){
      const c=newCode();
      const {error}=await db().from('teams').insert({code:c,name:state.team,pin_hash});
      if(error&&error.code==='23505')continue;
      fail(error);
      const {error:e2}=await db().rpc('save_team',{p_code:c,p_state:state});
      if(e2){await db().from('teams').delete().eq('code',c);fail(e2)}
      return send(res,201,{code:c});
    }
    throw new HttpError(500,'Could not make a team code. Try again.');
  }
  if(!code)throw new HttpError(405,'Method not allowed');
  if(req.method==='GET'&&!action)return send(res,200,await getState(code));
  if(req.method==='POST'&&action==='login'){await checkPin(code,pin);return send(res,200,{ok:true})}
  if(req.method==='PUT'&&!action){
    await checkPin(code,pin);
    const b=await readBody(req);
    const {error}=await db().rpc('save_team',{p_code:code,p_state:clean(b.state)});
    fail(error);
    return send(res,200,{v:(await getState(code)).v});
  }
  throw new HttpError(405,'Method not allowed');
}

async function handler(req,res){
  try{
    const url=new URL(req.url,'http://x');
    const m=url.pathname.match(/^\/api\/teams(?:\/([A-Za-z0-9]{6}))?(?:\/(login))?\/?$/);
    if(m)return await api(req,res,m,url);
    if(url.pathname.startsWith('/api/'))throw new HttpError(404,'Not found');
    const root=path.join(__dirname,'public');
    const rel=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname);
    const f=path.join(root,path.normalize(rel));
    if(!f.startsWith(root))throw new HttpError(404,'Not found');
    fs.readFile(f,(e,d)=>{
      if(e){res.writeHead(404);return res.end('Not found')}
      res.writeHead(200,{'Content-Type':TYPES[path.extname(f)]||'application/octet-stream'});res.end(d);
    });
  }catch(e){
    if(e instanceof HttpError)return send(res,e.status,{error:e.message});
    console.error(e);send(res,500,{error:'Server error'});
  }
}
module.exports=handler;
if(require.main===module){
  const PORT=process.env.PORT||3000;
  http.createServer(handler).listen(PORT,()=>console.log('Running on http://localhost:'+PORT));
}
