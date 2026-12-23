import {randomBytes,createHash} from 'node:crypto'

const root='/_linkgo/feishu'
const random=()=>randomBytes(32).toString('base64url')
const cookie='linkgo_feishu'
const day=86400000

// Local OAuth broker. App credentials and refresh tokens never enter the
// bundle, browser storage, article snapshots or extension receipts.
export function createBroker({env=process.env,request=fetch,now=Date.now}={}){
  const sessions=new Map()
  const state=new Map()
  const app=env.FEISHU_APP_ID,secret=env.FEISHU_APP_SECRET
  async function exchange(fields){
    const response=await request('https://open.feishu.cn/open-apis/authen/v2/oauth/token',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({client_id:app,client_secret:secret,...fields}),
      signal:AbortSignal.timeout(15000),redirect:'error'
    })
    const value=await response.json()
    if(!response.ok||!value.access_token||value.code)throw Error('飞书授权失败')
    return {access:value.access_token,refresh:value.refresh_token||fields.refresh_token,
      expires:now()+Number(value.expires_in||7200)*1000,until:now()+day*7}
  }
  return async(req,res,next)=>{
    if(!req.url.startsWith(root+'/'))return next()
    const host=req.headers.host
    const origin='http://'+host
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    const finish=(status,value)=>{
      res.statusCode=status
      res.setHeader('Content-Type',typeof value==='string'?'text/plain; charset=utf-8':'application/json')
      res.end(typeof value==='string'?value:JSON.stringify(value))
    }
    if(!/^(127\.0\.0\.1|localhost):5176$/.test(host))return finish(403,'仅限本机文章编辑器')
    const url=new URL(req.url,origin)
    const path=url.pathname
    const id=req.headers.cookie?.split(/;\s*/).find(v=>v.startsWith(cookie+'='))?.split('=')[1]
    const setCookie=value=>res.setHeader('Set-Cookie',cookie+'='+value+'; Path='+root+'/; HttpOnly; SameSite=Lax; Max-Age=604800')
    for(const map of [sessions,state])for(const [key,item] of map)if(item.until<=now())map.delete(key)
    if(!app||!secret)return finish(503,{error:'文章编辑器尚未配置飞书开放平台应用，请联系部署者'})
    const redirect_uri=origin+root+'/callback'
    if(path===root+'/start'&&req.method==='GET'){
      if(req.headers['sec-fetch-site']!=='same-origin')return finish(403,'请从文章编辑器连接飞书')
      const verifier=random(),nonce=random(),browser=random()
      state.set(nonce,{browser,origin,verifier,until:now()+600000})
      setCookie(browser)
      const params=new URLSearchParams({client_id:app,response_type:'code',redirect_uri,state:nonce,
        code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
        scope:'docx:document drive:drive:readonly drive:file:upload offline_access'})
      res.writeHead(302,{Location:'https://accounts.feishu.cn/open-apis/authen/v1/authorize?'+params})
      return res.end()
    }
    if(path===root+'/callback'&&req.method==='GET'){
      const nonce=url.searchParams.get('state'),item=state.get(nonce)
      if(!item||item.origin!==origin||item.browser!==id)return finish(400,'授权已过期，请从文章编辑器重新连接飞书')
      state.delete(nonce)
      const code=url.searchParams.get('code')
      if(!code)return finish(400,'未获得飞书授权，请返回文章编辑器')
      try{
        const session=await exchange({grant_type:'authorization_code',code,redirect_uri,code_verifier:item.verifier})
        const key=random()
        sessions.set(key,session)
        setCookie(key)
        return finish(200,'飞书已连接，请返回 LinkGo 刷新保存位置。')
      }catch{return finish(400,'飞书授权未完成，请检查应用权限与回调地址')}
    }
    if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-linkgo-document']!=='feishu')return finish(403,'请求无效')
    if(path===root+'/disconnect'){
      sessions.delete(id)
      setCookie('')
      return finish(200,{ok:true})
    }
    const session=sessions.get(id)
    // An account check must not refresh credentials or return them to Studio.
    if(path===root+'/status')return finish(200,{status:!session?'out':session.expires>now()?'in':'expired'})
    if(path!==root+'/session')return finish(404,'找不到该操作')
    if(session&&session.expires<now()+120000&&session.refresh){
      try{
        session.pending??=exchange({grant_type:'refresh_token',refresh_token:session.refresh})
        Object.assign(session,await session.pending)
      }catch{sessions.delete(id)}finally{delete session.pending}
    }
    if(!sessions.has(id)||session.expires<=now())return finish(401,{error:'请登录飞书并授权云文档'})
    return finish(200,{access:session.access})
  }
}
function install(server){server.middlewares.use(createBroker())}
export default {name:'linkgo-feishu',configureServer:install,configurePreviewServer:install}
