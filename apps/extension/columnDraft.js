import {checkExcerpt} from './draftExcerpt.js'
import {draftDocumentReady,draftScript,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,preparedUpload} from './imageData.js'
import {checkedArticleUploads,uploadCache} from './uploadCache.js'
import {columnLink} from './columnLinks.mjs'

const editors={
  weibo:'https://card.weibo.com/article/v5/editor',
  bilibili:'https://member.bilibili.com/platform/upload/text/new-article'
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Runs in Chrome's isolated world on the official writing page. Site session
// and form verification data stay on that page. Only draft operations exist.
export async function columnPage(platform,op,args){
  const wb=platform==='weibo'
  const name=wb?'微博':'哔哩哔哩'
  const login='请登录'+name+'后继续分发'
  const host=wb?'https://card.weibo.com':'https://member.bilibili.com'
  if(location.origin!==host)return {error:login}
  const api='https://api.bilibili.com/x/'
  const identifier=value=>((typeof value==='string'||Number.isSafeInteger(value))&&/^[1-9]\d{0,24}$/.test(value))?String(value):''
  const imageKey=url=>wb?url.pathname.split('/').pop()||url.pathname:url.pathname.split('@')[0]
  async function proof(photos){
    if(!photos.length)return
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(photos)))
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  }
  const csrf=()=>document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1]
  async function request(url,body,headers){
    const response=await fetch(url,{credentials:'include',method:body?'POST':'GET',body,headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)})
    if(response.status===401||/passport\.|\/(?:new)?login\b/.test(response.url))throw Error(login)
    if(!response.ok||response.status===206)throw Error(name+'请求失败（HTTP '+response.status+'）')
    if(response.redirected||response.headers.has('content-range')||response.headers.has('retry-after'))
      throw Error(name+'请求结果不完整，请稍后重试')
    // Preserve decimal IDs larger than Number.MAX_SAFE_INTEGER.
    const raw=await response.text()
    const data=JSON.parse(raw,(key,value,context)=>{
      if(!['aid','id','mid'].includes(key)||typeof value!=='number')return value
      const text=context?.source??(Number.isSafeInteger(value)?String(value):'')
      return identifier(text)
    })
    const code=typeof data?.code==='string'||Number.isSafeInteger(data?.code)?String(data.code):''
    if(!code)throw Error(name+'未返回有效的响应状态')
    const guest=code==='-101'||code==='100001'||/未登录|登录失效|请先登录/.test(data.msg||data.message||'')
    const success=code===(wb?'100000':'0')
    const conflict=[data,data.data].some(item=>{
      if(!item)return false
      const errors=item.errors
      return item.error||errors&&(typeof errors!=='object'||Object.keys(errors).length)||
        [item.success,item.ok].some(value=>[false,'false',0,'0'].includes(value))||
        [item.error_code,item.err_no,item.errno,item.errorCode].some(value=>value!=null&&value!==0&&value!=='0')
    })
    if((op==='create'||op==='save')&&(!success||guest||conflict)&&
      (data.data?.aid!=null||data.data?.id!=null||data.id!=null||data.aid!=null))
      throw Error(name+'保存结果不一致，请核对草稿箱')
    if(guest)throw Error(login)
    if(conflict||/^(?:408|5\d\d)$/.test(code))throw Error(name+'请求未确认，请稍后重试')
    if(!success)return {error:name+'返回 '+code+'，'+String(data.msg||data.message||'草稿请求未成功').slice(0,90),declined:true}
    return {data:data.data}
  }
  function account(){
    for(const script of document.scripts){
      const config=script.textContent.match(/config\s*:\s*JSON\.parse\('((?:\\.|[^'\\])*)'\)/)?.[1]
      if(config){
        const id=config.replace(/\\"/g,'"').match(/"uid"\s*:\s*"?([1-9]\d{0,23})"?(?=\s*[,}])/)?.[1]
        if(id)return id
      }
    }
  }
  try{
    if(op==='account'){
      if(args?.title){
        const field=[...document.querySelectorAll('input[maxlength],textarea[maxlength]')].find(el=>{
          const label=[el.placeholder,el.getAttribute('aria-label'),el.name,el.id].join(' ')
          return /标题|\btitle\b/i.test(label)&&!/副标题|搜索|查找|简介|摘要|subtitle/i.test(label)&&
            !el.disabled&&!el.readOnly&&!el.closest('[hidden],[aria-hidden=true],[inert]')&&el.getClientRects().length
        })
        if(field?.maxLength>0&&args.title.length>field.maxLength)return {error:name+'标题超过编辑器长度限制（'+field.maxLength+' 个字符）'}
      }
      if(wb){
        const uid=account()
        return uid?{uid}:{error:/登录\/注册|扫码登录/.test(document.body.innerText)?login:'微博头条文章编辑器未就绪'}
      }
      const result=await request(api+'web-interface/nav?build=0&mobi_app=web')
      if(result.error)return result
      if([false,0,'0'].includes(result.data?.isLogin))return {error:login}
      if(![true,1,'1'].includes(result.data?.isLogin)||!identifier(result.data?.mid))return {error:name+'未确认创作者身份'}
      if(!csrf())return {error:'哔哩哔哩写作页未就绪，请刷新创作中心'}
      return {uid:identifier(result.data.mid)}
    }
    const box=document.createElement('template')
    if(op==='plan'){
      // The worker may have a receipt even if the write response is lost.
      // Bind it to the exact image order before creating the first draft.
      box.innerHTML=args.html
      const uploads=new Map(args.images)
      const markers=Array.from(box.content.querySelectorAll('img'),node=>node.getAttribute('src'))
      if(args.pictureOrder&&(markers.length!==args.pictureOrder.length||markers.some((key,i)=>key!==args.pictureOrder[i])))
        throw Error(name+'正文图片数量或顺序已变化，已停止写入')
      const photos=markers.map(key=>{
        const file=uploads.get(key)
        if(!file?.url)throw Error(name+'正文图片尚未上传完成')
        return imageKey(new URL(file.url))
      })
      return {mediaDigest:await proof(photos)}
    }
    if(op==='read'){
      if(args.address&&location.href!==args.address)return {matched:false}
      const clean=s=>s.replace(/[\s\u200b\ufeff\ufffc]/g,'')
      box.innerHTML=args.html
      const controls='button,[role=button],[role=toolbar],[role=status],[hidden],[aria-hidden=true],script,style,.code-toolbar > .toolbar,.line-numbers-rows'
      const ignored=node=>node?.closest(controls)
      function visible(node){
        if(ignored(node))return false
        if(node.checkVisibility)return node.checkVisibility({visibilityProperty:true})
        const view=node.ownerDocument.defaultView
        for(let el=node;el&&view;el=el.parentElement){
          const style=view.getComputedStyle(el)
          if(style.display==='none'||style.visibility==='hidden')return false
        }
        return true
      }
      // A highlighted code block may have spans per token or one wrapper
      // per line. Keep its indentation, line breaks and blank lines.
      function code(pre){
        const copy=pre.cloneNode(true)
        for(const el of copy.querySelectorAll(controls))el.remove()
        for(const el of copy.querySelectorAll('br'))el.replaceWith('\n')
        for(const el of copy.querySelectorAll('div,p,.cm-line,.ql-code-block')){
          if(el.nextSibling&&!el.textContent.endsWith('\n'))el.after('\n')
        }
        return copy.textContent.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'').replace(/\n$/,'')
      }
      const codeBlocks=root=>Array.from(root.querySelectorAll('pre')).filter(pre=>!ignored(pre)).map(code)
      const expectedCode=codeBlocks(box.content)
      // Native editors insert code-language labels and image captions.
      // Compare all source text runs in order without requiring those labels.
      // A toolbar icon, a still-local blob or an image moved to the end of
      // the article cannot stand in for an uploaded figure between paragraphs.
      function runs(root,source,photos){
        const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
        const parts=[]
        let loading=false
        while(walker.nextNode()){
          const node=walker.currentNode
          if(node.nodeType===3){
            const text=clean(node.data)
            if(text&&(source||visible(node.parentElement)))parts.push(text)
          }else if(node.tagName==='IMG'){
            if(source)photos.push(node.getAttribute('src'))
            else{
              if(node.closest('[data-emoji],.emoji')||node.getAttribute('role')==='presentation'||!visible(node))continue
              // An additional visible placeholder or broken photo is still
              // part of this draft. Never hide it by shortening the list.
              let url
              try{url=new URL(node.currentSrc||node.src)}catch{return null}
              const media=wb?/\.sinaimg\.cn$/:/\.(?:hdslb|biliimg|bilibili)\.com$/
              if(url.protocol!=='https:'||url.username||url.password||!media.test(url.hostname)||!imageKey(url))return null
              if(!node.complete&&node.loading==='lazy')node.loading='eager'
              // Wake the entire gallery on this pass, not just its first image.
              if(!node.complete||!node.naturalWidth){loading=true;continue}
              // CDN host, size folder and Bilibili resize suffix can change.
              photos.push(imageKey(url))
            }
            parts.push('\ufffc')
          }
        }
        return loading?null:parts
      }
      const markers=[]
      const expected=runs(box.content,true,markers)
      // A merged table can keep every letter yet assign values to the
      // wrong column. Match each cell independently of TH/TD styling,
      // including repeated images and code in otherwise empty cells.
      const tables=root=>[...root.querySelectorAll('table')].filter(table=>!ignored(table))
      const grid=tables(box.content).map(table=>[...table.rows].map(row=>[...row.cells].map(cell=>({
        width:cell.colSpan,height:cell.rowSpan,parts:runs(cell,true,[])
      }))))
      function inOrder(parts,actual){
        let offset=0
        return parts.every(text=>{
          const index=actual.indexOf(text,offset)
          if(index<0)return false
          offset=index+text.length
          return true
        })
      }
      function sameTables(root){
        if(!grid.length)return true
        const actual=tables(root)
        return actual.length===grid.length&&grid.every((rows,i)=>{
          const table=actual[i]
          return table.rows.length===rows.length&&rows.every((row,j)=>{
            const cells=table.rows[j].cells
            return cells.length===row.length&&row.every(({width,height,parts},k)=>{
              const cell=cells[k]
              if(cell.colSpan!==width||cell.rowSpan!==height||!visible(cell))return false
              const content=runs(cell,false,[])
              return !!content&&inOrder(parts,content.join(''))
            })
          })
        })
      }
      function sameSlots(photos){
        if(photos.length!==markers.length)return false
        const seen=new Map()
        for(const [i,marker] of markers.entries()){
          if(seen.has(marker)&&seen.get(marker)!==photos[i])return false
          seen.set(marker,photos[i])
        }
        return true
      }
      const docs=[document]
      for(const frame of document.querySelectorAll('iframe')){
        if(visible(frame)&&frame.contentDocument)docs.push(frame.contentDocument)
      }
      const titles=[]
      for(const doc of docs){
        for(const el of doc.querySelectorAll('textarea,input:not([type=hidden]),[contenteditable=true],h1,.title')){
          if(!el.matches('[type=search],[role=searchbox],[placeholder*="搜索"]')&&
            clean(el.value||el.textContent)===clean(args.title)&&visible(el))titles.push(el)
        }
      }
      if(!titles.length)return {matched:false}
      for(const doc of docs){
        for(const el of doc.querySelectorAll('[contenteditable=true],.ProseMirror,.ql-editor,.ck-content,body.view')){
          // A first heading inside the article may repeat the article title.
          if(!visible(el)||!titles.some(title=>!el.contains(title)&&!title.contains(el)))continue
          const photos=[]
          const parts=runs(el,false,photos)
          if(!parts||!sameSlots(photos))continue
          if(args.mediaDigest&&await proof(photos)!==args.mediaDigest)continue
          // A caption can add words but must not mask a duplicated image
          // or an edit to the contents of a native code block.
          if(expectedCode.length){
            const blocks=codeBlocks(el)
            if(blocks.length&&(blocks.length!==expectedCode.length||blocks.some((v,i)=>v!==expectedCode[i])))continue
          }
          if(expected.length&&inOrder(expected,parts.join(''))&&sameTables(el))return {matched:true}
        }
      }
      return {matched:false}
    }
    if(wb&&args.uid!==account())return {error:'微博账号已切换，请切回原账号'}
    if(!wb&&!csrf())return {error:login}
    if(!wb&&op==='upload'){
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(args.image)
      if(!format||args.image.length===format[0].length)throw Error('图片为空或格式无效')
      const raw=atob(args.image.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      const data=new FormData()
      data.append('binary',blob,'image.'+blob.type.split('/')[1])
      data.append('csrf',csrf())
      const result=await request(api+'article/creative/article/upcover',data)
      if(result.error)return result
      const url=new URL(result.data?.url||'',host)
      if(typeof result.data?.url!=='string'||!result.data.url||url.pathname==='/')return {error:'B 站未返回有效图片地址'}
      if(url.protocol!=='https:'&&url.protocol!=='http:'||!/\.(?:hdslb|biliimg|bilibili)\.com$/.test(url.hostname)||url.username||url.password)return {error:'B 站未返回有效图片地址'}
      url.protocol='https:'
      return {url:url.href}
    }
    if(op!=='save'&&!(op==='create'&&wb))return {error:'无效的草稿操作'}
    let content=''
    if(op==='save'){
      const images=new Map(args.images)
      box.innerHTML=args.html
      for(const node of Array.from(box.content.querySelectorAll('*'))){
        if(!/^(?:H[1-6]|P|BR|HR|STRONG|B|EM|I|S|U|MARK|SUP|SUB|DEL|A|IMG|OL|UL|LI|BLOCKQUOTE|PRE|CODE|TABLE|THEAD|TBODY|TH|TR|TD|SPAN|FIGURE|FIGCAPTION|DETAILS|SUMMARY|DIV)$/.test(node.tagName)){
          node.replaceWith(...node.childNodes)
          continue
        }
        for(const attr of Array.from(node.attributes)){
          const ok=node.tagName==='A'&&attr.name==='href'&&/^https?:\/\//i.test(attr.value)||
            node.tagName==='IMG'&&['alt','width','height','src'].includes(attr.name)||
            node.matches('td,th')&&(/^(colspan|rowspan)$/.test(attr.name)&&/^[1-9]\d{0,3}$/.test(attr.value)||
              attr.name==='rowspan'&&attr.value==='0')||
            node.tagName==='OL'&&attr.name==='start'
          if(!ok)node.removeAttribute(attr.name)
        }
        if(node.tagName!=='IMG')continue
        const image=images.get(node.getAttribute('src'))
        if(!image?.url)return {error:'正文图片尚未上传完成'}
        node.src=image.url
        if(wb){
          node.dataset.pid=image.fileId
        }
      }
      // Weibo preview renders nested images, but its editor drops images in
      // text paragraphs. Lift even linked images and math beside soft breaks
      // into native figures, preserving text on both sides in source order.
      if(wb)for(const img of box.content.querySelectorAll('img')){
        const current=img.closest('figure')
        if(current&&img.parentElement===current){
          current.className='image'
          continue
        }
        let block=img
        while(block.parentElement&&/^(?:A|SPAN|STRONG|B|EM|I|S|U|MARK|SUP|SUB|DEL)$/.test(block.parentElement.tagName))block=block.parentElement
        if(block.parentElement?.matches('p,h1,h2,h3,h4,h5,h6'))block=block.parentElement
        const figure=document.createElement('figure')
        figure.className='image'
        if(block===img)img.replaceWith(figure)
        else{
          const before=img.ownerDocument.createRange()
          before.selectNodeContents(block)
          before.setEndBefore(img)
          const prefix=block.cloneNode(false)
          prefix.append(before.extractContents())
          img.remove()
          const meaningful=el=>el.textContent.trim()||el.querySelector('img')
          if(meaningful(prefix))block.before(prefix)
          block.before(figure)
          if(!meaningful(block))block.remove()
        }
        figure.append(img)
      }
      content=box.innerHTML
    }
    if(wb){
      const rid=crypto.randomUUID().replaceAll('-','')+Date.now()
      const params=new URLSearchParams({uid:args.uid,_rid:rid})
      const fields=new URLSearchParams()
      if(op==='save'){
        params.set('id',args.id)
        for(const [key,value] of Object.entries({id:args.id,title:args.title,content,cover:args.cover,summary:args.summary,
          status:'0',save:'1',action:'1',content_type:'0',is_word:'0',collection:'[]',article_recommend:'[]',source:'0'}))fields.set(key,value)
      }
      const result=await request('/article/v5/aj/editor/draft/'+op+'?'+params,fields,{'SN-REQID':rid,accept:'application/json'})
      if(result.error)return result
      if(op==='create')return {id:identifier(result.data?.id)}
      if(result.data?.id!=null&&identifier(result.data.id)!==args.id)return {error:'微博返回的草稿编号与新建时不一致'}
      return {saved:true}
    }
    const result=await request(api+'article/creative/draft/addupdate',new URLSearchParams({
      title:args.title,content,...(args.summary?{summary:args.summary}:{}),csrf:csrf(),save:'0',pgc_id:'0',tid:'0'
    }))
    return result.error?result:{id:identifier(result.data?.aid)}
  }catch(error){
    if(error.message===login)return {error:login}
    return {error:error.message.startsWith(name)?error.message:name+(error.name==='TimeoutError'?'请求超时':'编辑器未返回有效响应')}
  }
}

async function invoke(tab,platform,op,args={}){
  const result=await draftScript({target:{tabId:tab.id},func:columnPage,args:[platform,op,args]},
    op==='read'||op==='plan'?15000:40000,(platform==='weibo'?'微博':'哔哩哔哩')+'写作页未响应')
  const value=result[0]?.result
  if(!value)throw Error('写作页未就绪')
  if(value.error)throw Object.assign(Error(value.error),{declined:value.declined})
  return value
}

async function weiboImage(body){
  const url='https://picupload.weibo.com/interface/pic_upload.php?app=miniblog&s=json&p=1&data=1&url=&markpos=1&logo=0&nick=&file_source=4&_rid='+crypto.randomUUID()
  const response=await fetch(url,{method:'POST',credentials:'include',body,redirect:'error',signal:AbortSignal.timeout(30000)})
  if(!response.ok||response.status===206)throw Error('微博图片上传失败（HTTP '+response.status+'）')
  if(response.redirected||response.headers.has('content-range')||response.headers.has('retry-after'))
    throw Error('微博图片回执不完整')
  const json=await response.json()
  const picture=json?.data?.pics?.pic_1
  for(const item of [json,json?.data,picture]){
    if(!item)continue
    const errors=item.errors
    if(/^(?:[45]\d{2}|100001)$/.test(String(item.code))||item.error||errors&&(typeof errors!=='object'||Object.keys(errors).length)||
      [item.success,item.ok].some(value=>[false,'false',0,'0'].includes(value))||
      [item.error_code,item.err_no,item.errno,item.errorCode].some(value=>value!=null&&value!==0&&value!=='0'))
      throw Error('微博未接受图片')
  }
  const pid=picture?.pid
  if(typeof pid!=='string'||!/^[a-zA-Z0-9_-]{5,100}$/.test(pid))throw Error('微博未返回图片编号')
  return {url:'https://wx3.sinaimg.cn/large/'+pid+'.jpg',fileId:pid}
}

export async function columnDraft(article,report,checkpoint){
  const {platform,verifyOnly,receiptId}=article
  const wb=platform==='weibo'
  const name=wb?'微博':'哔哩哔哩'
  const login='请登录'+name+'后继续分发'
  const pending=name+'未确认保存，请核对草稿箱'
  const title=article.title.trim()
  if(!title||!article.html.trim())throw Error(name+'需要标题和正文')
  const pictureOrder=verifyOnly?undefined:articlePicturePlan(name,{html:article.html,images:article.images??[],cover:wb?article.cover:undefined}).order
  if(pictureOrder&&!wb&&article.cover&&pictureOrder[0]!==article.cover)
    throw Error('哔哩哔哩正文首图与封面不一致，请重新选择封面')
  const address=verifyOnly?columnLink(platform,receiptId):editors[platform]
  return withUploadTab(address,async(tab,transfers)=>{
    report(32,'检查'+name+'写作页')
    const target=new URL(address)
    const origin=target.origin
    function checkWriter(current){
      const url=new URL(current.url||'about:blank')
      if(current.pendingUrl||url.origin!==origin||url.pathname.replace(/\/$/,'')!==target.pathname||
        /(?:draft|edit|aid|article_id|^#\/?\d+)/i.test(url.hash)||
        ['id','aid','article_id','draft_id'].some(key=>url.searchParams.has(key)))
        throw Error(name+'写作地址已改变，已停止写入')
    }
    async function loaded(){
      for(let n=0;;n++){
        const current=await chrome.tabs.get(tab.id)
        if(!current.pendingUrl&&n>5&&(!current.url||/\/(?:passport|login|newlogin|signin)(?:[./?#]|$)/i.test(current.url)))throw Error(login)
        if(await draftDocumentReady(tab.id,current,origin)){
          if(!verifyOnly)checkWriter(current)
          break
        }
        if(n>=100)throw Error(name+'写作页未就绪')
        await delay(250)
      }
    }
    await loaded()
    async function accountId(){
      for(let i=0;;i++){
        try{return (await invoke(tab,platform,'account',verifyOnly?{}:{title})).uid}
        catch(error){
          if(!wb||i>=8||error.message!=='微博头条文章编辑器未就绪')throw error
          await delay(250)
        }
      }
    }
    const uid=await accountId()
    const confirmAccount=async()=>{
      if(await accountId()!==uid)throw Error('当前账号已切换，请切回原账号后重试')
    }
    const cache=await uploadCache(platform,article.taskId,uid,verifyOnly,{deferWrites:true})
    if(verifyOnly){
      report(90,'核对已保存草稿')
      for(let i=0;i<32;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.url===address&&!page.pendingUrl&&(await invoke(tab,platform,'read',{title,html:article.html,address,mediaDigest:article.mediaDigest})).matched){
          await confirmAccount()
          return {url:address,...await checkExcerpt(tab,address,title,article.excerpt)}
        }
        await delay(350)
      }
      throw Error(pending+'，标题、正文或图片尚未完整读回')
    }
    const images=new Map()
    const upload=checkedArticleUploads(cache,name,article.images.length,(asset,url)=>
      wb?asset.fileId:url.pathname.split('@')[0])
    // Only persist an interrupted batch if the author is still the same.
    // Checking the batch once avoids another account request per image.
    async function confirmBatch(){
      await confirmAccount()
      await cache.flush()
    }
    const transfer=transfers(uid,article.images.length,report,async next=>{
      tab=next
      await loaded()
      await confirmBatch()
      return uid
    })
    for(const [i,item] of article.images.entries()){
      const step='第 '+(i+1)+'/'+article.images.length+' 张图片'
      report(35+Math.floor(48*i/article.images.length),'上传'+step)
      try{
        const {data,file}=await preparedUpload(item.source,{portable:true,maxBytes:8*1024*1024})
        if(!wb&&file.type==='image/gif'&&file.size>8*1024*1024)throw Error('GIF 超过 8 MB，请更换原图')
        const image=await upload(data,i+1,()=>wb?weiboImage(file):transfer(i,()=>invoke(tab,platform,'upload',{uid,image:data})))
        images.set(item.marker,image)
      }catch(error){
        if(/^请登录|账号已切换/.test(error.message)||error.pageTimeout||error.stopReads)throw error
        await confirmBatch()
        if(error.message.startsWith(name+step))throw error
        throw Error(name+step+'上传失败，'+error.message)
      }
    }
    const cover=wb&&article.cover?images.get(article.cover)?.url:''
    if(cover===undefined)throw Error('微博封面未上传')
    const plan=images.size?await invoke(tab,platform,'plan',{html:article.html,images:[...images],pictureOrder}):{}
    await confirmBatch()
    checkWriter(await chrome.tabs.get(tab.id))
    upload.assertFresh()
    report(86,'保存'+name+'草稿')
    let id
    try{
      if(wb){
        id=(await invoke(tab,platform,'create',{uid})).id
        columnLink(platform,id)
        await checkpoint?.(id,undefined,plan.mediaDigest)
      }
      const result=await invoke(tab,platform,'save',{uid,id,title,html:article.html,images:[...images],cover,summary:article.excerpt||''})
      if(!wb)id=result.id
      if(wb&&!result.saved)throw Error('未收到保存结果')
      const url=columnLink(platform,id)
      if(!wb)await checkpoint?.(id,undefined,plan.mediaDigest)
      await confirmAccount()
      report(97,'已收到草稿编号')
      await cache.clear().catch(()=>{})
      return {url,...(article.cover?{coverPlacement:wb?'native':'firstImage'}:{})}
    }catch(error){
      if(!id&&/^请登录/.test(error.message))throw error
      if(!id&&error.declined)throw error
      throw Error(pending+(error.message.includes('核对草稿箱')?'':'，'+error.message))
    }
  })
}
