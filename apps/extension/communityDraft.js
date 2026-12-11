import {withDraftTab} from './draftTabs.js'
import {uploadCto} from './upload51cto.js'
import {imageData} from './imageData.js'
import {readCtoBlock} from './ctoAccess.mjs'
import {saveCtoDraft} from './save51cto.js'

const sites={
  tencent:{name:'腾讯云',entry:'https://cloud.tencent.com/developer/article/write-new',origins:['https://cloud.tencent.com','https://developer.cloud.tencent.com']},
  '51cto':{name:'51CTO',entry:'https://blog.51cto.com/blogger/publish',origins:['https://blog.51cto.com']},
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))

function editAddress(platform,value){
  const url=new URL(value)
  if(!sites[platform].origins.includes(url.origin))return
  if(platform==='51cto'){
    if(/^\/blogger\/draft\/[1-9]\d*\/?$/.test(url.pathname)||
      url.pathname==='/blogger/publish'&&/^[1-9]\d*$/.test(url.searchParams.get('did')||''))return url.href
  }else if(/^(?:\/developer)?\/article\/write-new\/?$/.test(url.pathname)&&/^[\w-]+$/.test(url.searchParams.get('draftId')||''))return url.href
}

async function pageCall(tab,platform,func,args){
  const target=tab.documentId?{tabId:tab.id,documentIds:[tab.documentId]}:{tabId:tab.id}
  for(let i=0;i<100;i++){
    const current=await chrome.tabs.get(tab.id)
    if(current.url && !current.pendingUrl && current.url!=='about:blank'){
      const url=new URL(current.url)
      if(/^\/(login|signin)(?:\/|$)/.test(url.pathname)||url.hostname==='home.51cto.com'&&url.pathname==='/index')throw new Error('请登录'+sites[platform].name+'后继续分发')
      if(!sites[platform].origins.includes(url.origin))throw new Error('平台未打开文章写作页')
      if(platform==='51cto'){
        let stage='entry'
        if(url.pathname.replace(/\/$/,'')==='/creative-center/draft')stage='list'
        else if(func===markdownForm && args[1]==='verify')stage='verify'
        else if(func===findSavedLink)stage='writing'
        const [block]=await chrome.scripting.executeScript({target,func:readCtoBlock,args:[stage]})
        if(block?.result){
          const error=new Error(block.result)
          if(func===saveCtoDraft&&args[0]==='ready'&&block.result.includes('HTTP 567'))error.code='CTO_ENTRY_BLOCKED'
          if(stage==='list'&&block.result.includes('HTTP 567'))error.code='CTO_LIST_BLOCKED'
          throw error
        }
      }
      if(func===markdownForm && !(platform==='tencent'?/^(?:\/developer)?\/article\/write-new\/?$/:/^\/blogger\/(?:publish\/?|draft\/[1-9]\d*\/?)$/).test(url.pathname))throw new Error('已离开文章编辑器，分发已停止')
      let run
      try{
        [run]=await chrome.scripting.executeScript({target,world:func===saveCtoDraft?'ISOLATED':'MAIN',func,args})
      }catch(error){
        if(func===saveCtoDraft && args[0]==='save')throw new Error('51CTO 保存回执中断，尚未确认保存，请核对平台草稿箱')
        throw error
      }
      if(!run?.result || run.result.error)throw new Error(run?.result?.error||'未收到编辑器回执，请核对平台草稿箱')
      return run.result
    }
    await wait(250)
  }
  throw new Error(sites[platform].name+'写作页加载超时')
}

// Runs in the site's authoring document. Do not submit or publish an article.
async function markdownForm(platform,mode,title,markdown,fileData){
  const visible=el=>el&&el.getClientRects().length>0
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const text=s=>s.replace(/\r\n?/g,'\n').replace(/\u200b/g,'')
  function find(selector){
    const documents=[document]
    for(const frame of document.querySelectorAll('iframe')){
      try{if(frame.contentDocument)documents.push(frame.contentDocument)}catch{}
    }
    return documents.flatMap(doc=>[...doc.querySelectorAll(selector)]).find(visible)
  }
  const label=platform==='51cto'?'51CTO':'腾讯云'
  const end=Date.now()+22000
  let heading,cm,view,field,switched=false
  do{
    heading=find('textarea[placeholder*="标题"],input[placeholder*="标题"],input#title,[contenteditable=true][data-placeholder*="标题"]')
    cm=find('.CodeMirror')?.CodeMirror
    field=find('.cm-content[contenteditable=true],textarea[placeholder*="正文"],textarea[placeholder*="Markdown"],textarea#content,.markdown-body[contenteditable=true]')
    view=field?.cmTile?.root?.view||field?.cmView?.rootView?.view||field?.cmView?.view
    if(heading && (cm||field))break
    const login=find('input[type=password],#login-form,.login-page-wrap')
    if(login)return {error:'请登录'+label+'后继续分发'}
    const status=performance.getEntriesByType('navigation')[0]?.responseStatus
    if([401,403,451,567].includes(status)&&!heading)return {error:status===401?'请登录'+label+'后继续分发':label+' 拒绝访问写作页（HTTP '+status+'）'}
    if(!switched&&mode==='ready'&&heading&&!heading.value?.trim()){
      const toggle=[...document.querySelectorAll('.header-btn,button,[role=button]')].find(el=>visible(el)&&/切换(?:到)?(?:MD|Markdown)编辑器/i.test(el.textContent.replace(/\s+/g,'')))
      if(toggle){toggle.click();switched=true}
    }
    await sleep(220)
  }while(Date.now()<end)
  if(!heading||(!cm&&!field))return {error:label+' 编辑器未就绪，'+(!heading?'未找到标题栏':'未识别正文输入区')}
  const getTitle=()=>heading.value??heading.textContent
  function getBody(){
    if(cm)return text(cm.getValue())
    if(view)return text(view.state.doc.toString())
    if(typeof field.value==='string')return text(field.value)
    const lines=field.querySelectorAll(':scope > .cm-line')
    return text(lines.length?Array.from(lines,line=>line.textContent).join('\n'):field.innerText)
  }
  const nativeValue=(el,value)=>{
    const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')?.set
    if(setter)setter.call(el,value)
    else el.textContent=value
    el.dispatchEvent(new Event('input',{bubbles:true}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const replace=value=>{
    if(cm){cm.replaceRange(value,{line:cm.firstLine(),ch:0},{line:cm.lastLine(),ch:Infinity},'+input');return}
    if(view){view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value}});return}
    if(field.tagName==='TEXTAREA'){nativeValue(field,value);return}
    field.focus()
    const range=field.ownerDocument.createRange()
    range.selectNodeContents(field)
    const selection=field.ownerDocument.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    field.ownerDocument.execCommand(value?'insertText':'delete',false,value)
  }
  if(mode==='verify'){
    for(let i=0;i<15;i++){
      if(getTitle()===title && getBody()===text(markdown))return {verified:true}
      await sleep(250)
    }
    return {error:label+' 草稿中尚未核对到完整标题和正文'}
  }
  if(getTitle().trim()||getBody().trim())return {error:'编辑器已恢复其他稿件，已停止写入'}
  if(mode==='ready'||mode==='probe')return {ready:true}
  if(mode==='image'){
    const comma=fileData.indexOf(',')
    const mime=fileData.slice(5,fileData.indexOf(';'))
    const bytes=Uint8Array.from(atob(fileData.slice(comma+1)),c=>c.charCodeAt(0))
    const transfer=new DataTransfer()
    transfer.items.add(new File([bytes],'linkgo.'+mime.split('/')[1],{type:mime}))
    const input=cm?.getInputField()||field
    input.focus()
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
    const deadline=Date.now()+35000
    do{
      const match=getBody().trim().match(/^!\[[^\]]*\]\(\s*<?(https:\/\/[^\s)<>]+)>?\s*\)$/)
      if(match){replace('');return {url:match[1]}}
      await sleep(250)
    }while(Date.now()<deadline)
    return {error:label+' 未确认图片上传'}
  }
  if(heading.maxLength>0 && title.length>heading.maxLength)return {error:'标题超过'+label+'长度限制'}
  nativeValue(heading,title)
  replace(markdown)
  if(getTitle()!==title)return {error:label+' 标题栏未接收完整标题（'+getTitle().length+'/'+title.length+' 字）'}
  if(getBody()!==text(markdown)){
    await sleep(300)
    if(getBody()!==text(markdown))return {error:label+' 正文输入区未接收完整内容（'+getBody().length+'/'+text(markdown).length+' 字）'}
  }
  if(platform==='tencent'){
    // The native button stays disabled until the editor's debounced change handler finishes.
    heading.blur()
    await sleep(650)
    for(let i=0;i<32;i++){
      const save=[...document.querySelectorAll('button,[role=button],.header-btn')].find(el=>
        visible(el)&&/^(存草稿|保存草稿|保存至草稿箱)$/.test(el.textContent.trim())&&
        !el.closest(':disabled,[aria-disabled=true],.disabled,[class*="is-disabled"]')&&
        getComputedStyle(el).pointerEvents!=='none'&&!el.querySelector(':disabled,[aria-disabled=true]'))
      if(save){save.click();return {submitted:true}}
      await sleep(250)
    }
    return {error:'腾讯云已接收正文，存草稿按钮未启用，请核对平台草稿箱'}
  }
  return {submitted:true}
}

function findSavedLink(title){
  const status=performance.getEntriesByType('navigation')[0]?.responseStatus
  if([403,451,567].includes(status)||document.title==='请求已被拦截')return {error:'平台拒绝访问草稿箱（'+(status>=400?'HTTP '+status:'请求已被拦截')+'），尚未确认保存，请核对平台草稿箱'}
  const links=[...document.querySelectorAll('a[href]')].filter(el=>el.textContent.trim()===title)
  const addresses=[...new Set(links.map(a=>a.href))]
  return addresses.length===1?{url:addresses[0]}:{}
}

async function openTencentCard(title){
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const visible=el=>el.getClientRects().length>0
  let opened=false
  for(let i=0;i<32;i++){
    const nodes=[...document.querySelectorAll('a,button,span,div,p,li')].filter(visible)
    const titles=nodes.filter(el=>el.children.length===0&&el.textContent.trim()===title)
    if(titles.length>1)return {error:'腾讯云草稿箱有多篇同名文章，请核对平台草稿箱'}
    if(titles.length===1){
      const link=titles[0].closest('a[href]')
      if(link)return {url:link.href}
      titles[0].click()
      // Only called in a new empty tab created for lookup. Loading an item can
      // display a confirmation about replacing the blank editor's contents.
      for(let j=0;j<20;j++){
        await sleep(150)
        if(new URL(location.href).searchParams.has('draftId'))break
        const prompt=[...document.querySelectorAll('div,p,h3,h4,span')].find(el=>
          visible(el)&&el.children.length===0&&/^确定加载此草稿内容吗[？?]$/.test(el.textContent.trim()))
        if(!prompt)continue
        for(let box=prompt.parentElement;box&&box!==document.body;box=box.parentElement){
          const confirm=[...box.querySelectorAll('button,a,[role=button]')].find(el=>visible(el)&&el.textContent.trim()==='确定')
          if(confirm){confirm.click();return {selected:true}}
        }
      }
      return {selected:true}
    }
    if(!opened){
      const trigger=nodes.find(el=>/^草稿箱\s*[（(]\s*\d+\s*[）)]$/.test(el.textContent.trim())&&el.children.length<4)
      if(trigger){trigger.click();opened=true}
    }
    await sleep(250)
  }
  return {error:'腾讯云草稿箱中未找到这个标题，请核对平台草稿箱'}
}

export async function communityDraft({platform,title,markdown,excerpt,images,taskId,verifyOnly},report,writer){
  const site=sites[platform]
  const key='community:'+platform+':'+taskId
  const receipt=(await chrome.storage.local.get(key))[key]
  if(platform==='51cto' && receipt?.accepted && receipt.url && editAddress(platform,receipt.url))return {url:receipt.url}
  async function verify(url,expected){
    report(96,'重开并核对'+site.name+'草稿')
    return withDraftTab(url,async tab=>{
      await pageCall(tab,platform,markdownForm,[platform,'verify',title,expected,''])
      return {url}
    })
  }
  // Save only the receipt and the image mapping, never another full copy of the manuscript.
  const applyImages=mapping=>images.reduce((body,img)=>Object.hasOwn(mapping,img.marker)?body.replaceAll(img.marker,()=>mapping[img.marker]):body,markdown).replace(/\r\n?/g,'\n')
  const embedded=images.filter(image=>markdown.includes(image.marker))
  const restore=urls=>Object.fromEntries(embedded.map((img,i)=>[img.marker,urls[i]]))
  if(receipt?.url&&receipt.urls?.length===embedded.length)return verify(receipt.url,applyImages(restore(receipt.urls)))
  async function recover(urls){
    const list=platform==='51cto'?'https://blog.51cto.com/creative-center/draft':site.entry
    const findInList=async tab=>{
      if(platform==='tencent')await pageCall(tab,platform,markdownForm,[platform,'probe','','',''])
      for(let i=0;i<25;i++){
        const found=await pageCall(tab,platform,platform==='tencent'?openTencentCard:findSavedLink,[title])
        if(found.url&&editAddress(platform,found.url))return found.url
        if(found.selected){
          for(let j=0;j<35;j++){
            const page=await chrome.tabs.get(tab.id)
            const address=page.url&&editAddress(platform,page.url)
            if(address)return address
            await wait(250)
          }
          break
        }
        await wait(300)
      }
      throw new Error(site.name+' 草稿箱中未找到本次稿件的编辑链接，请核对平台草稿箱')
    }
    const url=platform==='51cto'&&verifyOnly&&writer?await findInList(writer):await withDraftTab(list,findInList)
    if(!urls||urls.length!==embedded.length)throw new Error('已找到同名编辑页，缺少本次上传图片的记录，请核对平台草稿箱')
    const confirmed=await verify(url,applyImages(restore(urls)))
    await chrome.storage.local.set({[key]:{url,urls}})
    return confirmed
  }
  if(verifyOnly)return recover(receipt?.urls??(embedded.length?null:[]))
  const work=async tab=>{
    report(34,'打开'+site.name+'写作页')
    if(platform==='51cto')await pageCall(tab,platform,saveCtoDraft,['ready',title])
    else await pageCall(tab,platform,markdownForm,[platform,'ready','','',''])
    const urls=[]
    for(const [i,image] of embedded.entries()){
      report(40+Math.floor(40*i/embedded.length),'上传图片 '+(i+1)+'/'+embedded.length)
      const data=await imageData(image.source)
      const uploaded=platform==='51cto'?await pageCall(tab,platform,uploadCto,[data,i]):
        await pageCall(tab,platform,markdownForm,[platform,'image','','',data])
      urls.push(uploaded.url)
    }
    const body=applyImages(restore(urls))
    await chrome.storage.local.set({[key]:{urls}})
    if(platform==='51cto'){
      report(85,'提交 51CTO 草稿')
      const saved=await pageCall(tab,platform,saveCtoDraft,['save',title,body,excerpt||''])
      if(!saved.url || !editAddress(platform,saved.url))throw new Error('未收到 51CTO 草稿编号，请核对平台草稿箱')
      // The job runner also persists the final receipt. Once the platform
      // accepted the draft, a failed image-map cache must not cause a resend.
      await chrome.storage.local.set({[key]:{url:saved.url,urls,accepted:true}}).catch(()=>{})
      return {url:saved.url}
    }
    report(83,'写入'+site.name+'编辑器')
    await pageCall(tab,platform,markdownForm,[platform,'write',title,body,''])
    report(90,'等待'+site.name+'保存草稿')
    let url
    for(let i=0;i<65&&!url;i++){
      await wait(500)
      const page=await chrome.tabs.get(tab.id)
      url=page.url&&editAddress(platform,page.url)
      if(!url && i%6===5){
        const found=await pageCall(tab,platform,findSavedLink,[title])
        url=found.url&&editAddress(platform,found.url)
      }
    }
    if(!url)return recover(urls)
    await chrome.storage.local.set({[key]:{url,urls}})
    return verify(url,body)
  }
  return platform==='51cto'&&writer?work(writer):withDraftTab(site.entry,work)
}
