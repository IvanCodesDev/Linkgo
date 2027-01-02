// Distinguish a signed-in account from blog creation permission. In
// particular AI Studio returns userCreateBlog:false for guests as well.
export function techAccount(platform,body){
  if(!body||typeof body!=='object')return {state:'unknown'}
  // A server may return a JSON error and a cached identity together.
  // Do not infer a signed-in account from that stale identity.
  const rows=[body,body.Data,body.Data?.User,body.result,body.data].filter(row=>row&&typeof row==='object')
  const codes=[body.Code,body.code,...rows.flatMap(row=>[row.errorCode,row.error_code,row.statusCode,row.status_code,row.err_no,row.errno])]
    .map(value=>String(value).trim())
  if(codes.some(code=>['403','429','451'].includes(code)))return {state:'blocked'}
  // These APIs use a business code inside HTTP 200. A precise account
  // error is meaningful there, unlike a 5xx gateway or generic login hint.
  if(codes.includes('500')&&!codes.some(code=>/^5\d\d$/.test(code)&&code!=='500')){
    if(platform==='aistudio'&&String(body.errorCode)==='500'&&body.errorMsg==='用户不存在')return {state:'out'}
    if([body.Message,body.errorMsg,body.message,body.msg].some(v=>typeof v==='string'&&
      /^(?:登录|会话|授权)(?:状态|信息)?已?(?:过期|失效)[。.]?$/.test(v.trim())))return {state:'expired'}
  }
  if(codes.some(code=>/^5\d\d$/.test(code)))return {state:'unknown'}
  if(codes.includes('401')||codes.includes('10010101003')||[body.Message,body.errorMsg,body.message].some(value=>
    typeof value==='string'&&/^(?:用户不存在|未登录|请先登录|user not logged in|unauthorized)$/i.test(value)))return {state:'out'}
  const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
  if(codes.some(code=>/^[45]\d\d$/.test(code))||rows.some(row=>
    [row.ok,row.success,row.Success].some(value=>[false,0,'0','false'].includes(value))||
    [row.error,row.errors,row.Error,row.Errors].some(problem)||
    [row.errno,row.err_no,row.error_code,row.errorCode].some(value=>value!=null&&value!==0&&value!=='0')))return {state:'unknown'}
  let ids=[]
  if(platform==='modelscope'&&body.Code===200&&body.Success===true){
    const profile=body.Data?.User??body.Data
    ids=[profile?.Id,profile?.UserId,profile?.Name,profile?.UserName]
  }else if(platform==='aistudio'&&body.errorCode===0){
    ids=[body.result?.id,body.result?.userId,body.result?.userName]
  }else if(platform==='cnblogs'){
    // The new-post template may omit the author until the first save.
    ids=[body.blogId,body.blogApp,body.userId]
    if(!ids.some(valid)&&(body.postType===1||body.postType===2)&&
      (Object.hasOwn(body,'postBody')||typeof body.isMarkdown==='boolean'))return {state:'in',owner:''}
  }
  function valid(value){
    return typeof value==='number'?Number.isSafeInteger(value)&&value>0:
      typeof value==='string'&&/^[\w.-]{1,128}$/.test(value)&&!/^(?:0+|-\d+|null|undefined|true|false|guest|anonymous|nan|infinity)$/i.test(value)
  }
  const id=ids.find(valid)
  return id?{state:'in',owner:String(id)}:{state:'unknown'}
}

// Serializes independently of the writer for a first-party account review.
// Read only the site's current profile or empty template. No article text,
// profile details, cookies or credentials leave the page.
export async function readTechAccount(site){
  if(location.origin!==site.origin||/^\/(?:aistudio\/)?(?:login|loginmid|signin)(?:\/|$)/.test(location.pathname))return {wrongPage:true}
  try{
    const res=await fetch(site.origin+site.account,{headers:{Accept:'application/json'},
      credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)})
    const wait=!!res.headers?.has?.('retry-after')
    if(res.redirected||!res.ok||res.status===206||res.headers?.has?.('content-range')||wait){
      await res.body?.cancel().catch(()=>{})
      return {failed:true,status:res.status,retryAfter:wait}
    }
    // This function runs by itself in an isolated tab. Bind the cache to
    // the exact account, not a rounded number shared by neighboring IDs.
    const body=typeof res.text==='function'?
      JSON.parse(await res.text(),(key,value,context)=>
        typeof value==='number'&&/^(?:id|Id|userId|UserId|blogId)$/.test(key)&&context?.source?
          (/^[1-9]\d{0,23}$/.test(context.source)?context.source:null):value):
      await res.json()
    const hint=[body.Message,body.message,body.errorMsg,body.msg].filter(v=>typeof v==='string').join(' ')
    const rows=[body,body.Data,body.Data?.User,body.result,body.data].filter(row=>row&&typeof row==='object')
    const codes=[body.Code,body.code,...rows.flatMap(row=>[row.errorCode,row.error_code,row.statusCode,row.status_code,row.err_no,row.errno])]
      .map(value=>String(value).trim())
    if(codes.includes('429')||/请求过于频繁|操作频繁|too many requests/i.test(hint))return {failed:true,status:429}
    if(codes.includes('403')||codes.includes('451')||/访问受限|人机验证|安全验证|captcha|access denied/i.test(hint))
      return {failed:true,status:403}
    // Same HTTP-200 account errors as techAccount. No profile details or
    // server error text need to be sent back from this isolated page.
    const unavailable=codes.find(code=>/^5\d\d$/.test(code)&&code!=='500')
    if(unavailable)return {failed:true,status:Number(unavailable)}
    if(codes.includes('500')){
      if(site.origin==='https://aistudio.baidu.com'&&String(body.errorCode)==='500'&&body.errorMsg==='用户不存在')
        return {failed:true,status:401}
      if([body.Message,body.errorMsg,body.message,body.msg].some(v=>typeof v==='string'&&
        /^(?:登录|会话|授权)(?:状态|信息)?已?(?:过期|失效)[。.]?$/.test(v.trim())))return {failed:true,status:401,expired:true}
      return {failed:true,status:500}
    }
    if(/(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(hint))
      return {failed:true,status:401,expired:true}
    if(codes.includes('401')||codes.includes('10010101003')||/未登[录陆]|请先登[录陆]|not logged in|login required|unauthorized|用户不存在/i.test(hint))
      return {failed:true,status:401}
    const error=codes.find(code=>/^[45]\d\d$/.test(code))
    if(error)return {failed:true,status:Number(error)}
    // Check before reducing the profile to ID fields. A stale ID must not
    // survive the loss of an error marker on a nested user object.
    const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
    if(rows.some(row=>[row.ok,row.success,row.Success].some(value=>[false,0,'0','false'].includes(value))||
      [row.error,row.errors,row.Error,row.Errors].some(problem)||
      [row.errno,row.err_no,row.error_code,row.errorCode].some(value=>value!=null&&value!==0&&value!=='0')))return {invalid:true}
    if(site.origin==='https://www.modelscope.cn'){
      const user=body.Data?.User??body.Data
      return {account:{Code:body.Code,Success:body.Success,
        Data:{Id:user?.Id,UserId:user?.UserId,Name:user?.Name,UserName:user?.UserName}}}
    }
    if(site.origin==='https://aistudio.baidu.com'){
      const user=body.result
      return {account:{errorCode:body.errorCode,errorMsg:body.errorMsg==='用户不存在'?'用户不存在':'',
        result:{id:user?.id,userId:user?.userId,userName:user?.userName}}}
    }
    if(site.origin==='https://i.cnblogs.com'){
      const {blogId,blogApp,userId,postType,isMarkdown}=body
      return {account:{blogId,blogApp,userId,postType,isMarkdown,...(Object.hasOwn(body,'postBody')?{postBody:null}:{})}}
    }
    return {invalid:true}
  }catch(error){return {failed:true,timedOut:error?.name==='TimeoutError'}}
}
