import {editTab,withDraftTab} from './draftTabs.js'
import {imageData} from './imageData.js'
import {checkExcerpt,onEditorOpen,prepareExcerpt} from './draftExcerpt.js'
import {creatorPage} from './creatorPage.js'

const sites={
  x:{name:'X',list:'https://x.com/compose/articles'},
  douyin:{name:'抖音',list:'https://creator.douyin.com/creator-micro/content/upload?default-tab=5'}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const keyFor=(platform,id)=>'creator:'+platform+':'+id
const login=platform=>'请登录'+(platform==='x'?' X ':'抖音创作者中心')+'后继续分发'

// A site may add tracking information. Only store a reusable, editor-specific
// address. For a local Douyin draft, resolve its unique card again on open.
export function creatorAddress(platform,address){
  let url
  try{url=new URL(address)}catch{return}
  if(url.username||url.password)return
  if(platform==='x'&&url.origin==='https://x.com'&&/^\/compose\/articles\/edit\/[1-9]\d{0,24}$/.test(url.pathname))
    return url.origin+url.pathname
  if(platform!=='douyin'||url.origin!=='https://creator.douyin.com'||url.pathname!=='/creator-micro/content/post/article')return
  const params=url.searchParams
  if(params.get('type')==='new')return
  const identifier=['creation_id','draft_id','draftId','local_id','localId','draftID'].find(key=>/^[a-zA-Z0-9_-]{1,100}$/.test(params.get(key)||''))
  if(!identifier)return
  const safe=new URL(url.origin+url.pathname)
  for(const key of [identifier,'type','default-tab','media_type','enter_from','init_timestamp']){
    const value=params.get(key)
    if(value&&/^[\w-]{1,100}$/.test(value))safe.searchParams.set(key,value)
  }
  return safe.href
}

async function call(tab,platform,mode,data){
  const site=sites[platform]
  for(let i=0;i<120;i++){
    const current=await chrome.tabs.get(tab.id)
    if(!current.pendingUrl&&current.url!=='about:blank'){
      if(!current.url)throw new Error(login(platform))
      const url=new URL(current.url)
      if(url.origin!==new URL(site.list).origin||/\/(?:login|signin|passport)(?:\/|$)/.test(url.pathname))throw new Error(login(platform))
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:creatorPage,args:[platform,mode,data]})
      const result=frame?.result
      if(!result||result.error)throw new Error(result?.error||site.name+' 编辑器未返回结果')
      return result
    }
    await delay(250)
  }
  throw new Error(site.name+' 写作页未就绪')
}

async function recover(platform,receipt,windowId,verifyOnly=false,excerpt,review){
  const site=sites[platform]
  const url=creatorAddress(platform,receipt.url)
  if(!receipt.hash||!receipt.title)throw new Error(site.name+' 未收到完整回执，请核对草稿箱')
  // Only an explicit read-only check may use a user-opened X editor.
  // Automatic checks after a write still require an independent reload.
  if(verifyOnly&&platform==='x'&&url){
    const open=(await chrome.tabs.query({url})).filter(tab=>tab.url===url&&!tab.pendingUrl)
    if(open.length===1){
      const result=await call(open[0],platform,'verify',{...receipt,url,requireSaved:true})
      if(!result.ok||creatorAddress(platform,result.url)!==url)throw Error('X 草稿与原稿不符，请核对草稿箱')
      return {url}
    }
  }
  const read=()=>withDraftTab(url||site.list,async(tab,reveal)=>{
    if(!url)await call(tab,platform,'locate',{title:receipt.title})
    const result=await call(tab,platform,'verify',receipt)
    if(!result.ok)throw new Error(site.name+' 草稿与原稿不符，请核对草稿箱')
    const address=creatorAddress(platform,result.url)
    if(windowId!==undefined){
      await reveal(windowId)
      if(platform==='douyin'&&excerpt){
        const page=await chrome.tabs.get(tab.id).catch(()=>null)
        if(page?.url&&page.url===result.url&&new URL(page.url).origin==='https://creator.douyin.com'&&
          new URL(page.url).pathname==='/creator-micro/content/post/article')
          return {url:address,...await onEditorOpen(page,page.url,receipt.title,excerpt,platform,review)}
      }
    }
    const intro=platform==='douyin'&&excerpt&&windowId===undefined&&address
      ?await checkExcerpt(tab,result.url,receipt.title,excerpt):{}
    return {opened:true,url:address,...intro}
  })
  try{return await read()}
  catch(error){
    // A cold Articles tab can remain on the list shell even though the
    // native editor already issued an ID. Retry only a read of that ID.
    if(platform!=='x'||!url||windowId!==undefined||
      !/^X 长文编辑器未就绪，未找到标题和正文输入框$/.test(error.message))throw error
    return read()
  }
}

export async function openCreatorDraft(platform,mediaId,windowId,excerpt,review){
  if(!Object.hasOwn(sites,platform)||!Number.isInteger(windowId)||typeof mediaId!=='string'||
    !mediaId.startsWith(platform+'-')||!/^[\w-]{1,80}$/.test(mediaId.slice(platform.length+1)))throw new Error('草稿编号无效')
  const key=keyFor(platform,mediaId.slice(platform.length+1))
  const receipt=(await chrome.storage.local.get(key))[key]
  if(!receipt?.verified)throw new Error('本机没有这篇已核对草稿的回执')
  // A user may have edited an already verified draft. Open it by ID without
  // requiring the edited version to remain identical to the original.
  const url=creatorAddress(platform,receipt.url)
  if(url){
    const candidates=await chrome.tabs.query({windowId,url:new URL(url).origin+'/*'})
    const editor=candidates.find(tab=>!tab.pendingUrl&&creatorAddress(platform,tab.url)===url)
    if(editor){
      await editTab(()=>chrome.tabs.update(editor.id,{active:true}))
      if(platform==='douyin'&&excerpt)return onEditorOpen(editor,editor.url,receipt.title,excerpt,platform,review)
    }
    else{
      const tab=await editTab(()=>chrome.tabs.create({url,active:true,windowId}))
      if(platform==='douyin')return onEditorOpen(tab,url,receipt.title,excerpt,platform,review)
    }
    return {opened:true}
  }
  return recover(platform,receipt,windowId,false,excerpt,review)
}

export async function creatorDraft(article,report){
  const checkpoint={}
  try{return await creatorAttempt(article,report,checkpoint)}
  catch(error){
    if(!checkpoint.url||article.repair||article.verifyOnly||article.openOnly||article.confirmedNoDraft)throw error
    report(85,'重开抖音原稿并核对已上传配图')
    return creatorAttempt({...article,repair:true},report,checkpoint)
  }
}

async function creatorAttempt(article,report,checkpoint){
  const {platform,taskId}=article
  const site=sites[platform]
  const title=article.title.trim()
  if(!Object.hasOwn(sites,platform)||!/^[\w-]{1,80}$/.test(taskId)||!title||!article.html?.trim())throw new Error('需要有效任务、标题和正文')
  if(platform==='douyin'&&Array.from(title).length>30)throw new Error('抖音文章标题最多 30 个字，请缩短标题后再分发')
  const key=keyFor(platform,taskId)
  const saved=(await chrome.storage.local.get(key))[key]
  if(checkpoint.url&&(!saved||saved.url!==checkpoint.url||saved.hash!==checkpoint.hash))
    throw Error('抖音原稿回执已变化，已停止补图，请核对草稿箱')
  const uncertain=site.name+' 未确认保存，请核对草稿箱'
  const verify=async receipt=>{
    report(94,'重开'+site.name+'草稿并核对图文')
    let checked
    try{
      checked=await recover(platform,{...receipt,html:article.html,cover:article.cover,coverFirst:article.coverFirst},undefined,article.verifyOnly,article.excerpt)
      if(checked.url)receipt.url=checked.url
    }
    catch(error){
      if(error.message===login(platform)||/草稿箱|^请登录/.test(error.message))throw error
      throw new Error(uncertain+'。'+error.message)
    }
    delete receipt.requireBlank
    await chrome.storage.local.set({[key]:{...receipt,verified:true}})
    return {mediaId:platform+'-'+taskId,coverPlacement:receipt.coverPlacement,...(checked.excerptMismatch?{excerptMismatch:true}:checked.excerptVerified?{excerptVerified:checked.excerptVerified}:{})}
  }
  if(saved?.title&&saved.title!==title)throw new Error('任务与已存草稿标题不符，请核对草稿箱')
  if(saved?.hash&&(saved.verified||!article.repair||article.verifyOnly))return verify(saved)
  const manual=article.xBlankId
  if(manual!==undefined&&(platform!=='x'||article.verifyOnly||article.repair||article.openOnly||
    typeof manual!=='string'||!/^[1-9]\d{0,24}$/.test(manual)||saved))throw new Error('指定的 X 空白稿不可用，请核对草稿箱')
  const prior=manual?site.list+'/edit/'+manual:creatorAddress(platform,saved?.url)
  const pendingX=platform==='x'&&prior&&saved?.pending
  if(article.verifyOnly||article.repair&&!saved?.hash&&!pendingX||saved&&!article.repair&&!pendingX)throw new Error(uncertain)
  if(saved&&platform==='x'&&!prior)throw new Error(uncertain)

  const files={}
  for(const [i,{marker,source,formula}] of article.images.entries()){
    if(!/^linkgoasset[a-f0-9]{32}$/.test(marker))throw new Error('配图标识无效')
    report(32+Math.floor(12*i/article.images.length),'读取配图 '+(i+1)+'/'+article.images.length)
    files[marker]=await imageData(source,{portable:true,maxBytes:5*1024*1024,
      minSide:platform==='douyin'?110:0,formulaWidth:formula?1000:0})
  }
  report(45,'检查'+site.name+'长文权限')
  let receipt
  try{
    const fill=async (tab,retryUrl)=>{
      let url=retryUrl||prior
      if(!url){
        const page=await call(tab,platform,saved?'locate':'new',{title})
        url=creatorAddress(platform,page.url)
        // X issues its draft ID before the title field has even mounted.
        // A failed form load must not create another blank article on retry.
        if(platform==='x'&&url){
          receipt={title,url,pending:true}
          await chrome.storage.local.set({[key]:receipt})
        }
      }
      const data={title,html:article.html,cover:article.cover||'',coverFirst:article.coverFirst,coverPlacement:saved?.coverPlacement}
      if(manual||saved?.requireBlank)data.requireBlank=true
      if(manual){
        receipt={title,url,pending:true,requireBlank:true}
        await chrome.storage.local.set({[key]:receipt})
      }
      const plan=await call(tab,platform,saved?.hash?'resume':'plan',{...data,hash:saved?.hash,url})
      if(data.requireBlank&&creatorAddress('x',plan.url)!==prior)throw Error('X 草稿编号不符，已停止填写')
      if(!plan.hash||!Array.isArray(plan.pictures)||plan.pictures.some(id=>!files[id])||data.cover&&!files[data.cover])
        throw new Error(site.name+' 图片与稿件不匹配')
      if(saved?.hash&&saved.hash!==plan.hash&&saved.hash!==plan.legacyHash)throw new Error(uncertain+'。原稿内容不一致')
      receipt={title,hash:plan.hash,coverPlacement:plan.coverPlacement,count:plan.pictures.length,url:creatorAddress(platform,plan.url)}
      if(data.requireBlank&&!plan.hasText)receipt.requireBlank=true
      await chrome.storage.local.set({[key]:receipt})
      report(50,'填写标题和正文')
      if(!plan.hasText){
        // The summary can mount only after Douyin receives a title. Arm
        // the same one-shot form handler used by the other long writers.
        if(platform==='douyin'&&article.excerpt)await prepareExcerpt(tab,plan.url,title,article.excerpt)
        await call(tab,platform,'write',{...data,...receipt,resume:!!saved?.hash})
      }
      for(let i=plan.pictures.length-1-(plan.inserted||0);i>=0;i--){
        const count=plan.pictures.length-i
        report(60+Math.floor(26*(count-1)/plan.pictures.length),'上传第 '+count+'/'+plan.pictures.length+' 处配图')
        try{
          await call(tab,platform,'picture',{title,url:receipt.url,offset:plan.offsets[i],index:i,inserted:count-1,
            offsets:plan.offsets,hash:plan.hash,file:files[plan.pictures[i]]})
        }catch(error){
          if(platform==='douyin'&&!saved&&receipt.url&&/^抖音 第 \d+ 处图片未上传完成/.test(error.message)){
            checkpoint.url=receipt.url
            checkpoint.hash=receipt.hash
          }
          throw error
        }
      }
      if(platform==='douyin'&&plan.hasText&&article.excerpt&&receipt.url){
        // A resumed article already has a title and won't emit another
        // title event. Recheck identity and only fill an untouched field.
        const page=await chrome.tabs.get(tab.id)
        if(creatorAddress(platform,page.url)===receipt.url)
          await prepareExcerpt(tab,page.url,title,article.excerpt,false,platform)
      }
      if(receipt.coverPlacement==='native'&&!plan.hasCover){
        report(86,'上传独立封面')
        await call(tab,platform,'cover',{title,url:receipt.url,file:files[data.cover]})
      }
      report(88,'核对并暂存'+site.name+'长文')
      // X needs the original layout too, to distinguish empty code lines
      // from the writer's own caret paragraphs during autosave.
      const done=await call(tab,platform,'save',{...data,...receipt})
      if(!done.ok)throw new Error(uncertain)
      delete receipt.requireBlank
      receipt.url=creatorAddress(platform,done.url)||receipt.url
      await chrome.storage.local.set({[key]:receipt})
    }
    // A manually selected X draft can already be hydrated in its own
    // tab. Reuse only that exact tab, leaving its focus and lifetime alone.
    const open=prior&&(manual||saved?.requireBlank)
      ?(await chrome.tabs.query({url:prior})).filter(tab=>tab.url===prior&&!tab.pendingUrl):[]
    if(open.length>1)throw Error('请只保留一个指定的 X 空白长文编辑页')
    if(open.length)await fill(open[0])
    else{
      try{await withDraftTab(prior||site.list,tab=>fill(tab))}
      catch(error){
        // A cold Douyin tab can stall before any changes. Only repeat a
        // known loading failure on the identical URL, never a partial write.
        if(platform==='x'&&!prior&&receipt?.pending&&receipt.url&&/^X 长文编辑器未就绪/.test(error.message)){
          // A SPA can issue the ID without mounting the form. The plan
          // hasn't written anything yet. Reopen that ID once, never New.
          const reserved=receipt.url
          report(46,'重新载入同一篇 X 长文')
          await withDraftTab(reserved,tab=>fill(tab,reserved))
        }else if(platform==='douyin'&&saved?.hash&&prior&&!receipt&&/^抖音 草稿中的配图仍在加载/.test(error.message)){
          report(46,'重新载入抖音原稿配图')
          await withDraftTab(prior,tab=>fill(tab))
        }else throw error
      }
    }
  }catch(error){
    if(!receipt&&!saved||/^请登录|草稿箱/.test(error.message))throw error
    throw new Error(uncertain+'。'+error.message)
  }
  return verify(receipt)
}
