import {draftDocumentReady,draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkedArticleUploads,imageDigest,uploadCache,verifyDraftAccount} from './uploadCache.js'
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
    const ids=new URLSearchParams(location.search).getAll('pgc_id')
    const reviewing=action==='session'&&payload?.receiptId
    if (location.origin!=='https://mp.toutiao.com' || location.pathname!=='/profile_v4/graphic/publish' ||
      (reviewing?ids.length!==1||ids[0]!==payload.receiptId:ids.length>0))
      throw new Error('头条号写作页未就绪')
    async function request(path,options={}) {
      const response=await fetch(path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(45000),...options,
        redirect:options.method==='POST'?'error':'follow'})
      if(response.redirected&&writing)throw Error('头条号保存请求发生跳转')
      if (response.status===401 || /\/auth\/page\/login/.test(response.url)) throw new Error(loginMessage)
      if(response.redirected)throw Error('头条号请求发生跳转，请检查创作中心状态')
      if (response.status===403) throw new Error('头条号拒绝操作（HTTP 403）')
      if(response.headers?.has?.('retry-after'))throw Error('头条号暂时限制请求，请稍后再试')
      if(response.headers?.has?.('content-range'))throw Error('头条号未返回完整结果')
      if (!response.ok||response.status===206) throw new Error('头条号请求失败（HTTP '+response.status+'）')
      const raw=await response.text()
      // Some responses encode the 64-bit article ID as a JSON number.
      const json=JSON.parse(raw,(key,value,context)=>{
        if(['pgc_id','id','user_id','media_id'].includes(key)&&typeof value==='number'&&!Number.isSafeInteger(value))
          return context?.source
        return value
      })
      return json
    }
    const identifier=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^[1-9]\d{0,24}$/.test(value)?String(value):''
    function rejection(result){
      const issued=writing&&result.data?.pgc_id!=null
      if(/未登录|请先登录|登录已失效|not logged in/i.test(String(result.message||result.msg||'')))
        throw Error(issued?'头条号返回的草稿编号与登录状态冲突':loginMessage)
      // The writer can return the previous ID alongside a failed operation.
      // Check both the envelope and its payload before trusting any field.
      for(const item of [result,result.data]){
        if(!item)continue
        const errors=item.errors
        if(item.error||errors&&(typeof errors!=='object'||Object.keys(errors).length)||
          [item.success,item.ok].some(value=>[false,'false',0,'0'].includes(value))||
          item!==result&&[item.error_code,item.err_no,item.errno,item.errorCode].some(value=>value!=null&&value!==0&&value!=='0'))
          throw Error('头条号返回的操作状态不一致')
      }
      for(const key of ['code','err_no','error_code','errno','errorCode']){
        const value=result[key]
        if(value==null||value===0||value==='0')continue
        if((typeof value!=='string'&&!Number.isSafeInteger(value))||!(/^-?\d+$/.test(value)))throw new Error('头条号返回的操作状态无效')
        if(issued)throw Error('头条号返回的草稿编号与保存状态冲突')
        return value
      }
    }
    if (action==='session') {
      const me=await request('/mp/agw/media/get_media_info')
      const refused=rejection(me)
      if(refused)throw new Error('头条号未确认创作者身份（返回码 '+refused+'），请检查创作中心状态')
      if(!me.data)throw new Error('头条号未返回账号资料，请打开创作中心检查登录状态')
      const author=me.data?.user
      const local=[false,0,'0'].includes(author?.draft_to_cloud)
      const firstId=(...values)=>identifier(values.find(v=>v!=null&&v!==''&&v!==0&&v!=='0'))
      const account=firstId(me.data.media?.id,me.data.media_id,author?.id,author?.user_id,me.data.user_id)
      if(!account)throw new Error('头条号未确认创作者身份，请先在创作中心确认当前账号')
      if(local&&!identifier(author?.id))throw new Error('头条号使用本地草稿，缺少作者编号，请先在当前浏览器打开头条号写作页')
      return {ready:true,localAuthor:local?identifier(author.id):null,account}
    }
    if (action==='upload') {
      const format=/^data:(image\/[\w.+-]+)(?:;[^;,]+)*;base64,/i.exec(payload.data)
      if(!format||payload.data.length===format[0].length)throw Error('头条号图片格式无效')
      const raw=atob(payload.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      const form=new FormData()
      form.append('upfile',blob,'linkgo.'+blob.type.split('/')[1].split('+')[0])
      const result=await request('/mp/agw/article_material/photo/upload_picture?type=ueditor&action=uploadimage&encode=utf-8',{method:'POST',body:form})
      const item=result.data??result
      const uri=item.origin_web_uri||item.web_uri||item.original
      const url=item.origin_web_url||item.web_url||item.url
      if (rejection(result)||(item.state && item.state!=='SUCCESS') || typeof uri!=='string'||!uri.trim()||/[?#\s]/.test(uri)||
        typeof url!=='string'||!/^https:\/\//.test(url))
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
    const photos=[]
    for (const img of body.content.querySelectorAll('img')) {
      const asset=assets.get(img.getAttribute('src'))
      if (!asset) throw new Error('头条号正文图片缺少上传回执')
      photos.push(new URL(asset.url).pathname)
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
        const original=(localStorage.getItem(key)??'[]').trim()
        const entries=JSON.parse(original)
        if (!Array.isArray(entries)) throw new Error('无法读取头条号本机草稿箱')
        let now=Date.now()
        while (entries.some(entry=>entry?.gid==='LOCAL'+now)) now++
        const gid='LOCAL'+now
        const record={gid,update_time:Math.round(now/1000),draft_type:2,title:payload.title,content:body.innerHTML,
          abstract:payload.excerpt||body.content.textContent||'',extra:{form:{title:payload.title,...(payload.excerpt?{abstract:payload.excerpt}:{}),coverType:cover?2:1,coverList:covers}},
          cover_image:{image_uri:cover?.uri||'',image_url:cover?.url||''}}
        // Avoid reserializing unrelated drafts. Numeric 64-bit identifiers
        // in native records would otherwise be rounded by JSON.parse.
        const next='['+JSON.stringify(record)+(entries.length?',':'')+original.slice(1)
        localStorage.setItem(key,next)
        return gid
      })
      return photos.length?{id,photos}:{id}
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
    const rejected=rejection(result)
    if (rejected) {
      writing=false
      throw new Error('头条号未保存草稿（'+rejected+'）：'+String(result.reason||result.message||result.msg||'平台未说明原因').slice(0,160))
    }
    const id=identifier(result.data?.pgc_id)
    if (!id)
      throw new Error('平台未返回有效草稿编号')
    return photos.length?{id,photos}:{id}
  } catch(error) {
    if (error.message===loginMessage) return {error:loginMessage}
    const detail=error instanceof TypeError || error instanceof SyntaxError?'请求未完成':error.message
    return {error:(writing?unknown+'。':'')+detail}
  }
}

export async function verifyInWriter(expected) {
  const normalize=s=>s.replace(/[\s\u200b\ufeff]+/g,'')
  const controls='button,[role=button],[role=toolbar],[role=status],[hidden],[aria-hidden=true],script,style,.ProseMirror-separator,.emoji,[data-emoji]'
  const visible=node=>!node.closest?.(controls)&&(!node.checkVisibility||node.checkVisibility({visibilityProperty:true}))
  const picture=(img,coverUri)=>{
    if(!visible(img))return
    try{
      const url=new URL(img.currentSrc||img.src)
      if(url.protocol!=='https:'||url.username||url.password||url.pathname==='/')return
      if(coverUri&&!url.pathname.split('~')[0].endsWith('/'+coverUri.replace(/^\/+/,'')))return
      // Only request the actual article or cover in our own review tab.
      // A valid src can still be a blocked or undecodable resource.
      if(!img.complete&&img.loading==='lazy')img.loading='eager'
      if(img.complete&&img.naturalWidth>0)return url.pathname
    }catch{}
  }
  const template=document.createElement('template')
  template.innerHTML=expected.html
  // The writer renders code in embedded editors and adds list markers
  // and table controls. Compare each semantic cell/line in reading order.
  const blocks=[]
  function collect(node){
    if(node.tagName==='IMG'){
      blocks.push('\ufffc')
    }else if(node.nodeType===3||node.matches?.('pre,h1,h2,h3,h4,h5,h6')&&!node.querySelector('img')){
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
  // Flattening adjacent cells preserves both the text and the image list.
  // Compare the grid after removing editor controls, including empty cells.
  const grids=root=>JSON.stringify(Array.from(root.querySelectorAll('table'),table=>
    Array.from(table.rows,row=>Array.from(row.cells,cell=>[cell.colSpan,cell.rowSpan,normalize(cell.textContent)]))))
  let expectedTables
  if(template.content.querySelector?.('table')){
    const source=template.content.cloneNode(true)
    for(const img of source.querySelectorAll('img'))img.replaceWith('\ufffc')
    expectedTables=grids(source)
  }
  let pending='标题和正文编辑器尚未载入'
  for (let i=0;i<80;i++) {
    await new Promise(resolve=>setTimeout(resolve,300))
    if(expected.address&&location.href!==expected.address)return {error:'编辑地址已改变，请核对原稿'}
    const title=document.querySelector('textarea[placeholder*="标题"],input[placeholder*="标题"]')
    const body=document.querySelector('.ProseMirror[contenteditable=true]')
    if (title?.value!==expected.title || !body||!visible(title)||!visible(body)) continue
    const clone=body.cloneNode(true)
    // Keep the live/copy indexes paired even when reading a CodeMirror
    // document removes a toolbar icon in front of the first article image.
    const copies=clone.querySelectorAll('img')
    const codeSelector='.CodeMirror,.cm-editor'
    const codeBlocks=clone.querySelectorAll(codeSelector)
    body.querySelectorAll(codeSelector).forEach((node,i)=>{
      const code=node.CodeMirror?.getValue()??node.querySelector('.cm-content')?.cmTile?.root?.view?.state.doc.toString()
      if(typeof code==='string')codeBlocks[i].textContent=code
    })
    const photos=[]
    const images=body.querySelectorAll('img')
    let waiting=false
    for(let n=0;n<images.length;n++){
      const img=images[n]
      if(!visible(img)){copies[n]?.remove();continue}
      const path=picture(img)
      if(!path){waiting=true;continue}
      photos.push(path)
      copies[n]?.replaceWith('\ufffc')
    }
    if(waiting||photos.length!==expectedCount){pending='未找到全部正文图片或仍有临时预览';continue}
    for(const item of clone.querySelectorAll(controls))item.remove()
    if(expectedTables){
      const cells=body.querySelectorAll('th,td,th [style],td [style]')
      if(grids(clone)!==expectedTables||Array.from(cells).some(el=>!el.closest(controls)&&
        (el.matches('td,th')||normalize(el.textContent))&&
        (!visible(el)||el.style.display==='none'||el.style.visibility==='hidden'))){
        pending='表格行列、单元格内容或图片位置与原稿不符'
        continue
      }
    }
    const text=normalize(clone.textContent)
    // Links and inline formatting can add decorations between text runs.
    // Match each run in order, retaining all markers and code lines.
    let end=0
    let missing=0
    const complete=blocks.every((block,indexInSource)=>{
      const index=text.indexOf(block,end)
      if (index<0) {missing=indexInSource+1;return false}
      if(text.slice(end,index).includes('\ufffc')){missing=indexInSource+1;return false}
      end=index+block.length
      return true
    })
    if (!complete) {pending='第 '+missing+' 段内容未完整恢复（共 '+blocks.length+' 段）';continue}
    const actual=Array.from(body.querySelectorAll(headingSelector))
    if (headings.some((heading,index)=>normalize(actual[index]?.textContent||'')!==normalize(heading.textContent))) {pending='编辑器未保留完整章节标题';continue}
    if (expected.coverUri && !Array.from(document.images).some(img=>!body.contains(img)&&picture(img,expected.coverUri))){
      pending='未找到独立封面或图片仍在加载'
      continue
    }
    return photos.length?{verified:true,photos}:{verified:true}
  }
  return {error:pending}
}

export async function toutiaoDraft(message,report,checkpoint) {
  const title=message.title.trim(),length=Array.from(title).length
  if (length<2 || length>30) throw new Error('头条号文章标题需为 2 至 30 个字')
  const attachments={images:message.images??[],cover:message.cover}
  const pictureOrder=message.verifyOnly?undefined:articlePicturePlan('头条号',{html:message.html,...attachments}).order
  // Delivery URLs may change host, size preset or signature on each open.
  // Compare the underlying object paths in order. Retain only the digest.
  const proof=photos=>photos?.length?imageDigest(JSON.stringify(photos.map(path=>path.split('~')[0]))):undefined
  // Background workers do not have a DOM. Prepare numbering in the isolated
  // editor tab using the same transformation for the write and the readback.
  async function articleHtml(tabId) {
    const [frame]=await draftScript({target:{tabId},func:prepareToutiaoHtml,args:[message.html]},15000,'头条号正文转换未响应')
    if(typeof frame?.result!=='string'||!frame.result.trim())throw Error('头条号未返回转换后的正文')
    return frame.result
  }
  async function loaded(tabId,expected) {
    for (let i=0;i<100;i++) {
      await new Promise(resolve=>setTimeout(resolve,300))
      const tab=await chrome.tabs.get(tabId)
      if (/\/auth\/page\/login/.test(tab.url||'')) throw new Error(login)
      if (await draftDocumentReady(tabId,tab,new URL(expected).origin)) {
        const actual=new URL(tab.url), target=new URL(expected)
        if(!target.searchParams.has('pgc_id')&&actual.searchParams.has('pgc_id'))throw Error('头条号已打开已有草稿，已停止写入')
        if (actual.origin===target.origin && actual.pathname===target.pathname && actual.searchParams.getAll('pgc_id').length<=1 &&
          actual.searchParams.get('pgc_id')===target.searchParams.get('pgc_id'))return actual.href
      }
    }
    throw new Error('头条号写作页未就绪')
  }
  function writerActions(tab){
    return async function run(action,payload=null) {
      const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:toutiaoEditor,args:[action,payload]},
        60000,'头条号写作页未响应').catch(error=>{
          if(action==='save')throw Error(uncertain)
          if(error.pageTimeout)throw error
          throw Error('头条号写作页连接中断')
        })
      if (!frame?.result) throw new Error(action==='save'?uncertain:'头条号未响应')
      if (frame.result.error) throw new Error(frame.result.error)
      return frame.result
    }
  }
  const {id,coverUri,mediaDigest}=message.verifyOnly?{id:message.receiptId,coverUri:message.coverUri,mediaDigest:message.mediaDigest}:await withUploadTab(writer,async(tab,transfers)=>{
    let run=writerActions(tab)
    report(34,'检查头条号登录状态')
    await loaded(tab.id,writer)
    const {localAuthor,account}=await run('session')
    const html=await articleHtml(tab.id)
    const slots=articlePicturePlan('头条号',{html,...attachments}).order
    if(slots.length!==pictureOrder.length||slots.some((key,i)=>pictureOrder[i]!==key))
      throw Error('头条号正文转换后图片数量或顺序已变化，已停止写入')
    const assets=new Map(),images=attachments.images
    const cache=await uploadCache('toutiao',message.taskId,account,false,{deferWrites:true})
    const upload=checkedArticleUploads(cache,'头条号',images.length,asset=>asset.uri)
    async function confirmBatch(){
      const current=await run('session')
      if(current.account!==account)throw new Error('头条号账号已切换，请确认后重试')
      if(current.localAuthor!==localAuthor)throw new Error('头条号草稿保存位置已改变，请确认后重试')
      await cache.flush()
    }
    const transfer=transfers(account,images.length,report,async next=>{
      tab=next
      await loaded(tab.id,writer)
      run=writerActions(tab)
      await confirmBatch()
      return account
    })
    try{
      for (const [i,{marker,source}] of images.entries()) {
        report(40+Math.floor(48*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
        const data=await imageData(source)
        assets.set(marker,await upload(data,i+1,()=>transfer(i,()=>run('upload',{data}))))
      }
    }catch(error){
      if(error.message!==login&&!error.stopReads&&!error.pageTimeout&&!/未响应|限制请求/.test(error.message))await confirmBatch()
      throw error
    }
    await confirmBatch()
    upload.assertFresh()
    report(90,'保存头条号草稿')
    const saved=await run('save',{title,excerpt:message.excerpt,html,assets:[...assets],cover:message.cover||null,localAuthor})
    const uri=assets.get(message.cover)?.uri||''
    const digest=await proof(saved.photos)
    await checkpoint?.(saved.id,uri,digest)
    await cache.clear().catch(()=>{})
    return {id:saved.id,coverUri:uri,mediaDigest:digest}
  })
  if (!/^(?:[1-9]\d{0,24}|LOCAL\d{13})$/.test(id)) throw new Error('没有可核对的头条号草稿编号')
  const url=writer+'?pgc_id='+id
  report(96,'重开并核对头条号草稿')
  try {
    const read=()=>withDraftTab(url,async tab=>{
      const address=await loaded(tab.id,url)
      const account=async()=>(await writerActions(tab)('session',{receiptId:id})).account
      await verifyDraftAccount('toutiao',message.taskId,account)
      const html=await articleHtml(tab.id)
      const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:verifyInWriter,args:[{title,html,coverUri:coverUri||'',address}]},
        45000,'头条号核对页面未响应')
      if (!frame?.result?.verified) throw new Error(frame?.result?.error||'未确认完整稿件')
      if(mediaDigest&&await proof(frame.result.photos)!==mediaDigest)throw new Error('正文图片或图片顺序与原稿不符')
      // The writer can take several seconds to hydrate a draft. Do not
      // confirm an old account's cached DOM after the user switched.
      await verifyDraftAccount('toutiao',message.taskId,account)
      return checkExcerpt(tab,address,title,message.excerpt)
    })
    const review=await read().catch(error=>{
      if(!error.pageTimeout)throw error
      report(96,'重开头条号原稿继续核对')
      return read()
    })
    return {url,...review,...(message.cover?{coverPlacement:'native'}:{})}
  } catch (error) {throw Object.assign(new Error(uncertain+'。草稿编号 '+id+'。'+error.message),{receiptId:id,coverUri})}
}
