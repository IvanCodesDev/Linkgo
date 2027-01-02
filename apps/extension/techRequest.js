// Serialized by chrome.scripting. Only the worker selects the first-party
// origin and action. Keep anti-CSRF headers, signed PUTs and session cookies
// inside this tab. No request accepts a target URL from a manuscript.
export async function techRequest(site,action,payload){
  const origin=location.origin
  if(origin!==site.origin)return {wrongPage:true}
  const cn=origin==='https://i.cnblogs.com'
  const model=origin==='https://www.modelscope.cn'
  const paddle=origin==='https://aistudio.baidu.com'
  if(!cn&&!model&&!paddle)return {wrongPage:true}
  const checkId=id=>typeof id==='string'&&/^[1-9]\d{0,19}$/.test(id)
  // Some read endpoints encode flags as 0/1 or strings. Inspect only
  // explicit flags on the requested record, never the title or body.
  function draftState(post,id){
    if(String(cn?post.id:paddle?post.blogId:post.Id)!==id)return
    const yes=value=>value===true||value===1||typeof value==='string'&&/^(?:true|1)$/i.test(value)
    const no=value=>value===false||value===0||typeof value==='string'&&/^(?:false|0)$/i.test(value)
    const flags=[post.isDraft,post.IsDraft].filter(value=>value!=null)
    const published=[post.isPublished,post.IsPublished].filter(value=>value!=null)
    if(flags.some(no)||published.some(yes))return {notDraft:true}
    if(!flags.every(yes)||!published.every(no)||cn&&(
      !flags.length&&!published.length||post.isMarkdown!=null&&!yes(post.isMarkdown)))return {invalid:true}
  }
  const fail=(status=0,retryAfter=false)=>{throw {status,retryAfter}}
  const field=(name,value)=>value&&decodeURIComponent(value.match(new RegExp('(?:^|;\\s*)'+name+'=([^;]+)'))?.[1]||'')
  let deferred=false
  function failed(data){
    const no=value=>value===false||value===0||typeof value==='string'&&/^(?:false|0)$/i.test(value)
    const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
    return !data||typeof data!=='object'||Array.isArray(data)||
      [data.ok,data.success,data.Success].some(no)||[data.error,data.Error,data.errors,data.Errors].some(problem)||
      [data.error_code,data.errorCode,data.errno,data.err_no].some(value=>value!=null&&value!==0&&value!=='0')||
      [data.status_code,data.statusCode].some(value=>/^[45]\d\d$/.test(String(value)))
  }
  async function check(response){
    const wait=!!response.headers?.has?.('retry-after')
    const partial=response.status===206||response.headers?.has?.('content-range')
    // Even a gateway that returns HTML as a 2xx may ask us to wait. Keep
    // a real save ID if present, but do not poll it during the cooldown.
    if(response.redirected||!response.ok||partial||wait&&action!=='save'){
      await response.body?.cancel().catch(()=>{})
      fail(response.status,wait)
    }
    deferred=wait
  }
  async function api(path,data){
    const headers={Accept:'application/json'}
    const options={credentials:'include',cache:'no-store',redirect:'error',headers,signal:AbortSignal.timeout(35000)}
    const multipart=data instanceof FormData
    if(data!==undefined){
      options.method='POST'
      if(!multipart)headers['Content-Type']='application/json'
      options.body=multipart?data:JSON.stringify(data)
      if(path.startsWith('/')){
        const cookies=document.cookie
        const xsrf=field(model?'xsrf':'XSRF-TOKEN',cookies)
        const csrf=model&&field('csrf_token',cookies)
        if(xsrf)headers['X-XSRF-TOKEN']=xsrf
        if(csrf)headers['X-CSRF-TOKEN']=csrf
      }
    }
    const response=await fetch(path.startsWith('/')?origin+path:path,options)
    await check(response)
    // Numeric draft IDs can exceed JS integer precision. Inspect only ID
    // tokens, never replace text in the article or a stringified document.
    // Older engines without source access must still reject unsafe numbers.
    const result=(action==='save'||action==='read')&&typeof response.text==='function'?
      JSON.parse(await response.text(),(key,value,context)=>
        typeof value==='number'&&/^(?:id|Id|blogId)$/.test(key)&&context?.source?
          (/^[1-9]\d{0,19}$/.test(context.source)?context.source:null):value):
      await response.json()
    if(!result||typeof result!=='object')fail()
    // Some endpoints signal a cooldown or a login wall inside HTTP 200.
    // Inspect only the envelope. Titles, summaries and article bodies can
    // legitimately discuss these same errors and must never affect the check.
    const rows=[result,result.Data,result.data,result.result].filter(row=>row&&typeof row==='object'&&!Array.isArray(row))
    const codes=[result.Code,result.code,...rows.flatMap(row=>[row.errorCode,row.error_code,row.statusCode,row.status_code,row.err_no,row.errno])]
      .map(value=>String(value).trim())
    const hints=[result.Message,result.errorMsg,result.message,result.msg]
      .filter(v=>typeof v==='string'&&!/^https?:\/\//i.test(v)).map(v=>v.trim()).join(' ')
    if(codes.includes('429')||/请求过于频繁|操作频繁|too many requests/i.test(hints))fail(429)
    const denied=codes.some(c=>c==='403'||c==='451')||/访问受限|人机验证|安全验证|captcha|access denied/i.test(hints)
    const login=codes.includes('401')||codes.includes('10010101003')||
      /未登[录陆]|请(?:先|重新)登[录陆]|用户不存在|(?:登录|会话|授权).{0,5}(?:过期|失效)|not logged in|unauthorized|login required|(?:session|login) (?:has )?expired/i.test(hints)
    // Never infer permission to replay a save from a contradictory reply.
    if(action==='save'&&(denied||login)&&(result.id||result.Data?.Id||result.result?.blogId))fail()
    if(denied)fail(403)
    if(login)fail(401)
    const error=codes.find(c=>/^[45]\d\d$/.test(c))
    if(error)fail(action==='save'?0:Number(error),!!response.headers?.has?.('retry-after'))
    if(!rows.length||rows.some(failed))fail()
    if(model){
      if(result.Code!==200||result.Success!==true||!result.Data)fail()
      return result.Data
    }
    if(paddle){
      if(result.errorCode!==0||result.result==null)fail()
      return result.result
    }
    return result
  }
  async function image(){
    const {data,index}=payload
    const mime=data.match(/^data:(image\/(?:png|gif|jpeg|webp));base64,/i)?.[1]
    if(!mime||!Number.isSafeInteger(index))fail()
    // Avoid a temporary array of millions of one-character strings on
    // older Chromium versions when uploading a full-size screenshot.
    const encoded=data.slice(data.indexOf(',')+1)
    let bytes
    if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
    else{
      const binary=atob(encoded)
      bytes=new Uint8Array(binary.length)
      for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
    }
    const name='linkgo-'+index+'.'+mime.split('/')[1].replace('jpeg','jpg')
    const file=new Blob([bytes],{type:mime})
    // Validate the exact upload bytes before requesting storage or sending
    // a file. Only the native rich editor needs the original dimensions.
    let width,height
    if(typeof createImageBitmap==='function'){
      let bitmap
      try{
        bitmap=await createImageBitmap(file,model?{}:{resizeWidth:1,resizeHeight:1})
        if(!bitmap.width||!bitmap.height)return {badImage:true}
        if(model){width=bitmap.width;height=bitmap.height}
      }catch{return {badImage:true}}
      finally{bitmap?.close()}
    }
    if(model){
      const Type='RACE_IMAGE'
      const result=await api('/api/v1/rm/uploadUrl',{Type,FileName:name})
      const put=new URL(result.UploadUrl)
      if(put.protocol!=='https:'||put.port||put.username||put.password||put.hash||put.pathname==='/'||
        !/^(?:[\w-]+\.)+(?:aliyuncs\.com|modelscope\.cn)$/.test(put.hostname))fail()
      // A re-signed upload URL can still overwrite an earlier file. Keep
      // only the object digest outside the page, not its upload credentials.
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(put.origin+put.pathname))
      const objectDigest=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
      if(payload.reserved?.includes(objectDigest))return {duplicate:true}
      const response=await fetch(put.href,{method:'PUT',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/octet-stream','x-oss-meta-author':'aliy'},body:file,signal:AbortSignal.timeout(45000)})
      await check(response)
      // OSS normally returns an empty acknowledgement. A proxy can send
      // a login page or a structured error with an otherwise successful
      // status. Never resolve and cache that object as a finished upload.
      if(response.status!==204){
        if(/html/i.test(response.headers?.get?.('content-type')))fail()
        const text=(await response.text()).trim()
        if(text&&!/^(?:ok|success)$/i.test(text)){
          if(!text.startsWith('{'))fail()
          const receipt=JSON.parse(text)
          for(const row of [receipt,receipt.data,receipt.Data,receipt.result]){
            if(row==null)continue
            if(failed(row)||[row.code,row.Code,row.statusCode,row.status_code]
              .some(value=>value!=null&&!/^(?:0+|200|201|204)$/.test(String(value)))||
              /^(?:[45]\d\d|failed?|error|denied)$/i.test(row.status)||
              [row.Message,row.message,row.msg].some(value=>/拒绝|失败|登录|denied|forbidden|failed|unauthorized/i.test(value)))fail()
          }
        }
      }
      const link=await api('/api/v1/rm/downloadUrl',{Type,FileUrl:put.origin+put.pathname})
      const url=link.DownloadUrl?.split('?')[0]
      return {url,width,height,objectDigest}
    }
    const form=new FormData()
    form.append(cn?'image':'file',file,name)
    if(paddle){
      const saved=await api('/llm/storage/upload/image',form)
      return {url:typeof saved==='string'?saved:saved.url}
    }
    const saved=await api('https://upload.cnblogs.com/v2/images/cors-upload',form)
    return {url:saved.url??saved.imageUrl??saved.data?.url??saved.data?.imageUrl??
      (typeof saved.data==='string'?saved.data:undefined)??saved.message}
  }
  try{
    if(action==='permission'&&paddle)return {allowed:(await api('/llm/blogs/user/permission')).userCreateBlog===true}
    if(action==='image')return await image()
    if(action==='save'){
      const saved=id=>deferred?{id,deferred:true}:{id}
      const {title,content,cover,excerpt}=payload
      if(!title?.trim()||!content?.trim())return {invalid:true}
      if(cn){
        // Always a new unpublished post. Never reuse an ID from the editor,
        // a previous job, or a restored site autosave.
        const result=await api('/api/posts',{
          id:null,postType:1,accessPermission:0,title,postBody:content,isMarkdown:true,
          isDraft:true,isPublished:false,inSiteCandidate:false,inSiteHome:false,
          displayOnHomePage:false,isAllowComments:true,includeInMainSyndication:false,
          categoryIds:null,blogTeamIds:null,tags:null,description:excerpt||'',autoDesc:null,
          datePublished:new Date().toISOString()
        })
        return saved(result.id)
      }
      if(paddle){
        const result=await api('/llm/blogs/draft/save',{title,content,coverUrl:cover||'',columnId:0,tags:[],isHighlight:false})
        return saved(result.blogId)
      }
      // The console's "save draft" form sends ContentDraft. No publish or
      // review operation is part of this path.
      const form=new FormData()
      for(const [key,value] of Object.entries({Type:2,IsCourse:0,GmtUpdated:Math.floor(Date.now()/1000),
        Title:title,ContentDraft:content,Description:excerpt||'',ImageUrl:cover||'',
        Domains:'[]',Subjects:'[]',RelatedDataset:'[]',RelatedModel:'[]',RelatedPaper:'[]',RelatedStudio:'[]'}))
        form.append(key,String(value))
      return saved((await api('/api/v1/articles',form)).Id)
    }
    if(action==='read'&&checkId(payload.id)){
      const id=payload.id
      if(cn){
        const post=await api('/api/posts/'+id)
        return draftState(post,id)??{id:post.id,title:post.title,content:post.postBody,excerpt:post.description}
      }
      if(paddle){
        const post=await api('/llm/blogs/draft/'+id)
        return draftState(post,id)??{id:post.blogId,title:post.title,content:post.content,cover:post.coverUrl}
      }
      const records=(await api('/api/v1/articles/console/'+id)).Articles
      const matches=Array.isArray(records)&&records.filter(row=>String(row?.Id)===id)
      if(!matches||matches.length!==1)return {invalid:true}
      const item=matches[0]
      if(failed(item))fail()
      const state=draftState(item,id)
      if(state)return state
      if(!item.ContentDraft)return {invalid:true}
      const content=Array.isArray(item.ContentDraft)?JSON.stringify(item.ContentDraft):item.ContentDraft
      return {id:item.Id,title:item.Title,content,cover:item.ImageUrl,excerpt:item.Desc??item.Description}
    }
    return {invalid:true}
  }catch(error){
    return {failed:true,status:Number(error?.status)||0,retryAfter:!!error?.retryAfter||deferred,timedOut:error?.name==='TimeoutError'}
  }
}
