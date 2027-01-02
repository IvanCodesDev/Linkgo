// Executed in an isolated world on an extension-owned writer tab. No
// navigation or publication controls are used to import an article.
export async function mediaPage(action,input){
  const sohu=input.platform==='sohu'
  const origin=sohu?'https://mp.sohu.com':'https://mp.163.com'
  const name=sohu?'搜狐号':'网易号'
  const login='请登录'+name+'后继续分发'
  if(location.origin!==origin)return {error:login}
  if(input.href&&location.href!==input.href)return {waiting:true,detail:'编辑页正在跳转'}
  const visible=el=>el.getClientRects().length&&!el.closest('[hidden],[aria-hidden=true]')
  const all=selector=>[...document.querySelectorAll(selector)]
  const norm=text=>String(text||'').replace(/[\s\u200b\ufeff]+/g,'')
  const label=el=>norm(el.innerText||el.textContent||el.value)
  const controls=()=>all('button,a,[role=button],input[type=button],.btn,.el-button,.ant-btn,.netease-btn').filter(el=>visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true')
  const titles=all('input[placeholder*="标题"],textarea[placeholder*="标题"],textarea.netease-textarea,input[name=title],input#title,[contenteditable=true][data-placeholder*="标题"],.article-title [contenteditable=true]').filter(el=>visible(el)&&!/副标题|搜索|小标题|图片标题|关键字|关键词|摘要|简介/.test([el.placeholder,el.getAttribute('aria-label')].join(' ')))
  const title=titles[0]
  const actualTitle=()=>String(title?.value??title?.textContent??'').trim()
  const editors=all('[contenteditable=true]').filter(el=>visible(el)&&!titles.includes(el)&&
    !el.parentElement?.closest('[contenteditable=true]')&&
    !el.closest('[inert],[class*="title"],[class*="summary"],[class*="abstract"],[role=toolbar]'))
  const frames=all('iframe[id*="ueditor"],.edui-editor-iframeholder iframe,iframe[id$="_ifr"]').filter(visible)
  const root=editors[0]||frames[0]?.contentDocument?.body
  // Sohu can redirect to its public feed and render login as plain text.
  const guestFeed=()=>sohu&&location.pathname==='/'&&
    all('span,div,a,button').some(el=>visible(el)&&/^登录[\/／]注册$/.test(label(el)))
  if(guestFeed())return {error:login}
  if(!title&&(/\/(?:login|passport|signin)(?:[/?#]|$)/i.test(location.href)||all('input[type=password],.login-box,.login-form').some(visible)||
    /扫码登录|验证码登录|账号登录|登录网易号|登录搜狐号/.test(document.body.innerText)||controls().some(el=>/^登录$/.test(label(el)))))return {error:login}
  if(action==='guest')return {waiting:true,detail:'未返回原编辑页'}
  // Some signed-in sessions first land in content management. Report a
  // visible link only if it leads to the new writer. Menu links can carry
  // navigation hints. The caller opens the canonical URL, never this href.
  function blankLink(a){
    if(!visible(a))return false
    if(a.href===input.writer)return true
    if(sohu||a.origin!==origin||a.pathname!=='/subscribe_v4/index.html')return false
    const [route,query,...rest]=a.hash.split('?')
    return !rest.length&&route.replace(/\/$/,'')==='#/article-publish'&&
      [...new URLSearchParams(a.search).keys(),...new URLSearchParams(query).keys()].every(key=>/^(?:source|from|utm_source)$/.test(key))
  }
  // Both the shell and the hash router can select a document. Recheck this
  // on the landing page and again immediately before handing over the file.
  function documentSelected(){
    const [,...query]=location.hash.split('?')
    return [location.search,query.join('?')].some(part=>[...new URLSearchParams(part).keys()]
      .some(key=>/^(?:id|(?:doc|article|draft|post|content|news)_?id)$/i.test(key)))
  }
  if(!input.read&&!title&&!root&&action===(sohu?'account':'ready')&&
     (sohu?location.pathname.replace(/\/$/,'')==='/mpfe/v4/contentManagement/news':
       location.pathname==='/subscribe_v4/index.html'&&
       /^(?:#\/(?:(?:content-manage|home|index)\/?)?(?:\?.*)?)?$/.test(location.hash)&&
       !documentSelected())&&
     all('a[href]').some(blankLink))
    return {waiting:true,writerLink:true,detail:'停留在内容管理页'}
  if(!sohu&&!input.read){
    const route=location.hash.split('?')[0]
    if(location.pathname!=='/subscribe_v4/index.html'||route.replace(/\/$/,'')!=='#/article-publish')
      return {waiting:true,detail:'未进入新建图文页'}
    if(documentSelected())
      return {error:'网易号已打开其他稿件，已停止导入'}
  }
  if(action==='find'){
    // The management page also lists published work. Never infer that a
    // same-title publication or an unrelated edit link is the draft.
    const matches=new Set()
    const rows='tr,li,article,[class*="article-item"],[class*="content-item"],[class*="news-item"],[class*="list-item"]'
    let listed=false,unresolved=false
    for(const row of all(rows).filter(visible)){
      const fields=[...row.querySelectorAll('a,h2,h3,h4,span,[title],[class*="title"]')].filter(visible)
      const same=fields.some(el=>[el.title,el.textContent].some(v=>v?.trim()===input.title))
      // A title may itself contain 草稿 or 已发布. Look for status outside it.
      const status=same?row.innerText.replaceAll(input.title,''):row.innerText
      if(!/草稿|未发布|已发布|审核中|待发布/.test(status))continue
      const links=fields.filter(a=>a.tagName==='A'&&a.href&&
        (a.origin+a.pathname+(sohu?'':a.hash.split('?')[0])).replace(/\/$/,'')===input.writer)
      if(links.length)listed=true
      if(!same||!/草稿|未发布/.test(status)||/已发布|审核中|待发布/.test(status))continue
      if(!links.length)unresolved=true
      for(const a of links)matches.add(a.href)
    }
    if(!listed)listed=all('[class*="empty"],[role=status]').some(el=>visible(el)&&/^暂无(?:相关)?(?:内容|文章|作品|草稿)$/.test(label(el)))
    if(all('[aria-busy=true],[role=progressbar]').some(visible))listed=false
    if(matches.size>1)return {error:name+'存在多篇同名草稿，请核对草稿箱'}
    return {url:[...matches][0],listed,unresolved}
  }
  function signature(node){
    const tokens=[]
    function walk(el){
      if(el.nodeType===3){tokens.push(el.nodeValue);return}
      if(el.nodeName==='PRE'&&sohu){
        // Preserve indentation and line breaks in code even when the
        // publisher adds highlighting spans around individual tokens.
        const code=el.cloneNode(true)
        for(const br of code.querySelectorAll('br'))br.replaceWith('\n')
        const text=code.textContent.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').trimEnd()
        tokens.push('\u0002'+encodeURIComponent(text)+'\u0003')
        return
      }
      if(el.nodeName==='IMG'){tokens.push('\u0001');return}
      if(el.nodeName==='BR')tokens.push('\n')
      for(const child of el.childNodes)walk(child)
      if(/^(P|DIV|LI|TR|H[1-6]|PRE)$/.test(el.nodeName))tokens.push('\n')
    }
    walk(node)
    return norm(tokens.join(''))
  }
  function photoId(url){
    // The same CDN file may gain a new signature or a new resizing host.
    // Keep object IDs even on services that serve everything at /view.
    const cdn=sohu?/(?:^|\.)(?:itc\.cn|sohu\.com)$/i:/(?:^|\.)(?:126\.net|163\.com)$/i
    if(cdn.test(url.hostname)){
      const ids=new URLSearchParams()
      for(const [key,value] of url.searchParams)
        if(/^(?:(?:file|img|image|object|resource)_?id|id|file|key|url|src|uri|path|object|filename)$/i.test(key))ids.append(key,value)
      ids.sort()
      if(url.pathname!=='/'||ids.size)return url.pathname+(ids.size?'?'+ids:'')
    }
    url.hash=''
    for(const key of [...url.searchParams.keys()])if(/^(?:x-(?:oss|amz)-.+|signature|expires|sign|token|auth_key)$/i.test(key))url.searchParams.delete(key)
    return url.href
  }
  function references(node){
    const links=[...node.querySelectorAll('a[href]')].map(a=>a.getAttribute('href'))
      .filter(href=>/^https?:\/\//i.test(href)).map(href=>{try{return new URL(href).href}catch{return ''}})
    const photos=[...node.querySelectorAll('img')].map(img=>{
      try{
        const url=new URL(img.getAttribute('src'),location.href)
        if(!/^https?:$/.test(url.protocol)||url.username||url.password)return ''
        return photoId(url)
      }catch{return ''}
    })
    return {photos,links}
  }
  if(action==='prepare'){
    const fragment=document.createElement('template')
    fragment.innerHTML=input.html
    for(const el of fragment.content.querySelectorAll('*')){
      if(!/^(P|DIV|BR|STRONG|B|EM|I|U|UL|OL|LI|BLOCKQUOTE|H[1-6]|DEL|S|HR|PRE|CODE|DETAILS|SUMMARY|TABLE|THEAD|TBODY|TR|TH|TD|A|IMG|SPAN|MARK|SUP|SUB)$/.test(el.tagName))return {error:name+'不支持稿件中的标签'}
      for(const attr of el.getAttributeNames())if(!['src','alt','href','start','colspan','rowspan','width','height'].includes(attr))el.removeAttribute(attr)
      if(el.hasAttribute('src')&&el.tagName!=='IMG')el.removeAttribute('src')
      if(el.hasAttribute('href')&&(el.tagName!=='A'||!/^https?:\/\//i.test(el.getAttribute('href'))))el.removeAttribute('href')
    }
    const pictures=new Map(input.pictures||[])
    const slots=[...fragment.content.querySelectorAll('img')]
    if(input.pictureOrder&&(slots.length!==input.pictureOrder.length||
      slots.some((img,i)=>img.getAttribute('src')!==input.pictureOrder[i])))
      return {error:'搜狐号正文图片位置已变化，请返回编辑器检查图片'}
    for(const img of slots){
      const key=img.getAttribute('src')
      if(!key)return {error:'文章缺少图片地址'}
      if(sohu&&!input.read){
        const src=pictures.get(key)
        if(!src||!/^https:\/\/(?:[\w-]+\.)*(?:itc\.cn|sohu\.com)\//i.test(src))return {error:'搜狐号图片上传结果不完整'}
        img.src=src
      }
    }
    // The Word generator numbers paragraphs explicitly, unlike an HTML OL.
    if(!sohu)for(const list of fragment.content.querySelectorAll('ol')){
      let n=Number(list.getAttribute('start')||1)
      for(const li of list.children)if(li.tagName==='LI')li.prepend(String(n++)+'. ')
    }
    return {body:signature(fragment.content),html:sohu?fragment.innerHTML:undefined,references:references(fragment.content)}
  }
  if(sohu&&['account','upload','save'].includes(action)){
    if(location.pathname.replace(/\/$/,'')!=='/mpfe/v4/contentManagement/news/addarticle')return {waiting:true,detail:'未进入新建图文页'}
    if(!input.read&&[...new URLSearchParams(location.search).keys()].some(key=>/^(?:id|draftId|articleId|newsId|contentStatus)$/i.test(key)))
      return {error:'搜狐号已打开其他稿件，已停止导入'}
    async function request(path,body){
      const headers={Accept:'application/json','X-Requested-With':'XMLHttpRequest'}
      if(typeof body==='string')headers['Content-Type']='application/json'
      const send=()=>fetch(path,{method:body?'POST':'GET',headers,body,credentials:'same-origin',
        redirect:'error',cache:'no-store',signal:AbortSignal.timeout(body?45000:15000)})
      let response=await send()
      if(!body&&[502,503,504].includes(response.status)&&!response.headers.has('retry-after')&&!response.headers.has('content-range')){
        await new Promise(resolve=>setTimeout(resolve,450))
        response=await send()
      }
      if(response.status===401)throw Error(login)
      if(response.headers.has('retry-after'))throw Error('搜狐号暂时拒绝请求，请稍后重试')
      if(response.redirected||response.headers.has('content-range'))throw Error('搜狐号返回内容不完整')
      if(!response.ok||response.status===206)throw Error('搜狐号请求失败（HTTP '+response.status+'）')
      const result=await response.json()
      if(result?.error||result?.data?.success===false||/^[45]\d\d$/.test(String(result?.code)))
        throw Error('搜狐号未确认请求结果，请稍后重试')
      if(guestFeed()||/请.*登录|登录失效|重新登录|未登录|登录过期/.test([result?.msg,result?.message,result?.data?.message].join(' ')))throw Error(login)
      return result
    }
    try{
      const accounts=async()=>{
        const result=await request('/mpbp/bp/account/list?_='+Date.now())
        const groups=result?.data?.data
        if(result?.success===false||!Array.isArray(groups)){
          throw Error('搜狐号未返回可用的账号信息')
        }
        if(input.href&&location.href!==input.href)throw Error('搜狐号写作页已切换，请核对当前稿件')
        const ids=[...new Set(groups.flatMap(group=>group?.accounts||[]).map(a=>String(a?.id)))]
        if(!ids.length)throw Error(login)
        if(ids.some(id=>!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(Number(id))))
          throw Error('搜狐号账号编号无法确认，请在创作后台检查当前账号')
        const selected=new URL(location.href).searchParams.getAll('accountId')
        if(selected.length){
          if(selected.length!==1||!ids.includes(selected[0]))throw Error('搜狐号账号已变化，已停止写入')
          return selected[0]
        }
        if(ids.length===1)return ids[0]
        throw Error('检测到多个搜狐号，无法确定当前写作账号，已停止分发')
      }
      if(action==='account')return {account:await accounts()}
      if(input.read||!input.account||await accounts()!==input.account)return {error:'搜狐号账号已变化，已停止写入'}
      if(action==='upload'){
        const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(input.source)
        if(!format||input.source.length===format[0].length)throw Error('图片为空或格式无效')
        const raw=atob(input.source.slice(format[0].length)),bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
        const blob=new Blob([bytes],{type:format[1]})
        if(input.href&&location.href!==input.href)return {error:'搜狐号写作页已切换，已停止写入'}
        const form=new FormData()
        form.append('accountId',input.account)
        form.append('file',blob,'figure-'+input.index+'.'+blob.type.split('/')[1])
        const image=await request('/commons/front/outerUpload/image/file?accountId='+input.account,form)
        if(image?.success===false)return {error:'搜狐号未接受配图，请检查图片大小和格式'}
        const url=new URL(image.url||image.data?.url||'',location.href)
        if(!/^https?:$/.test(url.protocol)||!/\.(itc\.cn|sohu\.com)$/i.test(url.hostname)||url.origin===origin||url.username||url.password||url.port)return {error:'搜狐号没有返回有效配图'}
        url.protocol='https:'
        return {url:url.href,fileId:photoId(url)}
      }
      const payload={id:0,accountId:Number(input.account),title:input.title,content:input.html,brief:input.excerpt||'',
        auto:true,categoryId:-1,channelId:24,userColumnId:0,topicIds:[],attrIds:[],columnNewsIds:[],
        cover:'',userLabels:'[]',customTags:'',declareOriginal:false,reprint:false,isAd:0,businessCode:0,infoResource:0,sourceUrl:'',visibleToLoginedUsers:0}
      const result=await request('/mpbp/bp/news/v4/news/draft/v2?accountId='+input.account,JSON.stringify(payload))
      const id=result.data?.id??result.data
      if(result.success===false)return {error:/^[1-9]\d{0,24}$/.test(String(id))?'搜狐号返回的保存结果不一致，请核对草稿箱':'搜狐号未接受草稿，请检查文章和账号写作权限'}
      if(result.success!==true||typeof id!=='string'&&!Number.isSafeInteger(id)||!/^[1-9]\d{0,24}$/.test(String(id)))return {error:'搜狐号未返回草稿编号，请核对草稿箱'}
      return {id:String(id)}
    }catch(error){return {error:/^(请登录|搜狐号|检测到多个)/.test(error.message)?error.message:'搜狐号请求未完成'}}
  }
  if(titles.length>1||editors.length+frames.length>1)return {error:name+'检测到多个标题或正文编辑区，已停止操作'}
  if(!title||!root)return {waiting:true}
  const images=()=>[...root.querySelectorAll('img')].filter(img=>!img.closest('[contenteditable=false] button,.toolbar'))
  const nonempty=()=>!!(actualTitle()||signature(root)||root.querySelector('video,iframe,table,figure'))
  const occupied='网易号写作页已有内容，请先保存原稿'
  if(action==='ready')return !input.read&&nonempty()?{error:occupied}:{ready:true}
  if(action==='inspect'){
    if(actualTitle()!==input.title||!signature(root))return {waiting:true,detail:'标题或正文未恢复'}
    for(const img of images()){
      img.loading='eager'
      if(!/^https?:\/\//i.test(img.src)||!img.complete||!img.naturalWidth)return {waiting:true,detail:'配图尚未加载完成'}
    }
    return {body:signature(root),references:references(root)}
  }
  if(sohu||input.read)return {error:'只读核对不能写入'}
  const fileTitle=input.title.replace(/[\\/:*?"<>|]/g,'_')
  if(action==='import'){
    if(nonempty())return {error:occupied}
    if(title.maxLength>0&&input.title.length>title.maxLength)return {error:'网易号标题超过 '+title.maxLength+' 字符'}
    const fields=all('input[type=file]').filter(el=>!el.disabled&&/\.docx?\b|wordprocessingml|msword/i.test(el.accept))
    if(fields.length!==1)return {error:'网易号未找到唯一的 Word 导入入口，请确认账号具有图文导入权限'}
    const encoded=input.word
    let bytes
    if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
    else{
      const raw=atob(encoded)
      bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
    }
    const transfer=new DataTransfer()
    transfer.items.add(new File([bytes],fileTitle+'.docx',
      {type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}))
    fields[0].files=transfer.files
    fields[0].dispatchEvent(new Event('change',{bubbles:true}))
    return {imported:true}
  }
  if(action==='finish'){
    if(signature(root)!==input.body)return {waiting:true,detail:'导入正文或图片位置不符'}
    if(images().some(img=>!/^https?:/.test(img.src)||!img.complete||!img.naturalWidth))return {waiting:true,detail:'图片仍在上传'}
    const refs=references(root)
    if(refs.photos.some(path=>!path))return {waiting:true,detail:'图片地址仍在转换'}
    if(input.links&&JSON.stringify(input.links)!==JSON.stringify(refs.links))return {waiting:true,detail:'导入后正文链接不符'}
    const set=(el,value)=>{
      if(el.matches('textarea,input')){
        const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value)
      }else el.textContent=value
      el.dispatchEvent(new Event('input',{bubbles:true}))
      el.dispatchEvent(new Event('change',{bubbles:true}))
      el.blur()
    }
    // The Word importer may use the sanitized filename as its temporary title.
    if(actualTitle()&&![input.title,input.title+'.docx',fileTitle,fileTitle+'.docx'].includes(actualTitle()))return {error:occupied}
    set(title,input.title)
    const fields=all('textarea,input[type=text],input:not([type])').filter(el=>{
      const hint=[el.placeholder,el.getAttribute('aria-label')].join(' ')
      return el!==title&&visible(el)&&!el.disabled&&!el.readOnly&&!el.closest('[inert],[contenteditable=true]')&&
        !/作者|个人|用户|搜索|评论|正文编辑/.test(hint)&&/文章简介|文章摘要|请输入摘要|请输入简介/.test(hint)
    })
    const summary=fields.length===1?fields[0]:null
    if(input.excerpt&&summary&&!summary.value&&document.activeElement!==summary&&summary.maxLength!==0){
      let value=input.excerpt
      if(summary.maxLength>0&&value.length>summary.maxLength){
        const end=new Intl.Segmenter().segment(value).containing(summary.maxLength).index
        value=value.slice(0,end).trimEnd()
      }
      if(value)set(summary,value)
    }
    return {filled:true,references:refs}
  }
  if(action==='store'){
    if(actualTitle()!==input.title||signature(root)!==input.body)return {error:'网易号导入后内容发生变化，请核对草稿箱'}
    // chrome.scripting can return keys in a different order. Compare each
    // ordered list rather than the serialized containing object.
    const refs=references(root)
    if(!input.references||['photos','links'].some(key=>JSON.stringify(refs[key])!==JSON.stringify(input.references[key]))||
      images().some(img=>!img.complete||!img.naturalWidth))return {error:'网易号配图或链接发生变化，请核对草稿箱'}
    const save=controls().filter(el=>/^(保存草稿|存草稿|存为草稿|保存为草稿|保存至草稿箱|存入草稿箱)$/.test(label(el)))
    if(save.length!==1)return {waiting:true,detail:'未找到唯一的存草稿按钮'}
    save[0].click()
    return {clicked:true}
  }
  return {error:'未知图文操作'}
}
