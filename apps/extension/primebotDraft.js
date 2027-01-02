import {draftDocumentReady,draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkedArticleUploads,uploadCache} from './uploadCache.js'

const origin='https://dev.primebot.com'
const writer=origin+'/submit/article?source=learn'
const uncertain='启元未确认保存结果，请先核对平台草稿箱'

// The submission page exposes its own authenticated API client. Keep all
// member requests in that page and return only media and draft receipts.
export async function primebotEditor(action, payload) {
  const login='请登录启元机器人开发者社区后继续分发'
  const switched='启元账号已切换，请确认后重试'
  const identifier=value=>{
    if(Number.isSafeInteger(value)&&value>0)return String(value)
    return typeof value==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(value)&&!/^(?:0+|undefined|null|false|true)$/i.test(value)?value:''
  }
  const account=()=>identifier(window.__QIYUAN_USER__?.userId)
  const template=html=>{
    const el=document.createElement('template')
    el.innerHTML=html
    return el.content
  }
  function assetUrl(value){
    if(typeof value!=='string'||!/^(?:https:\/\/|\/)/i.test(value.trim()))return
    let url
    try{url=new URL(value,location.origin)}catch{return}
    if(url.protocol!=='https:'||url.username||url.password||url.pathname==='/')return
    return url
  }
  // Retain a single digest, never a signed CDN URL or article body. A
  // refreshed signature must not invalidate the same ordered objects.
  async function mediaProof(root,cover){
    const key=(raw,label)=>{
      const url=assetUrl(raw)
      if(!url)throw Error(label+'地址未确认')
      url.hash=''
      for(const name of [...url.searchParams.keys()]){
        if(/^(?:x-(?:oss|amz)-.+|signature|expires|sign|token|auth_key)$/i.test(name))url.searchParams.delete(name)
      }
      return url.href
    }
    const keys=Array.from(root?.querySelectorAll('img')??[],(img,i)=>key(img.getAttribute('src'),'正文第 '+(i+1)+' 张图片'))
    if(!keys.length&&!cover)return
    const ordered=JSON.stringify([keys,cover?key(cover,'封面'):''])
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ordered))
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  }
  let writing=false
  try {
    if (location.origin!=='https://dev.primebot.com' || location.pathname!=='/submit/article' || new URLSearchParams(location.search).has('edit'))
      throw new Error('启元投稿页未就绪')
    const api=window.__QIYUAN_API__
    if (typeof api!=='function') throw new Error('启元投稿页未就绪')
    const owner=account()
    if(!owner){
      if(window.__QIYUAN_USER__?.userId)throw Error('启元未能确认账号编号')
      throw new Error(login)
    }
    const sameAccount=()=>{
      if(account()!==owner||payload?.account&&owner!==payload.account)throw Error(switched)
    }
    async function request(path,options) {
      sameAccount()
      const result=await api(path,{...options,retry:0,timeout:45000})
      if(!writing)sameAccount()
      const rows=[result,result?.data].filter(row=>row&&typeof row==='object')
      const errors=rows.flatMap(row=>[row.errorCode,row.error_code,row.errCode,row.errno,row.err_no])
      const status=rows.flatMap(row=>[row.statusCode,row.status_code])
      const codes=[result?.code,...errors,...status].map(String)
      if(codes.includes('429'))throw Error('启元请求过于频繁，请稍后重试')
      if(codes.some(code=>/^5\d\d$/.test(code)))throw Error('启元服务暂不可用，请稍后重试')
      if(codes.includes('401')&&!result?.data?.contentId)throw Error(login)
      const no=value=>value===false||value===0||typeof value==='string'&&/^(?:false|0)$/i.test(value)
      const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
      if(![200,'200'].includes(result?.code)||
        errors.some(code=>code!=null&&code!==0&&code!=='0')||
        status.some(code=>code!=null&&![0,'0',200,'200',201,'201'].includes(code))||
        rows.some(row=>no(row.ok)||no(row.success)||problem(row.error)||problem(row.errors)))
        throw Error('启元社区未确认请求结果')
      return result
    }
    const collection='/api/member/learn/contents'
    if (action==='session') return {ready:true,account:owner}
    if (action==='verify') {
      if (!identifier(payload.id)||typeof payload.id!=='string') throw new Error('草稿编号无效')
      const {data}=await request(collection+'/'+payload.id)
      if (identifier(data?.contentId)!==payload.id || data.title!==payload.title) throw new Error('稿件编号或标题不匹配')
      if ((data.publishStatus??data.auditStatus)!=='draft')
        throw new Error('平台未确认草稿状态（'+String(data.publishStatus??data.auditStatus??'无状态')+'）')
      if (typeof data.body!=='string'||!data.body.trim())throw Error('未读到草稿正文')
      const expected=template(payload.html),actual=template(data.body||'')
      // Community sanitization can change HTML serialization and remove
      // highlighting spans. Check text, block structure, links and media in order.
      const shape=root=>{
        let offset=0
        // Compare both ends of each block and link. Moving text between
        // adjacent cells can preserve the concatenated text and tag order.
        const list=[],open=[],walk=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
        const close=()=>{open.pop().entry[3]=offset}
        for(let el=walk.nextNode();el;el=walk.nextNode()){
          while(open.length&&!open.at(-1).el.contains(el))close()
          if(el.nodeType===3){offset+=el.data.replace(/\r\n?/g,'\n').length;continue}
          const style=el.style
          if(el.hidden||style&&(style.display==='none'||['hidden','collapse'].includes(style.visibility)||
            style.opacity==='0'||style.contentVisibility==='hidden'))throw Error('草稿含隐藏内容，请检查正文排版')
          if(!el.matches('h1,h2,h3,h4,h5,h6,p,ul,ol,li,pre,blockquote,table,tr,th,td,img,br,hr,a,strong,em'))continue
          const attribute=el.tagName==='A'?el.getAttribute('href'):el.tagName==='IMG'?el.getAttribute('alt')||'':
            el.matches('td,th')?[el.colSpan,el.rowSpan]:''
          const entry=[el.tagName,attribute,offset]
          list.push(entry)
          open.push({el,entry})
        }
        while(open.length)close()
        return list
      }
      const text=root=>root.textContent.replace(/\r\n?/g,'\n').trim()
      if (text(expected)!==text(actual)) throw new Error('正文文字未完整保存')
      const before=shape(expected),after=shape(actual)
      if (JSON.stringify(before)!==JSON.stringify(after)) {
        const diff=before.findIndex((tag,i)=>JSON.stringify(tag)!==JSON.stringify(after[i]))
        const ix=diff<0?before.length:diff
        throw new Error('正文排版未完整保存（'+before.slice(ix,ix+6).map(t=>t[0]).join('、')+' → '+after.slice(ix,ix+6).map(t=>t[0]).join('、')+'）')
      }
      if (!!data.coverUrl!==!!payload.cover) throw new Error('封面未完整保存')
      const observed=await mediaProof(actual,data.coverUrl)
      const submitted=payload.recovery?payload.mediaDigest:await mediaProof(expected,payload.cover)
      if((submitted||!payload.recovery)&&submitted!==observed)throw Error('正文配图或封面与原稿不符')
      sameAccount()
      const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
      const mismatch=payload.excerpt&&compact(data.summary)!==compact(payload.excerpt)
      return {verified:true,...(mismatch?{excerptMismatch:true}:{})}
    }
    if (action==='upload') {
      // A strict connect-src policy may prevent even a local data: fetch.
      const header=/^data:(image\/(?:jpeg|png|gif|webp));base64,/i.exec(payload.data)
      if (!header) throw new Error('启元图片格式无效')
      const encoded=payload.data.slice(header[0].length)
      let bytes
      if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
      else{
        const raw=atob(encoded)
        bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      }
      const blob=new Blob([bytes],{type:header[1]})
      if (!blob.size) throw new Error('启元图片为空')
      if (payload.cover && blob.size>3*1024*1024) throw new Error('启元学堂的封面不能超过 3 MB')
      const form=new FormData()
      form.append('file',blob,payload.marker+'.'+blob.type.split('/')[1].split('+')[0])
      const kind=payload.cover?'cover':'image'
      const result=await request('/api/member/learn/upload/'+kind,{method:'POST',body:form})
      const asset=result.data||result
      if (typeof asset.url!=='string' || !asset.url.trim()) throw new Error('启元未返回上传图片的地址')
      const url=assetUrl(asset.url)
      if (!url) throw new Error('启元返回的图片地址无效')
      let {width,height}=asset
      if (payload.cover && !(width>0 && height>0)) {
        const bitmap=await createImageBitmap(blob)
        width=bitmap.width
        height=bitmap.height
        bitmap.close()
      }
      return {url:url.href,width,height}
    }
    if (action!=='save') throw new Error('不支持的启元草稿操作')
    const cover=payload.cover
    const mediaDigest=await mediaProof(/<img\b/i.test(payload.html)?template(payload.html):null,cover?.url)
    sameAccount()
    writing=true
    const created=await request(collection,{method:'POST',body:{
      type:'article',publishStatus:'draft',title:payload.title,body:payload.html,
      ...(payload.excerpt?{summary:payload.excerpt}:{}),coverUrl:cover?.url||'',coverWidth:cover?.width,coverHeight:cover?.height,
      tagSlugs:[],robotModel:'通用'
    }})
    const id=identifier(created.data?.contentId)
    if (!id) throw new Error('缺少草稿编号')
    return {id,...(mediaDigest?{mediaDigest}:{})}
  } catch (error) {
    if (error.message===login || error.statusCode===401 || error.response?.status===401) return {error:login}
    const message=error instanceof Error && !error.response ? error.message : '社区请求未完成'
    return {error:(writing?'启元未确认保存结果，请先核对平台草稿箱。':'')+message}
  }
}

export async function primebotDraft(message,report,checkpoint) {
  const title=message.title.trim()
  if (!title || Array.from(title).length>80) throw new Error('启元学堂标题需为 1 至 80 个字')
  const images=message.verifyOnly?[]:message.images??[]
  const render=message.verifyOnly?null:articlePicturePlan('启元',{
    html:message.html,markdown:message.markdown===''?undefined:message.markdown,images,cover:message.cover
  })
  let pinned,owner
  const work=async(tab,transfers)=>{
    async function run(action,payload=null) {
      const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:primebotEditor,args:[action,payload]},
        action==='session'?10000:65000,'启元投稿页未响应').catch(error=>{
          if(action==='save')throw new Error(uncertain)
          if(error.pageTimeout)throw error
          throw new Error('启元投稿页连接已中断')
        })
      if (!frame?.result) throw new Error(action==='save'?uncertain:'启元投稿页未响应')
      if (frame.result.error) throw new Error(frame.result.error)
      return frame.result
    }
    report(34,'检查启元学堂登录状态')
    async function connect(next){
      tab=next
      let ready,guests=0
      for (let i=0;i<100;i++) {
        await new Promise(resolve=>setTimeout(resolve,300))
        const page=await chrome.tabs.get(tab.id)
        if (page.url!==writer||!await draftDocumentReady(tab.id,page,origin)){guests=0;continue}
        try {ready=await run('session');break} catch(error) {
          if(error.message.startsWith('请登录启元')&&++guests<9)continue
          if (error.message!=='启元投稿页未就绪') throw error
          guests=0
        }
      }
      if (!ready?.ready||!ready.account) throw new Error('启元投稿页未就绪')
      return ready
    }
    const ready=await connect(tab)
    if(owner&&owner!==ready.account)throw Error('启元账号已切换，请切回原账号后重试')
    owner=ready.account
    if(pinned)return check(pinned)
    let cover
    const links=new Map()
    const cache=await uploadCache('primebot',message.taskId,ready.account,message.verifyOnly)
    const upload=checkedArticleUploads(cache,'启元',images.length)
    const transfer=transfers(owner,images.length,report,async next=>(await connect(next)).account)
    for (const [i,{marker,source}] of images.entries()) {
      const isCover=marker===message.cover
      report(40+Math.floor(48*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const data=await imageData(source,{portable:true,maxBytes:isCover?3*1024*1024:undefined})
      const image=await upload(data,i+1,()=>transfer(i,()=>run('upload',{marker,data,cover:isCover,account:ready.account})),isCover?'cover':'body')
      links.set(marker,image.url)
      if (isCover) cover=image
    }
    const html=message.verifyOnly?message.html:render(links).html
    if(!message.verifyOnly&&ready.account&&(await run('session')).account!==ready.account)throw new Error('启元账号已切换，请确认后重试')
    upload.assertFresh()
    report(92,message.verifyOnly?'核对启元学堂草稿':'保存启元学堂草稿')
    const {id,mediaDigest}=message.verifyOnly?{id:message.receiptId,mediaDigest:message.mediaDigest}:
      await run('save',{title,html,excerpt:message.excerpt,cover:cover||null,account:ready.account})
    if(!message.verifyOnly)await checkpoint?.(id,undefined,mediaDigest)
    await cache.clear().catch(()=>{})
    pinned={title,html,id,mediaDigest,account:ready.account,excerpt:message.excerpt,
      cover:cover?.url||message.cover||'',recovery:!!message.verifyOnly}
    return check(pinned)

    async function check(proof){
      try{
        const checked=await run('verify',proof)
        if(checked.verified!==true)throw Error('未读到完整的草稿内容')
        return {url:writer+'&edit='+proof.id,...(checked.excerptMismatch?{excerptMismatch:true}:{}),...(message.cover?{coverPlacement:'native'}:{})}
      }catch(error){
        if(error.pageTimeout)throw error
        throw Object.assign(Error(uncertain+'。草稿编号 '+proof.id+'。'+error.message),{receiptId:proof.id})
      }
    }
  }
  try{return await withUploadTab(writer,work)}
  catch(error){
    if(!pinned||!error.pageTimeout)throw error
    report(95,'重新载入启元学堂并核对原稿')
    try{return await withDraftTab(writer,work)}
    catch(retry){
      if(!retry.pageTimeout)throw retry
      throw Object.assign(Error(uncertain+'。草稿编号 '+pinned.id+'，核对页面未响应'),{receiptId:pinned.id})
    }
  }
}
