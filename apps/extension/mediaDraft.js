import {draftDocumentReady,editTab,withDraftTab} from './draftTabs.js'
import {draftLink,mediaEditor,sohuWriter,neteaseWriter} from './draftLinks.mjs'
import {mediaPage} from './mediaPage.js'
import {imageData} from './imageData.js'
import {imageDigest,uploadCache} from './uploadCache.js'
import {checkExcerpt,onEditorOpen} from './draftExcerpt.js'

const channels={
  sohu:{name:'搜狐号',writer:sohuWriter,list:'https://mp.sohu.com/mpfe/v4/contentManagement/news'},
  netease:{name:'网易号',writer:neteaseWriter,list:'https://mp.163.com/subscribe_v4/index.html#/content-manage'}
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const proof=(title,body)=>imageDigest(JSON.stringify([title.trim(),body]))
function parseLink(platform,url){
  try{return draftLink(platform,url)}catch{return undefined}
}

function visit(message,url,read,work){
  const {platform,title}=message
  const {name,writer}=channels[platform]
  const origin=new URL(writer).origin
  const expected=parseLink(platform,url)
  return withDraftTab(url,async(tab,reveal)=>{
    async function call(action,fields={}){
      const current=await chrome.tabs.get(tab.id)
      if(current.pendingUrl||current.url==='about:blank'||!current.url&&current.status!=='complete')return {waiting:true}
      if(!current.url?.startsWith(origin+'/'))throw Error('请登录'+name+'后继续分发')
      if(!await draftDocumentReady(tab.id,current,origin))return {waiting:true,detail:'写作页尚未载入'}
      const redirected=expected&&parseLink(platform,current.url)?.id!==expected.id
      if(redirected&&!(platform==='sohu'&&new URL(current.url).pathname==='/')&&
        !/login|passport|signin/i.test(current.url))return {waiting:true,detail:'未返回原编辑页'}
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:mediaPage,
        args:[redirected?'guest':action,{platform,writer,title,read,href:current.url,...fields}]}).catch(error=>{
          if(action==='import')throw Error('网易号图文导入回执中断，请核对草稿箱')
          throw error
        })
      const value=frame?.result
      if(!value&&action==='import')throw Error('网易号图文导入回执中断，请核对草稿箱')
      if(!value||value.error)throw Error(value?.error||name+'编辑器没有响应')
      return value
    }
    async function until(action,fields,tries=60){
      let last,redirected=false
      for(let i=0;i<tries;i++){
        let result
        try{result=await call(action,fields)}
        catch(error){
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
    try{return await work({tab,reveal,call,until})}
    catch(error){
      if(/frame .*showing error page/i.test(error.message))
        throw Error(name+'网页加载失败，请检查网络后重试')
      throw error
    }
  })
}

// A timed-out save can have succeeded. Only a unique draft link followed by
// complete editor readback can recover that result. Never click a list row.
async function locate(message,prepare=false){
  const {platform}=message
  const {list,name}=channels[platform]
  return visit(message,list,true,async({call})=>{
    for(let i=0;i<32;i++){
      await pause(500)
      const result=await call('find')
      const match=parseLink(platform,result.url)
      if(match){
        if(!prepare)return {id:match.id}
        const prepared=await call('prepare',{html:message.html})
        if(prepared?.body)return {id:match.id,digest:await proof(message.title,prepared.body)}
      }
    }
    throw Error(name+'未找到唯一的草稿编辑地址，请核对草稿箱')
  })
}

async function verify(message,id,digest){
  const {platform,title,excerpt}=message
  const url=mediaEditor(platform,id)
  if(!url||!digest)throw Error('缺少草稿编号或原文校验记录，请核对草稿箱')
  return visit(message,url,true,async({tab,until,call})=>{
    const draft=await until('inspect')
    if(await proof(title,draft.body)!==digest)throw Error('重开后的正文或图片位置不符')
    await pause(600)
    const settled=await call('inspect')
    if(settled.body!==draft.body)throw Error('草稿内容仍在变化')
    return {url,...await checkExcerpt(tab,url,title,excerpt)}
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
  let {receiptId:id,bodyDigest:digest}=message
  if(!title?.trim()||!id&&!html?.trim())throw Error('请填写标题和正文')
  let attempted=false,cache
  try{
    if(!id){
      report(32,verifyOnly?'查找已保存的草稿':'连接'+name)
      if(verifyOnly){
        const found=await locate(message,true)
        id=found.id
        digest=found.digest
      }else await visit(message,writer,false,async({tab,until})=>{
        const pictures=[]
        let account
        if(sohu){
          account=(await until('account')).account
          cache=await uploadCache(platform,taskId,account)
          for(const [index,image] of images.entries()){
            if(!image.marker||!html.includes(image.marker))throw Error('搜狐号未找到配图位置')
            report(38+Math.floor(index*42/images.length),'上传第 '+(index+1)+'/'+images.length+' 张图片')
            const source=await imageData(image.source,{portable:true,maxBytes:5*1024*1024})
            const {url}=await cache.use(source,()=>until('upload',{source,index:index+1,account}))
            pictures.push([image.marker,url])
          }
        }else{
          await until('ready')
          if(!word?.startsWith('UEsDB')||word.length>48*1024*1024)throw Error('缺少有效的网易号图文文档')
          await pause(1400)
        }
        const prepared=await until('prepare',{html,pictures})
        if(!prepared.body)throw Error('文章正文为空')
        digest=await proof(title,prepared.body)
        if(sohu){
          report(85,'保存搜狐号草稿')
          attempted=true
          id=(await until('save',{html:prepared.html,excerpt,account})).id
        }else{
          report(46,'导入网易号图文')
          await until('import',{word})
          attempted=true
          report(60,'等待网易号处理图片并核对正文')
          await until('finish',{body:prepared.body,excerpt},120)
          await pause(750)
          report(82,'保存网易号草稿')
          await until('store',{body:prepared.body},18)
          // Some versions stay on the blank route after Save.
          for(let i=0;i<16&&!id;i++){
            await pause(500)
            id=parseLink(platform,(await chrome.tabs.get(tab.id)).url)?.id
          }
          if(!id)id=(await locate(message)).id
        }
        if(id)await checkpoint(id,undefined,digest)
      })
    }
    report(93,'重开并核对'+name+'草稿')
    const result=await verify(message,id,digest)
    if(verifyOnly&&!message.receiptId)await checkpoint(id,undefined,digest)
    await cache?.clear()
    return result
  }catch(error){
    if(/^请登录/.test(error.message))throw error
    if((attempted||id||verifyOnly)&&!/核对.*草稿箱/.test(error.message)&&!/^搜狐号未接受草稿|^搜狐号账号已变化/.test(error.message)){
      const detail=/^(搜狐号|网易号|重开后|草稿内容)/.test(error.message)?'。'+error.message:''
      throw Error(name+'未确认保存，请核对草稿箱'+detail)
    }
    throw error
  }
}
