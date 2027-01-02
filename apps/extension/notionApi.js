// Only trusted extension pages and the worker can read storage.session.
const key='linkgo.notion.connection'
const login='请连接 Notion 后继续'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

export function notionId(value){
  if(typeof value!=='string'||!/^([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value))throw Error('Notion 页面编号无效')
  return value.replaceAll('-','').toLowerCase()
}

export function parentId(value){
  if(!value)return 'private'
  let url
  try{url=new URL(value)}catch{throw Error('请粘贴完整的 Notion 父页面链接')}
  if(url.protocol!=='https:'||url.username||url.password||url.port||
    !/(^|\.)notion\.(so|com|site)$/.test(url.hostname)||url.searchParams.getAll('p').length>1)
    throw Error('请使用明确的 Notion 页面链接')
  if(url.searchParams.has('p'))return notionId(url.searchParams.get('p'))
  return notionId(url.pathname.replace(/\/$/,'').match(/(?:^|[/-])([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i)?.[1])
}

export function notionApi(token){
  let next=0
  return async function call(path,body,method=body?'POST':'GET'){
    const form=body instanceof FormData
    for(let i=0;;i++){
      if(next>Date.now())await pause(next-Date.now())
      next=Date.now()+350
      let response
      try{
        response=await fetch('https://api.notion.com/v1/'+path,{
          method,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000),
          headers:{Authorization:'Bearer '+token,'Notion-Version':'2026-12-01',...(!form?{'Content-Type':'application/json'}:{})},
          body:form?body:JSON.stringify(body)
        })
      }catch{
        if(method==='GET'&&i===0)continue
        throw Error('Notion 请求超时或网络不可用')
      }
      // Retrying a write can create another page or append the same batch
      // twice. Only retry reads and never shorten the requested pause.
      const retryAfter=response.headers.get('Retry-After')
      if(method==='GET'&&i<2&&(response.status===429||response.status>=500)){
        const seconds=retryAfter===null?1:/^\d+$/.test(retryAfter)?Number(retryAfter):Infinity
        if(seconds<=15){await pause(Math.max(1,seconds)*1000);continue}
      }
      if(!response.ok||response.status===206||response.headers.has('Content-Range')||retryAfter!==null){
        const detail={401:login,403:'没有 Notion 访问权限，请核对令牌和目标位置',404:'Notion 页面不存在或当前令牌无权访问',
          400:'Notion 未接受请求，请检查内容和保存位置',413:'内容超过 Notion 的单次请求限制',429:'Notion 请求过于频繁，请稍后再试'}
        const error=Error(detail[response.status]||'Notion 请求失败（HTTP '+response.status+'）')
        error.rejected=response.status>=400&&response.status<500&&response.status!==408
        throw error
      }
      const result=await response.json().catch(()=>null)
      if(!result||typeof result!=='object'||Array.isArray(result)||result.object==='error'||result.error||
        result.errors?.length||[result.ok,result.success].some(v=>[false,0,'false','0'].includes(v))||
        [result.code,result.statusCode,result.errorCode].some(v=>v!=null&&!/^(?:0+|200|201)$/.test(String(v))))
        throw Error('未收到有效的 Notion 回执')
      return result
    }
  }
}

export async function readConnection(){
  return (await chrome.storage.session.get(key))[key]
}
export async function disconnect(){await chrome.storage.session.remove(key)}

export async function destination(call,id){
  const user=await call('users/me')
  const name=[user.bot?.workspace_name,user.bot?.owner?.user?.name].filter(Boolean).join(' · ')||user.name||'Notion'
  const account=notionId(user.id)+':'+(user.bot?.workspace_id||'')
  let label='私人页面'
  if(id!=='private'){
    const page=await call('pages/'+notionId(id))
    if(notionId(page.id)!==id||page.in_trash||page.archived)throw Error('请选择可用的 Notion 父页面')
    const title=Object.values(page.properties||{}).find(p=>p.type==='title')?.title
    label=title?.map(t=>t.plain_text).join('').trim()||'未命名页面'
  }
  return {account,id,label:name+' / '+label}
}

export async function saveConnection(token,link){
  if(!token||!/^[a-zA-Z0-9._-]{10,512}$/.test(token))throw Error('请填写有效的个人访问令牌')
  const target=await destination(notionApi(token),parentId(link))
  await chrome.storage.session.set({[key]:{token,target}})
  return target
}

export async function connected(){
  const record=await readConnection()
  if(!record)throw Error(login)
  const call=notionApi(record.token)
  const target=await destination(call,record.target.id)
  if(target.account!==record.target.account)throw Error('Notion 账号已切换，请重新连接')
  return {call,target}
}
