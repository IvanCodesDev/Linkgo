import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'
import {uploadCache} from './uploadCache.js'

const origin='https://dev.primebot.com'
const writer=origin+'/submit/article?source=learn'
const uncertain='启元未确认保存结果，请先核对平台草稿箱'

// The submission page exposes its own authenticated API client. Keep all
// member requests in that page and return only media and draft receipts.
export async function primebotEditor(action, payload) {
  const login='请登录启元机器人开发者社区后继续分发'
  let writing=false
  try {
    if (location.origin!=='https://dev.primebot.com' || location.pathname!=='/submit/article' || new URLSearchParams(location.search).has('edit'))
      throw new Error('启元投稿页未就绪')
    const api=window.__QIYUAN_API__
    if (typeof api!=='function') throw new Error('启元投稿页未就绪')
    if (!window.__QIYUAN_USER__?.userId) throw new Error(login)
    async function request(path,options) {
      const result=await api(path,{...options,retry:0,timeout:45000})
      if (Number(result?.code)===401) throw new Error(login)
      if (result?.code!==200) throw new Error('启元社区：'+String(result?.msg||'请求未成功').slice(0,120))
      return result
    }
    const collection='/api/member/learn/contents'
    if (action==='session') return {ready:true,account:String(window.__QIYUAN_USER__.userId)}
    if (action==='verify') {
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(payload.id)) throw new Error('草稿编号无效')
      const {data}=await request(collection+'/'+payload.id)
      if (String(data?.contentId)!==payload.id || data.title!==payload.title) throw new Error('稿件编号或标题不匹配')
      if (![data.auditStatus,data.publishStatus].includes('draft'))
        throw new Error('平台未确认草稿状态（'+String(data.auditStatus??data.publishStatus??'无状态')+'）')
      const template=html=>{
        const el=document.createElement('template')
        el.innerHTML=html
        return el.content
      }
      const expected=template(payload.html),actual=template(data.body||'')
      // Community sanitization can change HTML serialization and remove
      // highlighting spans. Check text, block structure, links and media in order.
      const shape=root=>Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,ul,ol,li,pre,blockquote,table,tr,th,td,img,br,hr,a,strong,em'),el=>
        [el.tagName,el.tagName==='A'?el.getAttribute('href'):el.tagName==='IMG'?el.getAttribute('alt')||'':''])
      const text=root=>root.textContent.replace(/\r\n?/g,'\n').trim()
      if (text(expected)!==text(actual)) throw new Error('正文文字未完整保存')
      const before=shape(expected),after=shape(actual)
      if (JSON.stringify(before)!==JSON.stringify(after)) {
        const ix=before.findIndex((tag,i)=>JSON.stringify(tag)!==JSON.stringify(after[i]))
        throw new Error('正文排版未完整保存（'+before.slice(ix,ix+6).map(t=>t[0]).join('、')+' → '+after.slice(ix,ix+6).map(t=>t[0]).join('、')+'）')
      }
      const originals=Array.from(expected.querySelectorAll('img'))
      for (const [i,img] of Array.from(actual.querySelectorAll('img')).entries()) {
        const src=img.getAttribute('src')||'',before=originals[i]?.getAttribute('src')
        if (!src || !/^https:\/\//.test(new URL(src,location.origin).href) || src.startsWith('linkgoasset') ||
            (!payload.recovery && new URL(src,location.origin).href!==new URL(before,location.origin).href)) throw new Error('正文图片地址未确认')
      }
      if (!!data.coverUrl!==!!payload.cover || (!payload.recovery && payload.cover && new URL(data.coverUrl,location.origin).href!==payload.cover))
        throw new Error('封面未完整保存')
      const compact=value=>String(value??'').trim().replace(/\s+/g,' ')
      const mismatch=payload.excerpt&&data.summary!==undefined&&compact(data.summary)!==compact(payload.excerpt)
      return {verified:true,...(mismatch?{excerptMismatch:true}:{})}
    }
    if (action==='upload') {
      if (!payload.data.startsWith('data:image/')) throw new Error('启元图片格式无效')
      const blob=await (await fetch(payload.data)).blob()
      if (!blob.size) throw new Error('启元图片为空')
      if (payload.cover && blob.size>3*1024*1024) throw new Error('启元学堂的封面不能超过 3 MB')
      const form=new FormData()
      form.append('file',blob,payload.marker+'.'+blob.type.split('/')[1].split('+')[0])
      const kind=payload.cover?'cover':'image'
      const result=await request('/api/member/learn/upload/'+kind,{method:'POST',body:form})
      const asset=result.data||result
      if (typeof asset.url!=='string' || !asset.url.trim()) throw new Error('启元未返回上传图片的地址')
      const url=new URL(asset.url,location.origin)
      if (url.protocol!=='https:' || url.username || url.password) throw new Error('启元返回的图片地址无效')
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
    writing=true
    const created=await request(collection,{method:'POST',body:{
      type:'article',publishStatus:'draft',title:payload.title,body:payload.html,
      ...(payload.excerpt?{summary:payload.excerpt}:{}),coverUrl:cover?.url||'',coverWidth:cover?.width,coverHeight:cover?.height,
      tagSlugs:[],robotModel:'通用'
    }})
    const id=String(created.data?.contentId??'')
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('缺少草稿编号')
    return {id}
  } catch (error) {
    if (error.message===login || error.statusCode===401 || error.response?.status===401) return {error:login}
    const message=error instanceof Error && !error.response ? error.message : '社区请求未完成'
    return {error:(writing?'启元未确认保存结果，请先核对平台草稿箱。':'')+message}
  }
}

export async function primebotDraft(message,report,checkpoint) {
  const title=message.title.trim()
  if (!title || Array.from(title).length>80) throw new Error('启元学堂标题需为 1 至 80 个字')
  return withDraftTab(writer,async tab=>{
    async function run(action,payload=null) {
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:primebotEditor,args:[action,payload]})
        .catch(()=>{throw new Error(action==='save'?uncertain:'启元投稿页连接已中断')})
      if (!frame?.result) throw new Error(action==='save'?uncertain:'启元投稿页未响应')
      if (frame.result.error) throw new Error(frame.result.error)
      return frame.result
    }
    report(34,'检查启元学堂登录状态')
    let ready
    for (let i=0;i<100;i++) {
      await new Promise(resolve=>setTimeout(resolve,300))
      const page=await chrome.tabs.get(tab.id)
      if (page.status!=='complete' || page.url!==writer) continue
      try {ready=await run('session');break} catch(error) {
        if (error.message!=='启元投稿页未就绪') throw error
      }
    }
    if (!ready) throw new Error('启元投稿页未就绪')
    let html=message.html,cover
    const images=message.verifyOnly?[]:message.images||[]
    const cache=await uploadCache('primebot',message.taskId,ready.account,message.verifyOnly)
    for (const [i,{marker,source}] of images.entries()) {
      const isCover=marker===message.cover
      if (!isCover && !html.includes(marker)) throw new Error('启元稿件缺少图片位置')
      report(40+Math.floor(48*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const data=await imageData(source,{portable:true,maxBytes:isCover?3*1024*1024:undefined})
      const image=await cache.use(data,()=>run('upload',{marker,data,cover:isCover}),isCover?'cover':'body')
      html=html.replaceAll('src="'+marker+'"',()=> 'src="'+image.url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"')
      if (isCover) cover=image
    }
    if (message.cover && !cover && !message.verifyOnly) throw new Error('启元未收到文章封面')
    if(!message.verifyOnly&&ready.account&&(await run('session')).account!==ready.account)throw new Error('启元账号已切换，请确认后重试')
    report(92,message.verifyOnly?'核对启元学堂草稿':'保存启元学堂草稿')
    const id=message.verifyOnly?message.receiptId:(await run('save',{title,html,excerpt:message.excerpt,cover:cover||null})).id
    if(!message.verifyOnly)await checkpoint?.(id)
    await cache.clear().catch(()=>{})
    let check
    try {
      check=await run('verify',{title,html,id,excerpt:message.excerpt,cover:cover?.url||message.cover||'',recovery:!!message.verifyOnly})
    } catch(error) {
      throw Object.assign(new Error(uncertain+'。草稿编号 '+id+'。'+error.message),{receiptId:id})
    }
    return {url:writer+'&edit='+id,...(check?.excerptMismatch?{excerptMismatch:true}:{}),...(message.cover?{coverPlacement:'native'}:{})}
  })
}
