import {draftScript,editTab,pageDeadline,withDraftTab} from './draftTabs.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkExcerpt,onEditorOpen,prepareExcerpt} from './draftExcerpt.js'
import {creatorPage} from './creatorPage.js'

const sites={
  x:{name:'X',list:'https://x.com/compose/articles'},
  douyin:{name:'抖音',list:'https://creator.douyin.com/creator-micro/content/upload?default-tab=5'}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const keyFor=(platform,id)=>'creator:'+platform+':'+id
const login=platform=>'请登录'+(platform==='x'?' X ':'抖音创作者中心')+'后继续分发'
const douyinKeys=[['creation_id'],['draft_id','draftId','draftID'],['local_id','localId']]
const validOrder=value=>typeof value==='string'&&/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value)
const validOwner=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)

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
  if(params.getAll('type').length>1||params.get('type')==='new')return
  const identifiers=[]
  for(const group of douyinKeys){
    const values=group.flatMap(key=>params.getAll(key))
    if(!values.length)continue
    if(values.length!==1||!/^[a-zA-Z0-9_-]{1,100}$/.test(values[0])||/^(?:0+|-1|null|undefined|false)$/i.test(values[0]))return
    identifiers.push(group.find(key=>params.has(key)))
  }
  if(!identifiers.length)return
  const safe=new URL(url.origin+url.pathname)
  for(const key of [...identifiers,'type','default-tab','media_type','enter_from','init_timestamp']){
    const value=params.get(key)
    if(value&&/^[\w-]{1,100}$/.test(value))safe.searchParams.set(key,value)
  }
  return safe.href
}

// A normal page load can change the referrer and timestamp. The stable ID
// issued to this task cannot change at any later step, even for identical text.
function checkedAddress(platform,actual,expected){
  const address=creatorAddress(platform,actual)
  if(!expected)return address
  if(address===expected)return address
  if(platform==='douyin'&&address){
    const prior=new URL(expected).searchParams,current=new URL(address).searchParams
    if(douyinKeys.flat().every(key=>!prior.has(key)||prior.get(key)===current.get(key)))return address
  }
  throw Error(sites[platform].name+' 草稿编号不符，已停止操作，请核对草稿箱')
}

async function call(tab,platform,mode,data){
  const site=sites[platform]
  const entry=new URL(site.list)
  // The native composer can spend 55 s mounting controls and another
  // 90 s restoring pictures. Its own timers stop during a page freeze.
  const budget={new:100000,locate:80000,plan:70000,resume:180000,write:85000,
    cover:155000,picture:135000,save:165000,verify:120000}[mode]
  let observing=false,losses=0
  for(let i=0;i<120;i++){
    const current=await chrome.tabs.get(tab.id)
    if(!current.pendingUrl&&current.url&&current.url!=='about:blank'){
      const url=new URL(current.url)
      if(url.origin!==entry.origin||url.username||url.password)throw new Error(site.name+' 编辑页站点已改变，已停止操作')
      if(/\/(?:login|signin|passport)(?:\/|$)/.test(url.pathname))throw new Error(login(platform))
      if(observing){
        // A full document navigation can discard the return from the click.
        // Follow the same tab, never click New or a draft card a second time.
        if(platform==='douyin'&&url.pathname==='/creator-micro/content/post/article'){
          if(mode==='new'&&(url.searchParams.getAll('type').length!==1||url.searchParams.get('type')!=='new'))
            throw Error('抖音未进入新文章，已保留原稿，请核对草稿箱')
          if(mode==='locate'&&url.searchParams.get('type')==='new')throw Error('抖音未找到原稿，请核对草稿箱')
          return {ok:true,url:current.url}
        }
        if(platform==='x'&&creatorAddress(platform,current.url))return {ok:true,url:current.url}
        if(url.pathname!==entry.pathname&&!(platform==='x'&&/^\/compose\/articles\/(?:new|create)\/?$/.test(url.pathname)))break
        await delay(250)
        continue
      }
      if(losses&&data.url)checkedAddress(platform,current.url,data.url)
      let result
      try{
        const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:creatorPage,args:[platform,mode,data]},
          budget,site.name+' 长文编辑器未响应，请核对草稿箱')
        result=frame?.result
      }catch(error){
        if(error.pageTimeout){
          if(mode==='save'&&creatorAddress(platform,data.url))return {readback:true}
          if(mode==='new'||mode==='locate'){observing=true;continue}
          throw error
        }
        if(!/frame.*removed|document.*unloaded|execution context.*destroyed/i.test(error.message))throw error
      }
      if(!result){
        if(mode==='new'||mode==='locate'){observing=true;continue}
        if(mode==='verify'&&data.url&&losses++<2){await delay(300);continue}
        if(mode==='save'&&creatorAddress(platform,data.url))return {readback:true}
        throw Error(site.name+' 编辑器未返回结果，请核对草稿箱')
      }
      if(result.error)throw new Error(result.error)
      return result
    }
    await delay(250)
  }
  throw new Error(site.name+(observing?' 未确认长文编辑地址，请核对草稿箱':' 写作页未就绪'))
}

async function recover(platform,receipt,windowId,verifyOnly=false,excerpt,review){
  const site=sites[platform]
  const url=creatorAddress(platform,receipt.url)
  if(receipt.url&&!url||platform==='x'&&!url)throw Error(site.name+' 原稿地址无效，请核对草稿箱')
  if(!receipt.hash||!receipt.title)throw new Error(site.name+' 未收到完整回执，请核对草稿箱')
  // Only an explicit read-only check may use a user-opened X editor.
  // Automatic checks after a write still require an independent reload.
  if(verifyOnly&&platform==='x'&&url){
    const open=(await chrome.tabs.query({url})).filter(tab=>tab.url===url&&!tab.pendingUrl)
    if(open.length===1&&!open[0].discarded&&!open[0].frozen){
      const result=await call(open[0],platform,'verify',{...receipt,url,requireSaved:true})
      if(!result.ok||creatorAddress(platform,result.url)!==url)throw Error('X 草稿与原稿不符，请核对草稿箱')
      return {url}
    }
  }
  const read=()=>withDraftTab(url||site.list,async(tab,reveal)=>{
    const located=url||creatorAddress(platform,(await call(tab,platform,'locate',{title:receipt.title})).url)
    const result=await call(tab,platform,'verify',{...receipt,url:located})
    if(!result.ok)throw new Error(site.name+' 草稿与原稿不符，请核对草稿箱')
    const address=checkedAddress(platform,result.url,located)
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
    if(!url||windowId!==undefined||
      !error.pageTimeout&&!(platform==='x'&&/^X 长文编辑器未就绪，未找到标题和正文输入框$/.test(error.message)))throw error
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
    report(85,'重开'+sites[article.platform].name+'原稿并核对已上传配图')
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
  if(saved?.owner!==undefined&&!validOwner(saved.owner))
    throw Error(site.name+' 无法核对原账号，已停止操作，请核对草稿箱')
  if(checkpoint.url&&(!saved||saved.url!==checkpoint.url||saved.hash!==checkpoint.hash||saved.owner!==checkpoint.owner))
    throw Error(site.name+'原稿回执已变化，已停止补图，请核对草稿箱')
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
  if(saved?.url&&!prior)throw Error(site.name+' 原稿地址无效，请核对草稿箱')
  const pendingX=platform==='x'&&prior&&saved?.pending
  if(article.verifyOnly||article.repair&&!saved?.hash&&!pendingX||saved&&!article.repair&&!pendingX)throw new Error(uncertain)
  if(saved&&platform==='x'&&!prior)throw new Error(uncertain)

  // Keep the exact bytes across a single continuation. Signed source URLs
  // may have expired by the time the editor becomes unresponsive.
  const pictureOrder=articlePicturePlan(site.name,{html:article.html,images:article.images,cover:article.cover}).order
  if(article.images.some(({marker})=>!/^linkgoasset[a-f0-9]{32}$/.test(marker)))throw new Error('配图标识无效')
  if(article.cover&&article.coverFirst&&pictureOrder[0]!==article.cover)throw Error(site.name+'正文首图与封面不一致，请重新选择封面')
  const files=checkpoint.files||{}
  if(!checkpoint.files)for(const [i,{marker,source,formula}] of article.images.entries()){
    report(32+Math.floor(12*i/article.images.length),'读取配图 '+(i+1)+'/'+article.images.length)
    files[marker]=await imageData(source,{portable:true,maxBytes:5*1024*1024,
      minSide:platform==='douyin'?110:0,formulaWidth:formula?1000:0})
  }
  report(45,'检查'+site.name+'长文权限')
  let receipt
  try{
    const fill=async (tab,retryUrl,retire)=>{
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
      const recovery=checkpoint.recovery
      const plan=await call(tab,platform,saved?.hash?'resume':'plan',{...data,hash:saved?.hash,owner:saved?.owner,url,recovery})
      if(saved?.owner&&plan.owner!==saved.owner||plan.owner!==undefined&&!validOwner(plan.owner))
        throw Error(site.name+' 无法核对原账号，已停止填写，请核对草稿箱')
      if(data.requireBlank&&creatorAddress('x',plan.url)!==prior)throw Error('X 草稿编号不符，已停止填写')
      if((data.cover?!['native','firstImage'].includes(plan.coverPlacement):!!plan.coverPlacement)||
        data.coverPlacement&&plan.coverPlacement!==data.coverPlacement)
        throw Error(site.name+' 封面位置与稿件不匹配')
      const expected=plan.coverPlacement==='firstImage'&&!data.coverFirst?[data.cover,...pictureOrder]:pictureOrder
      if(!plan.hash||!Array.isArray(plan.pictures)||plan.pictures.length!==expected.length||
        plan.pictures.some((id,i)=>id!==expected[i]||!files[id])||data.cover&&!files[data.cover])
        throw new Error(site.name+' 图片与稿件不匹配')
      if(saved?.hash&&saved.hash!==plan.hash&&saved.hash!==plan.legacyHash)throw new Error(uncertain+'。原稿内容不一致')
      if(recovery&&(!plan.recovered||!plan.hasText||plan.hash!==saved.hash||plan.pictures.length!==saved.count||
        ![recovery.count,recovery.count+1].includes(plan.inserted)))
        throw Error(site.name+' 原稿配图进度未确认，已停止补图，请核对草稿箱')
      const planned=checkedAddress(platform,plan.url,url)
      if(platform==='x'&&!planned)throw Error('X 原稿地址无效，请核对草稿箱')
      receipt={title,hash:plan.hash,coverPlacement:plan.coverPlacement,count:plan.pictures.length,url:planned}
      if(plan.owner)receipt.owner=plan.owner
      if(saved?.hash===plan.hash&&validOrder(saved.photoOrder))receipt.photoOrder=saved.photoOrder
      if(data.requireBlank&&!plan.hasText)receipt.requireBlank=true
      await chrome.storage.local.set({[key]:receipt})
      report(50,'填写标题和正文')
      if(!plan.hasText){
        // The summary can mount only after Douyin receives a title. Arm
        // the same one-shot form handler used by the other long writers.
        if(platform==='douyin'&&article.excerpt)
          await pageDeadline(prepareExcerpt(tab,plan.url,title,article.excerpt),8000,'抖音简介栏未响应，请核对草稿箱')
        const written=await call(tab,platform,'write',{...data,...receipt,resume:!!saved?.hash})
        // Douyin can issue a durable creation ID as soon as the text lands.
        // Pin it before any upload so a lost photo response stays recoverable.
        if(written.url){
          const assigned=checkedAddress(platform,written.url,receipt.url)
          if(assigned&&!receipt.url){
            receipt.url=assigned
            await chrome.storage.local.set({[key]:receipt})
          }
        }
      }
      let previousOrder
      const trackBatch=!!(retire&&!saved&&!manual&&receipt.owner&&plan.pictures.length>1)
      for(let i=plan.pictures.length-1-(plan.inserted||0);i>=0;i--){
        const count=plan.pictures.length-i
        report(60+Math.floor(26*(count-1)/plan.pictures.length),'上传第 '+count+'/'+plan.pictures.length+' 处配图')
        try{
          const picture=await call(tab,platform,'picture',{title,url:receipt.url,owner:receipt.owner,offset:plan.offsets[i],index:i,inserted:count-1,
            offsets:plan.offsets,hash:plan.hash,file:files[plan.pictures[i]],trackBatch})
          previousOrder=picture.batchOrder
          // Persist the order before Save can navigate out of the document.
          const assigned=picture.url&&checkedAddress(platform,picture.url,receipt.url)
          if(assigned&&!receipt.url||!i&&validOrder(picture.photoOrder)){
            if(assigned)receipt.url=assigned
            if(!i&&validOrder(picture.photoOrder))receipt.photoOrder=picture.photoOrder
            await chrome.storage.local.set({[key]:receipt})
          }
        }catch(error){
          // Native editors autosave while inserting files in reverse. A
          // missing reply can mean either zero or one additional photo.
          // Never click New again or close a manually selected editor.
          if(error.pageTimeout&&trackBatch&&receipt.url&&count>1&&validOrder(previousOrder)){
            await retire()
            Object.assign(checkpoint,{url:receipt.url,hash:receipt.hash,owner:receipt.owner,files,
              recovery:{count:count-1,order:previousOrder}})
          }else if(platform==='douyin'&&!saved&&receipt.url&&/^抖音 第 \d+ 处图片未上传完成/.test(error.message)){
            Object.assign(checkpoint,{url:receipt.url,hash:receipt.hash,owner:receipt.owner,files})
          }
          throw error
        }
      }
      if(platform==='douyin'&&plan.hasText&&article.excerpt&&receipt.url){
        // A resumed article already has a title and won't emit another
        // title event. Recheck identity and only fill an untouched field.
        const page=await chrome.tabs.get(tab.id)
        if(creatorAddress(platform,page.url)===receipt.url)
          await pageDeadline(prepareExcerpt(tab,page.url,title,article.excerpt,false,platform),8000,'抖音简介栏未响应，请核对草稿箱')
      }
      if(receipt.coverPlacement==='native'&&!plan.hasCover){
        report(86,'上传独立封面')
        await call(tab,platform,'cover',{title,url:receipt.url,owner:receipt.owner,file:files[data.cover]})
      }
      report(88,'核对并暂存'+site.name+'长文')
      // X needs the original layout too, to distinguish empty code lines
      // from the writer's own caret paragraphs during autosave.
      const done=await call(tab,platform,'save',{...data,...receipt})
      // Losing a native save result is not success. Leave the checkpoint
      // intact for the independent read of this exact ID below.
      if(done.readback)return
      if(!done.ok)throw new Error(uncertain)
      if(validOrder(done.photoOrder))receipt.photoOrder=done.photoOrder
      delete receipt.requireBlank
      receipt.url=checkedAddress(platform,done.url,receipt.url)
      await chrome.storage.local.set({[key]:receipt})
    }
    // A manually selected X draft can already be hydrated in its own
    // tab. Reuse only that exact tab, leaving its focus and lifetime alone.
    const open=prior&&(manual||saved?.requireBlank)
      ?(await chrome.tabs.query({url:prior})).filter(tab=>tab.url===prior&&!tab.pendingUrl):[]
    if(open.length>1)throw Error('请只保留一个指定的 X 空白长文编辑页')
    if(open.length)await fill(open[0])
    else{
      const fillNew=(tab,_reveal,_retain,close)=>fill(tab,undefined,close)
      try{await withDraftTab(prior||site.list,fillNew)}
      catch(error){
        // A cold Douyin tab can stall before any changes. Only repeat a
        // known loading failure on the identical URL, never a partial write.
        if(platform==='x'&&!prior&&receipt?.pending&&receipt.url&&/^X 长文编辑器未就绪/.test(error.message)){
          // A SPA can issue the ID without mounting the form. The plan
          // hasn't written anything yet. Reopen that ID once, never New.
          const reserved=receipt.url
          report(46,'重新载入同一篇 X 长文')
          await withDraftTab(reserved,(tab,_reveal,_retain,close)=>fill(tab,reserved,close))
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
