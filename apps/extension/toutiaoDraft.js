import {withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'
import {uploadCache,verifyDraftAccount} from './uploadCache.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {checkExcerpt} from './draftExcerpt.js'

const writer='https://mp.toutiao.com/profile_v4/graphic/publish'
const login='请登录头条号后继续分发'
const uncertain='头条号未确认保存，请先核对平台草稿箱'

// Runs in the author's writing tab. Restrict requests to the specific media
// and draft operations used here; no session data leaves the editor.
export async function toutiaoEditor(action,payload) {
  const loginMessage='请登录头条号后继续分发'
  const unknown='头条号未确认保存，请先核对平台草稿箱'
  let writing=false
  try {
    if (location.origin!=='https://mp.toutiao.com' || location.pathname!=='/profile_v4/graphic/publish' || new URLSearchParams(location.search).has('pgc_id'))
      throw new Error('头条号写作页未就绪')
    async function request(path,options={}) {
      const response=await fetch(path,{credentials:'same-origin',signal:AbortSignal.timeout(45000),...options})
      if (response.status===401 || /\/auth\/page\/login/.test(response.url)) throw new Error(loginMessage)
      if (response.status===403) throw new Error('头条号拒绝操作（HTTP 403）')
      if (!response.ok) throw new Error('头条号请求失败（HTTP '+response.status+'）')
      const raw=await response.text()
      // Some responses encode the 64-bit article ID as a JSON number.
      const json=JSON.parse(raw.replace(/("(?:pgc_id|id|user_id|media_id)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'))
      if (/未登录|请先登录|登录已失效|not logged in/i.test(String(json.message||json.msg||''))) throw new Error(loginMessage)
      return json
    }
    if (action==='session') {
      const me=await request('/mp/agw/media/get_media_info')
      if (!me.data?.user?.id && !me.data?.user?.user_id && !me.data?.media?.id && !me.data?.user_id && !me.data?.media_id && !me.data?.screen_name && !me.data?.name)
        throw new Error('头条号未确认创作者身份')
      const author=me.data?.user
      const local=author?.id && [false,0,'0'].includes(author.draft_to_cloud)
      const account=me.data.media?.id||me.data.media_id||author?.id||author?.user_id||me.data.user_id
      return {ready:true,localAuthor:local?String(author.id):null,account:account?String(account):null}
    }
    if (action==='upload') {
      if (!payload.data.startsWith('data:image/')) throw new Error('头条号图片格式无效')
      const blob=await (await fetch(payload.data)).blob()
      const form=new FormData()
      form.append('upfile',blob,'linkgo.'+blob.type.split('/')[1].split('+')[0])
      const result=await request('/mp/agw/article_material/photo/upload_picture?type=ueditor&action=uploadimage&encode=utf-8',{method:'POST',body:form})
      const item=result.data??result
      const uri=item.origin_web_uri||item.web_uri||item.original
      const url=item.origin_web_url||item.web_url||item.url
      if ((item.state && item.state!=='SUCCESS') || !uri || !url || !/^https:\/\//.test(url))
        throw new Error('头条号未确认图片上传：'+String(item.message||item.state||'未返回图片地址').slice(0,90))
      let width=Number(item.width),height=Number(item.height)
      if (!(width>0 && height>0)) {
        const bitmap=await createImageBitmap(blob)
        width=bitmap.width;height=bitmap.height;bitmap.close()
      }
      return {uri,url,width,height}
    }
    if (action!=='save') throw new Error('不支持的头条号草稿操作')
    const body=document.createElement('template')
    body.innerHTML=payload.html
    const assets=new Map(payload.assets)
    for (const img of body.content.querySelectorAll('img')) {
      const asset=assets.get(img.getAttribute('src'))
      if (!asset) throw new Error('头条号正文图片缺少上传回执')
      img.src=asset.url
      img.setAttribute('web_uri',asset.uri)
      img.setAttribute('img_width',asset.width)
      img.setAttribute('img_height',asset.height)
    }
    const cover=assets.get(payload.cover)
    if (payload.cover && !cover) throw new Error('头条号缺少封面上传回执')
    const covers=cover?[{id:0,url:cover.url,uri:cover.uri,origin_uri:cover.uri,ic_uri:'',thumb_width:cover.width,thumb_height:cover.height}]:[]
    // The writer selects its own per-account local draft box when cloud drafts
    // are disabled. Its LOCAL identifiers reopen in the same Chrome profile.
    if (payload.localAuthor) {
      const key='LocalDraft: '+payload.localAuthor
      const id=await navigator.locks.request('linkgo-toutiao-'+key,()=>{
        const entries=JSON.parse(localStorage.getItem(key)??'[]')
        if (!Array.isArray(entries)) throw new Error('无法读取头条号本机草稿箱')
        let now=Date.now()
        while (entries.some(entry=>entry.gid==='LOCAL'+now)) now++
        const gid='LOCAL'+now
        const record={gid,update_time:Math.round(now/1000),draft_type:2,title:payload.title,content:body.innerHTML,
          abstract:payload.excerpt||body.content.textContent||'',extra:{form:{title:payload.title,...(payload.excerpt?{abstract:payload.excerpt}:{}),coverType:cover?2:1,coverList:covers}},
          cover_image:{image_uri:cover?.uri||'',image_url:cover?.url||''}}
        localStorage.setItem(key,JSON.stringify([record,...entries]))
        return gid
      })
      return {id}
    }
    const form=new URLSearchParams({save:'0',source:'29',article_type:'0',article_ad_type:'2',from_diagnosis:'0',
      origin_debut_check_pgc_normal:'0',tree_plan_article:'0',title:payload.title,content:body.innerHTML,
      extra:JSON.stringify({content_source:100000000402}),timer_status:'0',entrance:'',
      pgc_feed_covers:JSON.stringify(covers),pgc_feed_cover:cover?'1':'0'})
    if(payload.excerpt)form.set('abstract',payload.excerpt)
    writing=true
    const path='/mp/agw/article/publish?source=mp&type=article&aid=1231'
    const result=globalThis.Garr?.network?.post
      ?await globalThis.Garr.network.post(path,Object.fromEntries(form))
      :await request(path,{method:'POST',body:form})
    if (Number(result.code||result.err_no||result.error_code||0)) {
      writing=false
      throw new Error('头条号未保存草稿（'+(result.code||result.err_no||result.error_code)+'）：'+String(result.reason||result.message||result.msg||'平台未说明原因').slice(0,160))
    }
    const rawId=result.data?.pgc_id
    const id=typeof rawId==='number' && !Number.isSafeInteger(rawId)?'':String(rawId??'')
    if (!/^[1-9]\d{0,24}$/.test(id))
      throw new Error('平台未返回有效草稿编号')
    return {id}
  } catch(error) {
    if (error.message===loginMessage) return {error:loginMessage}
    const detail=error instanceof TypeError || error instanceof SyntaxError?'请求未完成':error.message
    return {error:(writing?unknown+'。':'')+detail}
  }
}

export async function verifyInWriter(expected) {
  const normalize=s=>s.replace(/[\s\u200b\ufeff]+/g,'')
  const template=document.createElement('template')
  template.innerHTML=expected.html
  // The writer renders code in embedded editors and adds list markers
  // and table controls. Compare each semantic cell/line in reading order.
  const blocks=[]
  function collect(node){
    if(node.nodeType===3||node.matches?.('pre,h1,h2,h3,h4,h5,h6')){
      for(const line of (node.textContent||'').split('\n')){
        const value=normalize(line)
        if(value)blocks.push(value)
      }
    }else for(const child of node.childNodes)collect(child)
  }
  collect(template.content)
  const headingSelector='h1,h2,h3,h4,h5,h6'
  const headings=Array.from(template.content.querySelectorAll(headingSelector))
  const expectedCount=template.content.querySelectorAll('img').length
  let pending='标题和正文编辑器尚未载入'
  for (let i=0;i<80;i++) {
    await new Promise(resolve=>setTimeout(resolve,300))
    const title=document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"]')
    const body=document.querySelector('.ProseMirror[contenteditable=true]')
    if (title?.value!==expected.title || !body) continue
    const clone=body.cloneNode(true)
    const codeSelector='.CodeMirror,.cm-editor'
    const codeBlocks=clone.querySelectorAll(codeSelector)
    body.querySelectorAll(codeSelector).forEach((node,i)=>{
      const code=node.CodeMirror?.getValue()??node.querySelector('.cm-content')?.cmTile?.root?.view?.state.doc.toString()
      if(typeof code==='string')codeBlocks[i].textContent=code
    })
    const text=normalize(clone.textContent)
    // Links and inline formatting can add decorations between text runs.
    // Match each run in order, retaining all markers and code lines.
    let end=0
    let missing=0
    const complete=blocks.every((block,indexInSource)=>{
      const index=text.indexOf(block,end)
      if (index<0) {missing=indexInSource+1;return false}
      end=index+block.length
      return true
    })
    if (!complete) {pending='第 '+missing+' 段内容未完整恢复（共 '+blocks.length+' 段）';continue}
    const actual=Array.from(body.querySelectorAll(headingSelector))
    if (headings.some((heading,index)=>normalize(actual[index]?.textContent||'')!==normalize(heading.textContent))) {pending='编辑器未保留完整章节标题';continue}
    if (body.querySelectorAll('img[src]').length<expectedCount) {pending='未找到全部正文图片';continue}
    if (expected.coverUri && !Array.from(document.images).some(img=>!body.contains(img) && img.src.includes(expected.coverUri))) {pending='未找到独立封面';continue}
    return {verified:true}
  }
  return {error:pending}
}

export async function toutiaoDraft(message,report,checkpoint) {
  const title=message.title.trim(),length=Array.from(title).length
  if (length<2 || length>30) throw new Error('头条号文章标题需为 2 至 30 个字')
  // Background workers do not have a DOM. Prepare numbering in the isolated
  // editor tab using the same transformation for the write and the readback.
  async function articleHtml(tabId) {
    const [frame]=await chrome.scripting.executeScript({target:{tabId},func:prepareToutiaoHtml,args:[message.html]})
    return frame.result
  }
  async function loaded(tabId,expected) {
    for (let i=0;i<100;i++) {
      await new Promise(resolve=>setTimeout(resolve,300))
      const tab=await chrome.tabs.get(tabId)
      if (/\/auth\/page\/login/.test(tab.url||'')) throw new Error(login)
      if (tab.status==='complete' && tab.url) {
        const actual=new URL(tab.url), target=new URL(expected)
        if (actual.origin===target.origin && actual.pathname===target.pathname && actual.searchParams.getAll('pgc_id').length<=1 &&
          actual.searchParams.get('pgc_id')===target.searchParams.get('pgc_id'))return actual.href
      }
    }
    throw new Error('头条号写作页未就绪')
  }
  function writerActions(tab){
    return async function run(action,payload=null) {
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:toutiaoEditor,args:[action,payload]})
        .catch(()=>{throw new Error(action==='save'?uncertain:'头条号写作页连接中断')})
      if (!frame?.result) throw new Error(action==='save'?uncertain:'头条号未响应')
      if (frame.result.error) throw new Error(frame.result.error)
      return frame.result
    }
  }
  const {id,coverUri}=message.verifyOnly?{id:message.receiptId,coverUri:message.coverUri}:await withDraftTab(writer,async tab=>{
    const run=writerActions(tab)
    report(34,'检查头条号登录状态')
    await loaded(tab.id,writer)
    const {localAuthor,account}=await run('session')
    const assets=new Map(),images=message.images||[]
    const cache=await uploadCache('toutiao',message.taskId,account)
    for (const [i,{marker,source}] of images.entries()) {
      report(40+Math.floor(48*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const data=await imageData(source)
      assets.set(marker,await cache.use(data,()=>run('upload',{data})))
    }
    if(account&&(await run('session')).account!==account)throw new Error('头条号账号已切换，请确认后重试')
    report(90,'保存头条号草稿')
    const saved=await run('save',{title,excerpt:message.excerpt,html:await articleHtml(tab.id),assets:[...assets],cover:message.cover||null,localAuthor})
    const uri=assets.get(message.cover)?.uri||''
    await checkpoint?.(saved.id,uri)
    await cache.clear().catch(()=>{})
    return {...saved,coverUri:uri}
  })
  if (!/^(?:[1-9]\d{0,24}|LOCAL\d{13})$/.test(id)) throw new Error('没有可核对的头条号草稿编号')
  const url=writer+'?pgc_id='+id
  report(96,'重开并核对头条号草稿')
  try {
    const review=await withDraftTab(url,async tab=>{
      const address=await loaded(tab.id,url)
      if(message.verifyOnly)await verifyDraftAccount('toutiao',message.taskId,async()=>(await writerActions(tab)('session')).account)
      const html=await articleHtml(tab.id)
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:verifyInWriter,args:[{title,html,coverUri:coverUri||''}]})
      if (!frame?.result?.verified) throw new Error(frame?.result?.error||'未确认完整稿件')
      return checkExcerpt(tab,address,title,message.excerpt)
    })
    return {url,...review,...(message.cover?{coverPlacement:'native'}:{})}
  } catch (error) {throw Object.assign(new Error(uncertain+'。草稿编号 '+id+'。'+error.message),{receiptId:id,coverUri})}
}
