import {withDraftTab} from './draftTabs.js'

// ImageX regenerates thumbnail variants and signed query strings. The object
// key in the path, not its temporary credentials, identifies an uploaded image.
export function juejinBody(body,legacy=false){
  const keys=new Map()
  function slot(key){
    if(!keys.has(key))keys.set(key,keys.size)
    return 'linkgo-image:'+keys.get(key)
  }
  let text=body.replace(/\r\n?/g,'\n').replace(/\n$/,'')
  if(legacy)text=text.replace(/linkgoasset[a-f0-9]{32}/g,slot)
  return text.replace(/https:\/\/p\d+-[\w-]+\.(?:juejin\.cn|byteimg\.com)\/tos-cn-i-73owjymdk6\/([\w-]+)(?:~[^\s?)]*)?(?:\?[^\s)]*)?/g,
    (_,key)=>legacy?slot(key):'juejin-image:'+key)
}

async function fingerprint(markdown){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(markdown.replace(/\r\n?/g,'\n')))
  return Array.from(new Uint8Array(digest)).join(',')
}

async function editorBody(tabId,id,title){
  const [check]=await chrome.scripting.executeScript({target:{tabId},world:'MAIN',args:[title,id],func:(t,draft)=>{
    if(location.origin!=='https://juejin.cn'||location.pathname.replace(/\/$/,'')!=='/editor/drafts/'+draft)return null
    if(document.querySelector('input.title-input')?.value!==t)return null
    return document.querySelector('.CodeMirror')?.CodeMirror?.getValue()||null
  }})
  return check?.result
}

// Recover a dropped create response without submitting again. A matching
// title alone is insufficient: older drafts can have exactly the same title.
export async function recoverJuejin(key,saved,title,markdown,images,report){
  report(92,'核对已打开的掘金草稿')
  let expected=saved?.expected
  if(!expected&&saved?.uploaded){
    // Older checkpoints stored the ImageX keys before submitting the body.
    let rebuilt=markdown
    for(const {marker,digest} of images){
      if(!rebuilt.includes(marker))continue
      const uri=saved.uploaded[digest]
      if(!uri?.startsWith('tos-cn-i-73owjymdk6/'))return
      rebuilt=rebuilt.replaceAll(marker,()=>('juejin-image:'+uri.split('/').pop()))
    }
    expected=await fingerprint(juejinBody(rebuilt))
  }
  if(!expected)return
  const candidates=new Set()
  const tabs=await chrome.tabs.query({url:'https://juejin.cn/editor/drafts/*'})
  for(const tab of tabs){
    const id=tab.url?.match(/^https:\/\/juejin\.cn\/editor\/drafts\/([1-9]\d*)\/?(?:[?#]|$)/)?.[1]
    if(!id||tab.pendingUrl||tab.discarded)continue
    const actual=await editorBody(tab.id,id,title).catch(()=>null)
    if(actual&&await fingerprint(juejinBody(actual))===expected)candidates.add(id)
  }
  if(!candidates.size){
    const id=await findCreatorDraft(title,expected)
    if(id)candidates.add(id)
  }
  if(candidates.size!==1)return
  const [id]=candidates
  const receipt={id,expected,version:2}
  await chrome.storage.local.set({[key]:receipt})
  // Read a clean copy, not just the potentially edited open document.
  return checkJuejin(receipt,title,markdown,report)
}

export async function checkJuejin({id,expected,version},title,markdown,report){
  if(!/^[1-9]\d+$/.test(id))throw new Error('掘金草稿编号无效，请核对草稿箱')
  report(96,'重开并核对掘金草稿')
  const url='https://juejin.cn/editor/drafts/'+id
  return withDraftTab(url,async tab=>{
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,500))
      const page=await chrome.tabs.get(tab.id)
      if(!page.url||page.pendingUrl||page.url.split(/[?#]/)[0].replace(/\/$/,'')!==url)continue
      const actual=await editorBody(tab.id,id,title)
      if(!actual)continue
      if(await fingerprint(version===2?juejinBody(actual):actual)===expected)return url
      // Receipts predating stable object fingerprints only have a signed-body
      // hash. Match the exact draft ID, title, text, and every image position.
      if(!version&&juejinBody(actual,true)===juejinBody(markdown,true))return url
    }
    throw new Error('掘金已返回草稿编号，尚未确认完整正文，请核对草稿箱')
  })
}

// Recent draft cards are not always links. Inspect only matching cards
// in a fresh creator tab. Neither a name nor a position proves identity.
async function findCreatorDraft(title,expected){
  const list='https://juejin.cn/creator/content/article/drafts'
  return withDraftTab(list,async tab=>{
    for(let i=0;i<20;i++){
      await new Promise(resolve=>setTimeout(resolve,600))
      const current=await chrome.tabs.get(tab.id)
      if(current.pendingUrl||current.url?.split(/[?#]/)[0]!==list)continue
      const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',args:[title],func:t=>{
        if(location.pathname!=='/creator/content/article/drafts')return []
        const ids=new Set()
        for(const node of document.querySelectorAll('a,span,div,p,h3,h4')){
          if(node.children.length||node.textContent.trim()!==t)continue
          const href=node.closest('a')?.href
          const link=href?.match(/^https:\/\/juejin\.cn\/editor\/drafts\/([1-9]\d+)\/?(?:[?#]|$)/)
          if(link)ids.add(link[1])
          for(let el=node,depth=0;el&&depth<5;el=el.parentElement,depth++){
            const props=el.__vue__?.$props || el.__vueParentComponent?.props
            const item=props?.draft||props?.item||props?.data
            if(item?.title===t && typeof item.id==='string' && /^[1-9]\d+$/.test(item.id))ids.add(item.id)
          }
        }
        return [...ids]
      }})
      if(!Array.isArray(frame?.result)||frame.result.length>1)return
      if(!frame.result.length)continue
      const id=frame.result[0]
      if(!/^[1-9]\d+$/.test(id))return
      const match=await checkJuejin({id,expected,version:2},title,'',()=>{}).catch(()=>null)
      return match?id:undefined
    }
  }).catch(()=>undefined)
}

// Create in the author's own creator session. The response supplies the ID
// even when the site's editor would navigate away during autosave.
export async function createInCreator(body){
  if(location.origin!=='https://juejin.cn'||!location.pathname.startsWith('/creator/'))return {error:'请登录掘金'}
  try{
    const res=await fetch('https://api.juejin.cn/content_api/v1/article_draft/create',{
      method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(45000)
    })
    if(!res.ok)return {error:'掘金保存请求失败（HTTP '+res.status+'），请核对草稿箱'}
    const raw=await res.text()
    const result=JSON.parse(raw.replace(/("(?:id|draft_id)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'))
    if(!Number.isInteger(result.err_no))return {error:'未确认掘金草稿编号，请核对草稿箱'}
    if(result.err_no!==0)return {rejected:true,error:'掘金拒绝保存草稿（'+result.err_no+'）：'+String(result.err_msg||'').slice(0,100)}
    return {id:result.data?.id??result.data?.draft_id}
  }catch(error){return {error:'掘金保存回执中断（'+error.name+'），请核对草稿箱'}}
}

export async function saveJuejin({key,title,markdown,coverUrl,excerpt,checkpoint},report){
  report(85,'保存掘金草稿')
  const expected=await fingerprint(juejinBody(markdown))
  const body=JSON.stringify({title,mark_content:markdown,edit_type:10,html_content:'deprecated',brief_content:excerpt||'',
    cover_image:coverUrl,category_id:'0',tag_ids:[],link_url:''})
  let submitted=false
  const data=await withDraftTab('https://juejin.cn/creator/content/article/drafts',async tab=>{
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,350))
      const page=await chrome.tabs.get(tab.id)
      if(!page.url||page.pendingUrl||page.status!=='complete'||page.url==='about:blank')continue
      if(!page.url.startsWith('https://juejin.cn/creator/'))throw new Error('请登录掘金')
      await chrome.storage.local.set({[key]:{...checkpoint,expected,version:2}})
      submitted=true
      report(89,'等待掘金草稿编号')
      // A suspended tab can also suspend its AbortSignal timeout. Bound the
      // extension-side wait independently, and checkpoint before tab cleanup.
      let timer
      try{
        const [frame]=await Promise.race([
          chrome.scripting.executeScript({target:{tabId:tab.id},world:'ISOLATED',func:createInCreator,args:[body]}).catch(()=>[]),
          new Promise(resolve=>{timer=setTimeout(()=>resolve([]),50000)})
        ])
        if(frame?.result?.error){
          // Only a definite rejection can release the pending write. Timeouts
          // keep the expected content hash and must go through readback first.
          if(frame.result.rejected){
            await chrome.storage.local.set({[key]:checkpoint||{}})
            submitted=false
          }
          throw new Error(frame.result.error)
        }
        const id=String(frame?.result?.id??'')
        if(!/^[1-9]\d+$/.test(id))throw new Error('未确认掘金草稿编号，请核对草稿箱')
        const receipt={id,expected,version:2}
        await chrome.storage.local.set({[key]:receipt}).catch(()=>{throw new Error('掘金回执暂时不可用，请核对草稿箱')})
        return receipt
      }finally{clearTimeout(timer)}
    }
    throw new Error('掘金创作中心未就绪')
  }).catch(async error=>{
    if(!submitted||!error.message.includes('核对草稿箱'))throw error
    report(93,'核对掘金最近草稿')
    const id=await findCreatorDraft(title,expected)
    if(!id)throw error
    const receipt={id,expected,version:2}
    await chrome.storage.local.set({[key]:receipt})
    return receipt
  })
  return checkJuejin(data,title,markdown,report)
}
