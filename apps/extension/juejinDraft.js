import {imageXBody} from './imageX.js'
import {draftScript,pageDeadline,withDraftTab} from './draftTabs.js'
import {checkExcerpt,prepareExcerpt} from './draftExcerpt.js'

// Juejin treats a line beginning with $$ as a block opener. When a
// multiline expression ends in "...$$" the rest of the article can become
// one KaTeX error. Separate both delimiters, leaving the TeX itself alone.
export function juejinMath(source,compact=false){
  if(!source.includes('$$'))return source
  const lines=source.split('\n')
  let fence,raw,start=-1
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    if(fence){
      if(fence.test(line))fence=null
      continue
    }
    if(raw){
      if(raw.test(line))raw=null
      continue
    }
    const code=line.match(/^ {0,3}([\x60]{3,}|~{3,})/)
    if(code){
      start=-1
      fence=new RegExp('^ {0,3}'+code[1][0]+'{'+code[1].length+',}\\s*$')
      continue
    }
    const html=line.match(/^ {0,3}<(pre|code|script|style|textarea)\b/i)
    if(html){
      start=-1
      const end=new RegExp('</'+html[1]+'>','i')
      if(!end.test(line))raw=end
      continue
    }
    if(/^ {0,3}#{1,6}\s/.test(line))start=-1
    const open=line.match(/^( {0,3})\$\$(.*)$/)
    if(start!==-1&&/(?<!\\)\$\$\s*$/.test(line)&&(!open||!open[2].trim())){
      const indent=lines[start].match(/^ */)[0]
      const first=lines[start].slice(indent.length+2)
      const last=line.replace(/\$\$\s*$/,'')
      const delimiter=indent+'$$'
      if(compact){
        if(!first.trim()&&!last.trim()&&i>start+2){
          lines[start]=delimiter+lines[start+1]
          lines[start+1]=null
          lines[i]=lines[i-1]+'$$'
          lines[i-1]=null
        }
      }else{
        if(first.trim())lines[start]=delimiter+'\n'+indent+first
        if(last.trim())lines[i]=last+'\n'+delimiter
      }
      start=-1
    }else if(open)start=open[2].includes('$$')?-1:i
  }
  return lines.filter(line=>line!==null).join('\n')
}

// ImageX regenerates thumbnail variants and signed query strings. The object
// key in the path, not its temporary credentials, identifies an uploaded image.
export function juejinBody(body,legacy=false){
  return imageXBody(body,'juejin',legacy)
}

async function fingerprint(markdown){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(markdown.replace(/\r\n?/g,'\n')))
  return Array.from(new Uint8Array(digest)).join(',')
}

// The publish panel generates a body preview when the saved brief is empty.
// Check the draft behind the header before that panel opens, without editing it.
export function readJuejinEditor(title,id,excerpt){
  if(location.origin!=='https://juejin.cn'||location.pathname.replace(/\/$/,'')!=='/editor/drafts/'+id)return null
  const input=document.querySelector('input.title-input')
  if(input?.value!==title)return null
  const markdown=document.querySelector('.CodeMirror')?.CodeMirror?.getValue()||null
  if(!markdown||!excerpt)return markdown
  const post=input.closest('header.editor-header')?.__vue__?.post
  if(!post||String(post.id)!==id||post.title!==title)return markdown
  const normalize=s=>String(s??'').trim().replace(/\s+/g,' ')
  return {markdown,excerptMatches:normalize(post.brief_content)===normalize(excerpt)}
}

async function editorBody(tabId,id,title,excerpt=''){
  const [check]=await draftScript({target:{tabId},world:'MAIN',args:[title,id,excerpt],func:readJuejinEditor},
    8000,'掘金原稿页未响应，请核对草稿箱')
  return check?.result
}

// Recover a dropped create response without submitting again. A matching
// title alone is insufficient: older drafts can have exactly the same title.
export async function recoverJuejin(key,saved,title,markdown,images,report,recordId,review){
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
    const id=await findCreatorDraft(title,expected,true)
    if(id)candidates.add(id)
  }
  if(candidates.size>1)throw Error('未确认掘金草稿编号，多篇草稿内容一致，请核对草稿箱')
  if(!candidates.size)return
  const [id]=candidates
  const receipt=await recordDraft(key,id,expected,recordId,saved?.firstImage)
  // Read a clean copy, not just the potentially edited open document.
  return checkJuejin(receipt,title,markdown,report,review)
}

export async function checkJuejin({id,expected,version},title,markdown,report,{candidate=false,excerpt,onMismatch}={}){
  if(!/^[1-9]\d*$/.test(id))throw new Error('掘金草稿编号无效，请核对草稿箱')
  report(96,'重开并核对掘金草稿')
  const url='https://juejin.cn/editor/drafts/'+id
  return withDraftTab(url,async tab=>{
    for(let i=0;i<(candidate?24:100);i++){
      await new Promise(resolve=>setTimeout(resolve,500))
      const page=await chrome.tabs.get(tab.id)
      if(!page.url||page.pendingUrl)continue
      const address=page.url.split(/[?#]/)[0].replace(/\/$/,'')
      if(address!==url){
        if(page.status==='complete'&&address==='https://juejin.cn/login')throw Error('请登录掘金后核对原稿')
        if(page.status==='complete'&&/^https:\/\/juejin\.cn\/editor\/drafts\/[1-9]\d*$/.test(address))
          throw Error('掘金草稿编号不一致，已停止核对')
        continue
      }
      const snapshot=await editorBody(tab.id,id,title,excerpt)
      const actual=snapshot?.markdown??snapshot
      if(!actual)continue
      const body=version===2?juejinBody(actual):actual
      let matches=await fingerprint(body)===expected
      // Older receipts predate the delimiter fix. Permit only the two
      // added line breaks on an already identified draft.
      if(!matches&&version===2&&body.includes('$$')){
        const compact=juejinMath(body,true)
        if(compact!==body)matches=await fingerprint(compact)===expected
      }
      // Receipts predating stable object fingerprints only have a signed-body
      // hash. Match the exact draft ID, title, text, and every image position.
      if(matches||!version&&juejinBody(actual,true)===juejinBody(markdown,true)){
        const current=await chrome.tabs.get(tab.id)
        if(!current.pendingUrl&&current.url?.split(/[?#]/)[0].replace(/\/$/,'')===url){
          if(onMismatch&&excerpt){
            const mismatch=typeof snapshot.excerptMatches==='boolean'?!snapshot.excerptMatches:
              (await checkExcerpt(tab,current.url,title,excerpt,true)).excerptMismatch
            if(mismatch)onMismatch()
          }
          return url
        }
      }else if(candidate&&page.status==='complete'&&i>=6)return null
    }
    throw new Error('掘金已返回草稿编号，尚未确认完整正文，请核对草稿箱')
  })
}

// Recent draft cards are not always links. Inspect only matching cards
// in a fresh creator tab. Neither a name nor a position proves identity.
async function findCreatorDraft(title,expected,recovering=false){
  const list='https://juejin.cn/creator/content/article/drafts'
  const unreadable='未确认掘金草稿编号，草稿列表尚未加载，请核对草稿箱'
  const ids=await withDraftTab(list,async tab=>{
    let ready=false
    for(let i=0;i<20;i++){
      await new Promise(resolve=>setTimeout(resolve,600))
      const current=await chrome.tabs.get(tab.id)
      if(!current.pendingUrl&&/^https:\/\/juejin\.cn\/login(?:[/?#]|$)/.test(current.url))
        throw Error('请登录掘金后核对草稿箱')
      ready=false
      if(current.pendingUrl||current.url?.split(/[?#]/)[0].replace(/\/$/,'')!==list)continue
      const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',args:[title],func:t=>{
        if(location.origin!=='https://juejin.cn'||location.pathname.replace(/\/$/,'')!=='/creator/content/article/drafts')return null
        const ids=new Set()
        let listed=false,unresolved=false
        for(const node of document.querySelectorAll('a,span,div,p,h3,h4')){
          const text=node.textContent.trim()
          const matched=text===t
          // Search highlighting and emoji can split one title across spans.
          // Skip wrappers when the complete title is in a single child.
          if(node.children.length&&(!matched||[...node.children].some(child=>child.textContent.trim()===t)))continue
          if(!matched&&(listed||!text))continue
          const href=node.closest('a')?.href
          const link=href?.match(/^https:\/\/juejin\.cn\/editor\/drafts\/([1-9]\d*)\/?(?:[?#]|$)/)
          let resolved=!!link
          if(link&&matched)ids.add(link[1])
          for(let el=node,depth=0;el&&depth<5;el=el.parentElement,depth++){
            const props=el.__vue__?.$props || el.__vueParentComponent?.props
            const item=props?.draft||props?.item||props?.data
            const raw=item?.draft_id??item?.id
            const id=Number.isSafeInteger(raw)?String(raw):raw
            if(item?.title===text&&typeof id==='string'&&/^[1-9]\d*$/.test(id)){
              resolved=true
              if(matched)ids.add(id)
            }
          }
          if(resolved)listed=true
          else if(matched)unresolved=true
        }
        // A matching card without a usable ID is not an empty draft box.
        if(unresolved)return null
        if(listed||/暂无草稿|还没有草稿/.test(document.body?.innerText||''))return [...ids]
        return null
      }},8000,unreadable)
      if(!Array.isArray(frame?.result))continue
      ready=true
      if(frame.result.length)return [...new Set(frame.result)]
    }
    if(!ready)throw Error(unreadable)
    return []
  }).catch(error=>{
    // Preserve the original transport error when looking up immediately
    // after submission. During recovery a failed read must block another POST.
    if(recovering)throw Error(error.message.startsWith('请登录掘金')?error.message:unreadable)
  })
  if(!ids?.length)return
  const uncertain='未确认掘金草稿编号，同名草稿尚未核实，请核对草稿箱'
  if(ids.length>4||ids.some(id=>typeof id!=='string'||!/^[1-9]\d*$/.test(id)))throw Error(uncertain)
  let found
  for(const id of ids){
    const match=await checkJuejin({id,expected,version:2},title,'',()=>{},{candidate:true})
      .catch(()=>{throw Error(uncertain)})
    if(!match)continue
    if(found)throw Error('未确认掘金草稿编号，多篇草稿内容一致，请核对草稿箱')
    found=id
  }
  return found
}

// An HTTP 200 can contain an old profile, upload slot or draft ID alongside
// a gateway error. Inspect status fields on the envelope and the returned
// record, never article content, titles, summaries or user profile text.
export function juejinIssue(result){
  if(!result||typeof result!=='object'||Array.isArray(result))return {state:'unknown'}
  const rows=[result,result.data,result.data?.token].filter(row=>row&&typeof row==='object'&&!Array.isArray(row))
  const codes=rows.flatMap(row=>[row.err_no,row.errno,row.code,row.Code,row.errorCode,row.error_code,row.statusCode,row.status_code])
    .filter(value=>typeof value==='number'||typeof value==='string').map(Number).filter(Number.isSafeInteger)
  const hint=[result.err_msg,result.message,result.Message,result.errorMsg,result.status_msg,result.msg,result.errmsg,result.error]
    .filter(value=>typeof value==='string').join(' ')
  if(codes.some(n=>[403,429,451].includes(n))||
    /安全验证|访问受限|人机验证|请求已被拦截|(?:请求|操作|访问)(?:过于)?频繁|验证码错误|captcha|too many requests|access denied/i.test(hint))
    return {state:'blocked'}
  const gateway=codes.find(n=>n>=500&&n<600)
  if(gateway)return {state:'unknown',gateway}
  if(/请稍后再试/.test(hint))return {state:'blocked'}
  if(/(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(hint))return {state:'expired'}
  if(codes.includes(401)||/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(hint))return {state:'out'}
  const present=v=>v&&v!=='0'&&(typeof v!=='object'||Object.keys(v).length)
  if(codes.some(n=>n>=400)||rows.some(row=>
    [row.success,row.ok].some(v=>[false,0,'0','false'].includes(v))||
    [row.error,row.errors].some(present)||row.err_no!==undefined&&![0,'0'].includes(row.err_no)||
    [row.errno,row.errorCode,row.error_code].some(n=>n!=null&&!['',0,'0'].includes(n))))return {state:'unknown'}
}

// Run in the extension worker, just like the account and image requests.
// A cross-origin fetch injected in a creator tab can lose its response
// when the tab navigates or its page request fails. Never retry this POST.
export async function createJuejinDraft(body){
  const uncertain={error:'未确认掘金草稿编号，请核对草稿箱'}
  const deferred={...uncertain,deferReview:true}
  try{
    const res=await fetch('https://api.juejin.cn/content_api/v1/article_draft/create',{
      method:'POST',credentials:'include',redirect:'error',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(25000)
    })
    if(res.headers.has('retry-after')||[429,451].includes(res.status))return deferred
    if(res.redirected||res.headers.has('content-range'))return uncertain
    if(![200,201,403].includes(res.status))return {error:'掘金保存请求失败（HTTP '+res.status+'），请核对草稿箱'}
    const raw=await res.text()
    // Only an unambiguous transport refusal may switch writers. A truncated
    // JSON response or a permission page must never authorize another save.
    if(res.status===403&&/^(?:403\s+)?(?:forbidden)?$/i.test(raw.trim()))return {useEditor:true}
    const result=JSON.parse(raw.replace(/("(?:id|draft_id)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'))
    const ids=[result?.data?.id,result?.data?.draft_id].filter(value=>value!=null)
    const issue=juejinIssue(result)
    // Neither adopt the conflicting ID nor clear the pre-submit proof.
    // Even an ID-less gateway error may follow a successful write.
    if(issue?.gateway||issue&&ids.length||issue?.state==='blocked'&&result.err_no!==403)return deferred
    if(ids.length&&(res.status===403||result.err_no!==0))return uncertain
    if(res.status===403){
      if(!Number.isInteger(result?.err_no)||!result.err_no)return uncertain
      const detail=String(result.err_msg||result.err_no).slice(0,100)
      return {rejected:true,error:/登录|login/i.test(detail)?'请登录掘金后继续分发':'掘金拒绝保存草稿：'+detail}
    }
    if(!Number.isInteger(result?.err_no))return uncertain
    if(result.err_no!==0)return {rejected:true,error:'掘金拒绝保存草稿（'+result.err_no+'）：'+String(result.err_msg||'').slice(0,100)}
    if(!ids.length||!ids.every(id=>typeof id==='string'&&/^[1-9]\d{0,24}$/.test(id)&&id===ids[0]))return uncertain
    return {id:ids[0]}
  }catch(error){
    const cause=error.name==='TimeoutError'?'请求超时':error.name==='SyntaxError'?'返回格式异常':'网络中断'
    return {error:'掘金保存回执中断（'+cause+'），请核对草稿箱'}
  }
}

async function recordDraft(key,id,expected,recordId,firstImage){
  const receipt={id,expected,version:2,...(firstImage?{firstImage:true}:{})}
  await recordId?.(id)
  try{await chrome.storage.local.set({[key]:receipt})}
  catch{
    // The job checkpoint has its own session backup. Without it the
    // caller still needs to know that the draft may already exist.
    if(!recordId)throw Error('掘金回执暂时不可用，请核对草稿箱')
  }
  return receipt
}

// Only the new, empty Markdown writer created by this attempt is writable.
// Never click a publish control or reuse a tab restored from a prior session.
export function fillJuejinEditor(title,markdown,excerpt){
  if(location.origin!=='https://juejin.cn'||location.pathname!=='/editor/drafts/new')return {blocked:true}
  const input=document.querySelector('input.title-input')
  const cm=document.querySelector('.CodeMirror')?.CodeMirror
  if(!input||!cm?.setValue||!cm.getValue||input.disabled||input.readOnly||cm.getOption?.('readOnly'))return {waiting:true}
  if(input.value||cm.getValue())return {blocked:true}
  if(input.maxLength>0&&title.length>input.maxLength)return {tooLong:true}
  // Title/body changes schedule the first native save. The summary textarea
  // is not mounted yet, but the same reactive draft is used by both forms.
  if(excerpt){
    const post=input.closest('header.editor-header')?.__vue__?.post
    if(post){
      if(post.id||post.title||post.markdown||post.brief_content)return {blocked:true}
      post.brief_content=excerpt
    }
  }
  input.value=title
  input.dispatchEvent(new Event('input',{bubbles:true}))
  cm.setValue(markdown)
  return {filled:input.value===title&&cm.getValue().replace(/\r\n?/g,'\n')===markdown.replace(/\r\n?/g,'\n')}
}

async function autosave({key,title,markdown,coverUrl,coverFirst,checkpoint,onFirstImage,excerpt,review},report,recordId){
  const firstImage=!!coverUrl
  if(firstImage)onFirstImage?.()
  if(firstImage&&!coverFirst)markdown='![文章封面]('+coverUrl+')\n\n'+markdown
  const expected=await fingerprint(juejinBody(markdown))
  const url='https://juejin.cn/editor/drafts/new?v=2'
  report(89,'等待掘金写作页')
  let started=false
  const receipt=await withDraftTab(url,async tab=>{
    let prepared=false
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,500))
      const page=await chrome.tabs.get(tab.id)
      if(page.pendingUrl||!page.url||page.url==='about:blank')continue
      if(!started){
        if(page.status!=='complete')continue
        if(page.url!==url)throw Error(page.url.includes('/login')?'请登录掘金':'掘金未打开空白写作页')
        if(!i)continue
        if(!prepared){
          await pageDeadline(prepareExcerpt(tab,url,title,excerpt),8000,'掘金简介栏未响应，尚未提交正文，请稍后重试')
          prepared=true
        }
        await chrome.storage.local.set({[key]:{...checkpoint,expected,version:2,firstImage}})
        started=true
        const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:fillJuejinEditor,args:[title,markdown,excerpt||'']},
          20000,'掘金正文写入尚未确认，请核对草稿箱')
        if(frame?.result?.waiting||frame?.result?.blocked||frame?.result?.tooLong){
          started=false
          await chrome.storage.local.set({[key]:checkpoint||{}})
          if(frame.result.blocked)throw Error('掘金写作页已有内容，已停止写入')
          if(frame.result.tooLong)throw Error('文章标题超出掘金长度限制')
          continue
        }
        if(!frame?.result?.filled)throw Error('掘金正文写入尚未确认，请核对草稿箱')
        report(92,'等待掘金自动保存')
      }
      const id=page.url.match(/^https:\/\/juejin\.cn\/editor\/drafts\/([1-9]\d*)\/?(?:[?#]|$)/)?.[1]
      if(!id)continue
      const actual=await editorBody(tab.id,id,title)
      if(!actual||await fingerprint(juejinBody(actual))!==expected)continue
      const stored=await recordDraft(key,id,expected,recordId,firstImage)
      await new Promise(resolve=>setTimeout(resolve,2000))
      return stored
    }
    throw Error('掘金写作页未就绪')
  }).catch(async error=>{
    if(!started)throw error
    const id=await findCreatorDraft(title,expected)
    if(!id)throw Error('未确认掘金自动保存结果，请核对草稿箱')
    return recordDraft(key,id,expected,recordId,firstImage)
  })
  return checkJuejin(receipt,title,markdown,report,review)
}

export async function saveJuejin(options,report,recordId){
  options={...options,markdown:juejinMath(options.markdown.replace(/\r\n?/g,'\n'))}
  const {key,title,markdown,coverUrl,excerpt,checkpoint}=options
  report(85,'保存掘金草稿')
  if(options.useEditor)return autosave(options,report,recordId)
  const expected=await fingerprint(juejinBody(markdown))
  const body=JSON.stringify({title,mark_content:markdown,edit_type:10,html_content:'deprecated',brief_content:excerpt||'',
    cover_image:coverUrl,category_id:'0',tag_ids:[],link_url:''})
  await chrome.storage.local.set({[key]:{...checkpoint,expected,version:2}})
  report(89,'等待掘金草稿编号')
  const result=await createJuejinDraft(body)
  if(result.deferReview)throw Error(result.error)
  if(result.useEditor){
    await chrome.storage.local.set({[key]:checkpoint||{}})
    return autosave(options,report,recordId)
  }
  if(result.rejected){
    // Only a definite rejection can release the pending write.
    await chrome.storage.local.set({[key]:checkpoint||{}})
    throw Error(result.error)
  }
  let id=String(result.id??'')
  if(!/^[1-9]\d*$/.test(id)){
    report(93,'核对掘金最近草稿')
    id=await findCreatorDraft(title,expected)
    if(!id)throw Error(result.error||'未确认掘金草稿编号，请核对草稿箱')
  }
  const receipt=await recordDraft(key,id,expected,recordId)
  return checkJuejin(receipt,title,markdown,report,options.review)
}
