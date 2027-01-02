import {draftDocumentReady,draftScript,editTab,withUploadTab} from './draftTabs.js'
import {draftLink,mediaEditor,mediaManagement,sohuWriter,neteaseWriter} from './draftLinks.mjs'
import {mediaPage} from './mediaPage.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkedArticleUploads,imageDigest,uploadCache,verifyDraftAccount} from './uploadCache.js'
import {checkExcerpt,onEditorOpen} from './draftExcerpt.js'

const channels={
  sohu:{name:'搜狐号',writer:sohuWriter},
  netease:{name:'网易号',writer:neteaseWriter}
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const proof=(title,body)=>imageDigest(JSON.stringify([title.trim(),body]))
const referenceProof=(bodyDigest,refs)=>imageDigest(JSON.stringify([bodyDigest,refs.photos,refs.links]))
function parseLink(platform,url){
  try{return draftLink(platform,url)}catch{return undefined}
}

function visit(message,url,read,work){
  const {platform,title}=message
  const {name,writer}=channels[platform]
  const origin=new URL(writer).origin
  const expected=parseLink(platform,url)
  return withUploadTab(url,async(tab,transfers,reveal)=>{
    async function call(action,fields={}){
      const current=await chrome.tabs.get(tab.id)
      if(current.pendingUrl||current.url==='about:blank'||!current.url&&current.status!=='complete')return {waiting:true}
      if(!current.url?.startsWith(origin+'/'))throw Error('请登录'+name+'后继续分发')
      if(!await draftDocumentReady(tab.id,current,origin))return {waiting:true,detail:'写作页尚未载入'}
      const redirected=expected&&parseLink(platform,current.url)?.id!==expected.id
      if(redirected&&!(platform==='sohu'&&new URL(current.url).pathname==='/')&&
        !/login|passport|signin/i.test(current.url))return {waiting:true,detail:'未返回原编辑页'}
      // Sohu may perform two account checks before its single upload or
      // save. NetEase can lose the tab immediately after the Save click.
      const budget=platform==='sohu'&&['upload','save'].includes(action)?90000:
        ['account','store','import'].includes(action)?50000:20000
      const [frame]=await draftScript({target:{tabId:tab.id},func:mediaPage,
        args:[redirected?'guest':action,{platform,writer,title,read,href:current.url,...fields}]},
        budget,name+'写作页未响应，请稍后重试').catch(error=>{
          if(action==='import')throw Error('网易号图文导入回执中断，请核对草稿箱')
          if(action==='store'&&(error.pageTimeout||/frame.*removed|document.*unloaded/i.test(error.message)))return []
          throw error
        })
      const value=frame?.result
      if(!value&&action==='import')throw Error('网易号图文导入回执中断，请核对草稿箱')
      // A successful Save can navigate away before the script returns.
      // Never dispatch another click. Only the URL or list can recover it.
      if(!value&&action==='store')return {lost:true}
      if(!value||value.error)throw Error(value?.error||name+'编辑器没有响应')
      return value
    }
    async function until(action,fields,tries=60){
      let last,redirected=false
      for(let i=0;i<tries;i++){
        let result
        try{result=await call(action,fields)}
        catch(error){
          if(action==='ready'&&platform==='netease'&&!read&&!redirected&&
            /frame .*showing error page/i.test(error.message)){
            redirected=true
            await pause(750)
            await editTab(()=>chrome.tabs.update(tab.id,{url:writer}))
            continue
          }
          // The account request can be cancelled by the writer's delayed
          // redirect to the public feed. Observe that page without writing.
          if(action==='account'&&platform==='sohu'&&
            /未返回可用的账号信息|请求未完成|编辑器没有响应|frame.*removed/i.test(error.message)){
            for(let n=0;n<12;n++){
              await pause(500)
              await call('guest')
            }
          }
          throw error
        }
        if(!result.waiting)return result
        if(result.writerLink&&!redirected&&!read&&i>=3&&(action==='ready'||action==='account')){
          redirected=true
          await editTab(()=>chrome.tabs.update(tab.id,{url:writer}))
        }
        last=result.detail||last
        await pause(500)
      }
      throw Error(name+(last||'编辑器未就绪'))
    }
    const transferImages=(account,total,report)=>transfers(account,total,report,async next=>{
      tab=next
      return (await until('account')).account
    })
    try{return await work({tab,reveal,call,until,transferImages})}
    catch(error){
      if(/frame .*showing error page/i.test(error.message))
        throw Error(name+'网页加载失败，请检查网络后重试')
      throw error
    }
  })
}

// A timed-out save can have succeeded. Only a unique draft link followed by
// complete editor readback can recover that result. Never click a list row.
async function locate(message,{prepare=false,beforeRetry=false}={}){
  const {platform}=message
  const {name}=channels[platform]
  const list=mediaManagement(platform)
  return visit(message,list,true,async({call,tab})=>{
    let clearReads=0,seen=false
    for(let i=0;i<32;i++){
      await pause(500)
      const result=await call('find')
      if(result.url||result.unresolved)seen=true
      // Only an explicit retry can proceed past a loaded, stable list.
      // A malformed, hidden or briefly visible match is not a negative result.
      clearReads=result.listed&&!seen?clearReads+1:0
      if(beforeRetry&&clearReads>=6){
        const current=await chrome.tabs.get(tab.id)
        if(!current.pendingUrl&&current.url===list)return null
      }
      if(result.unresolved)continue
      const match=parseLink(platform,result.url)
      if(match){
        if(!prepare)return {id:match.id}
        const prepared=await call('prepare',{html:message.html})
        if(prepared?.body)return {id:match.id,digest:await proof(message.title,prepared.body)}
      }
    }
    if(beforeRetry&&!seen)throw Error(name+'未能读取内容管理列表，请核对草稿箱')
    throw Error(name+'未找到唯一的草稿编辑地址，请核对草稿箱')
  })
}

async function verify(message,id,digest,mediaDigest){
  const {platform,title,excerpt}=message
  const url=mediaEditor(platform,id)
  if(!url||!digest)throw Error('缺少草稿编号或原文校验记录，请核对草稿箱')
  return visit(message,url,true,async({tab,call,until})=>{
    // Editors can hydrate text before inserting the pictures. Require two
    // consecutive complete snapshots of this exact draft in one bounded wait.
    let matched=false,detail='编辑器未就绪'
    for(let i=0;i<60;i++){
      const draft=await call('inspect')
      const sameBody=!draft.waiting&&!!draft.body&&await proof(title,draft.body)===digest
      const complete=sameBody&&(!mediaDigest||draft.references&&await referenceProof(digest,draft.references)===mediaDigest)
      if(complete&&matched){
        if(platform==='sohu')await verifyDraftAccount(platform,message.taskId,async()=>(await until('account')).account)
        const metadata=await checkExcerpt(tab,url,title,excerpt)
        const current=await chrome.tabs.get(tab.id)
        if(current.pendingUrl||parseLink(platform,current.url)?.id!==id)throw Error(channels[platform].name+'核对中已切换稿件，请核对草稿箱')
        return {url,...metadata}
      }
      detail=draft.waiting?draft.detail||'编辑器未就绪':
        sameBody&&!complete?'重开后的配图顺序或链接不符':
        complete||matched?'草稿内容仍在变化':'重开后的正文或图片位置不符'
      matched=complete
      await pause(complete?600:500)
    }
    throw Error(channels[platform].name+detail)
  })
}

export async function openMediaDraft(platform,expected,windowId,title,excerpt,review){
  return visit({platform,title},expected.url,true,async({tab,reveal,until})=>{
    await until('inspect')
    await reveal(windowId)
    return onEditorOpen(await chrome.tabs.get(tab.id),expected.url,title,excerpt,platform,review)
  })
}

export async function mediaDraft(message,report,checkpoint){
  const {title,html,images=[],word,taskId,platform,verifyOnly,excerpt}=message
  const {writer,name}=channels[platform]
  const sohu=platform==='sohu'
  let {receiptId:id,bodyDigest:digest,mediaDigest}=message
  if(!title?.trim()||!id&&!html?.trim())throw Error('请填写标题和正文')
  let attempted=false,fromList=false,cache
  try{
    if(!id){
      const beforeRetry=message.checkBeforeRetry===true&&message.confirmedNoDraft===true&&!verifyOnly
      report(32,verifyOnly||beforeRetry?'查找已保存的草稿':'连接'+name)
      if(verifyOnly||beforeRetry){
        fromList=true
        const found=await locate(message,{prepare:true,beforeRetry})
        if(found){
          id=found.id
          digest=found.digest
        }else fromList=false
      }
      let pictureOrder
      if(sohu&&!id&&!verifyOnly){
        const plan=articlePicturePlan(name,{html,images})
        if(message.cover&&!plan.inBody(message.cover))throw Error('搜狐号正文缺少封面图片，请重新选择封面')
        pictureOrder=plan.order
      }
      if(!id&&!verifyOnly)await visit(message,writer,false,async({tab,until,transferImages})=>{
        const pictures=[]
        let account,upload
        if(sohu){
          account=(await until('account')).account
          cache=await uploadCache(platform,taskId,account)
          upload=checkedArticleUploads(cache,name,images.length,(asset,url)=>asset.fileId||url.pathname)
          const transfer=transferImages(account,images.length,report)
          for(const [index,image] of images.entries()){
            report(38+Math.floor(index*42/images.length),'上传第 '+(index+1)+'/'+images.length+' 张图片')
            const source=await imageData(image.source,{portable:true,maxBytes:5*1024*1024})
            const {url}=await upload(source,index+1,()=>transfer(index,()=>until('upload',{source,index:index+1,account})))
            pictures.push([image.marker,url])
          }
        }else{
          await until('ready')
          if(!word?.startsWith('UEsDB')||word.length>48*1024*1024)throw Error('缺少有效的网易号图文文档')
          await pause(1400)
        }
        const prepared=await until('prepare',{html,pictures,pictureOrder})
        if(!prepared.body)throw Error('文章正文为空')
        digest=await proof(title,prepared.body)
        if(sohu){
          mediaDigest=await referenceProof(digest,prepared.references)
          upload.assertFresh()
          await checkpoint.beforeSave?.(mediaDigest)
          report(85,'保存搜狐号草稿')
          attempted=true
          id=(await until('save',{html:prepared.html,excerpt,account})).id
        }else{
          report(46,'导入网易号图文')
          await until('import',{word})
          attempted=true
          report(60,'等待网易号处理图片并核对正文')
          const {references}=await until('finish',{body:prepared.body,links:prepared.references.links,excerpt},120)
          mediaDigest=await referenceProof(digest,references)
          await checkpoint.beforeSave?.(mediaDigest)
          await pause(750)
          report(82,'保存网易号草稿')
          const stored=await until('store',{body:prepared.body,references},18)
          if(stored.lost)report(88,'保存回执中断，正在只读查找网易号草稿')
          // Some versions stay on the blank route after Save.
          for(let i=0;i<16&&!id;i++){
            await pause(500)
            id=parseLink(platform,(await chrome.tabs.get(tab.id)).url)?.id
          }
          if(!id){
            fromList=true
            id=(await locate(message)).id
          }
        }
        // An ID returned by the writer belongs to this save. A list match
        // could still be an older draft while the new one is being indexed.
        if(id&&!fromList)await checkpoint(id,undefined,digest)
      })
    }
    report(93,'重开并核对'+name+'草稿')
    const result=await verify(message,id,digest,mediaDigest)
    if(fromList)await checkpoint(id,undefined,digest)
    await cache?.clear()
    return result
  }catch(error){
    // A login redirect during lookup must not turn an unconfirmed write
    // into a new delivery after login. With an ID the worker pins the retry.
    if(/^请登录/.test(error.message)&&(!id||fromList)&&(attempted||verifyOnly||fromList))
      throw Error(name+'未确认保存，请登录后核对草稿箱')
    if(/^请登录/.test(error.message))throw error
    if((attempted||id||verifyOnly||fromList)&&!/核对.*草稿箱/.test(error.message)&&!/^搜狐号未接受草稿|^搜狐号账号已变化/.test(error.message)){
      const detail=/^(搜狐号|网易号|重开后|草稿内容|当前账号已切换)/.test(error.message)?'。'+error.message:''
      throw Error(name+'未确认保存，请核对草稿箱'+detail)
    }
    throw error
  }
}
