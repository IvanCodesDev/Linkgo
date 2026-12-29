import {draftLink} from './draftLinks.mjs'

// Injected in the isolated world. Some writers mount their summary field
// only when the author expands the publish settings. Never open that dialog.
export function watchExcerpt(address,title,excerpt,mode,review){
  if(!title?.trim()||!excerpt?.trim()||location.href!==address)return
  const fresh=mode===true
  const editable='[contenteditable=true],[contenteditable="plaintext-only"]'
  const headings='input[placeholder*="标题"],textarea[placeholder*="标题"],:is(input,textarea)[aria-label$="标题"],input#title,input[name="title"],.title-input input,input.title-input,input.article-title,input.article-bar__title,:is('+editable+'):is([data-placeholder*="标题"],[aria-label$="标题"])'
  const visible=el=>el.getClientRects().length&&!el.closest('[hidden],[inert],[aria-hidden=true]')&&
    !['hidden','collapse'].includes(getComputedStyle(el).visibility)
  const text=el=>(el.value??(el.innerText??el.textContent).replace(/[\u200b\ufeff]/g,'')).trim()
  function limit(el){
    if(!el.matches(editable))return el.maxLength
    const raw=el.getAttribute('maxlength')??el.getAttribute('data-maxlength')
    return /^\d{1,8}$/.test(raw)?Number(raw):-1
  }
  const dialogSelector='dialog,[role=dialog],[aria-modal=true],.el-dialog,.ant-modal,.arco-modal,.byte-modal'
  const otherForm=/作者|个人|用户|账号|签名|自我介绍|专栏|专题|合集|图片|封面|搜索|评论|昵称|视频|活动|链接|主页|博主|话题|栏目|资料|输入(?:文章)?正文/
  function accessibleLabel(el){
    const referenced=(el.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>id&&document.getElementById(id)?.textContent)
    return [el.getAttribute('aria-label'),...referenced].join(' ')
  }
  function nativeLabel(el){
    if(!el.id&&!el.closest('label'))return ''
    return Array.from(el.labels||[],label=>label.textContent).join(' ')
  }
  const controls='textarea,input,'+editable
  // A settings form can use a real label instead of a placeholder. Apply
  // the same title evidence to the initial write, late mount and readback.
  function titleControl(el){
    if(!el.matches(controls)||el.tagName==='INPUT'&&el.type!=='text')return false
    if([accessibleLabel(el),nativeLabel(el)].some(label=>
      /^[*＊]?\s*(?:文章|作品|图文|稿件)?标题\s*(?:[（(]必填[）)])?\s*[：:]?$/.test(label.trim())))return true
    if(!el.matches(headings))return false
    // “请输入文章摘要，请勿重复标题” describes the summary, not a second title.
    const hint=el.placeholder||el.getAttribute('data-placeholder')||''
    return el.matches('#title,[name=title],.title-input input,input.title-input,input.article-title,input.article-bar__title')||
      !/^(?:请)?(?:输入|填写)?(?:文章|作品|内容|图文)?(?:摘要|简介|提要|简述)[，,。；;（(\s]/.test(hint.trim())
  }
  function auxiliaryTitle(el){
    return /副标题|小标题|图片标题|视频标题|链接标题|章节标题|搜索.*标题/.test(
      [el.placeholder,el.getAttribute('data-placeholder'),accessibleLabel(el),nativeLabel(el)].join(' '))
  }
  function titleFields(){
    return [...document.querySelectorAll(controls)].filter(el=>titleControl(el)&&!auxiliaryTitle(el))
  }
  function articleDialog(el){
    const dialog=el.closest(dialogSelector)
    if(!dialog)return false
    const heading=dialog.querySelector('[role=heading],h1,h2,h3,.el-dialog__title,.ant-modal-title,.arco-modal-title,.byte-modal-title')
    const label=accessibleLabel(dialog)+' '+(heading?.textContent||'')
    return !otherForm.test(label)&&/发布|投稿|文章设置|文章信息|图文设置|文章摘要|文章简介/.test(label)
  }
  function isSummary(el){
    const plain=el.matches(editable)
    if(plain){
      // Never treat the article canvas or its nested widgets as metadata,
      // even when the article itself contains the words "文章简介".
      if(!el.matches('div,span,p')||
        el.querySelector('[contenteditable],input,textarea,button,img,video,svg,iframe,[role=button]'))return false
    }else if(!el.matches('textarea,input:not([type]),input[type=text]'))return false
    if(el.matches(':disabled')||el.closest('[aria-readonly=true],[aria-disabled=true],.CodeMirror,.cm-editor,.ProseMirror,.tiptap,.ql-editor,.public-DraftEditor-content,pre,code')||el.readOnly||
      el.parentElement?.closest(editable)||titleControl(el)||
      [el.name,el.id].some(key=>/^(?:body|content|markdown|editor|comment|bio|signature|(?:user|author|profile|collection)[_-]?(?:intro|bio|description|summary|excerpt))$/i.test(key)))return false
    const labels=nativeLabel(el)
    const group=el.closest('.el-form-item,.ant-form-item,.arco-form-item,.byte-form-item,.form-item,.summary-box,.ivu-form-item')
    // A publisher can render a label next to the input without a "for" link.
    // Never borrow another control's label or search the entire settings panel.
    const caption=group?.querySelector(':scope > label,:scope > .label,:scope > .form-label')||
      (group?.querySelectorAll('label').length===1?group.querySelector('label'):null)
    const localLabel=caption&&(!caption.htmlFor||caption.htmlFor===el.id)&&
      group.querySelectorAll('textarea,input:not([type=hidden]),'+editable).length===1?caption.textContent:''
    const label=[el.placeholder,el.getAttribute('data-placeholder'),el.getAttribute('aria-placeholder'),accessibleLabel(el),labels,localLabel].join(' ')
    // The article field says “吸引用户阅读”. Keep rejecting profile fields
    // containing 用户, even on the same page.
    const scopedLabel=location.origin==='https://creator.douyin.com'&&
      location.pathname==='/creator-micro/content/post/article'?
      label.replaceAll('添加内容摘要或文章精彩部分吸引用户阅读','文章摘要'):label
    if(otherForm.test(scopedLabel)||/撰写正文|文章正文|正文编辑|写作区域|(?:输入|填写|撰写)文章内容/.test(label)||
      plain&&/正文|文章内容/.test(label)||el.closest(dialogSelector)&&!articleDialog(el))return false
    if(plain)return /(?:文章|作品|长文|图文|内容)(?:摘要|简介|提要|简述)/.test(label)||
      (articleDialog(el)||el.matches('[role=textbox]'))&&/摘要|简介|内容提要/.test(label)
    return /摘要|简介|内容提要|文章简述/.test(label)||
      /^(?:article[_-]?)?(?:summary|abstract|excerpt|digest|brief[_-]?content|abstractContent)$/i.test(el.name||el.id)
  }
  function locate(){
    const allTitles=titleFields()
    const titles=allTitles.filter(visible)
    // Modal libraries hide the still-mounted article from assistive technology.
    // Only trust that background title for an identified article settings panel.
    const background=!titles.length&&allTitles.length===1&&allTitles[0].getClientRects().length&&
      allTitles[0].closest('[inert],[aria-hidden=true]')&&!allTitles[0].closest('[hidden]')
    // null is a conflicting form. undefined is a form still mounting.
    if(titles.length>1)return null
    const heading=background?allTitles[0]:titles[0]
    if(!heading||!text(heading))return
    if(text(heading)!==title.trim())return null
    const fields=[...document.querySelectorAll(controls)].filter(el=>isSummary(el)&&visible(el))
    if(fields.length>1)return null
    if(fields.length===1&&(!background||articleDialog(fields[0])))return fields[0]
  }
  // Use the same native maxlength boundary when writing and verifying.
  // It counts UTF-16 units and can split an emoji, flag or combining sequence.
  const douyinLimit=location.origin==='https://creator.douyin.com'?
    Array.from(excerpt).slice(0,30).join('').length:excerpt.length
  function fieldValue(field){
    const max=limit(field)
    const size=max<0?douyinLimit:Math.min(max,douyinLimit)
    if(size<0||size>=excerpt.length)return excerpt
    if(!size)return ''
    const end=typeof Intl.Segmenter==='function'
      ?new Intl.Segmenter().segment(excerpt).containing(size)?.index:undefined
    return excerpt.slice(0,end??size).replace(/[\ud800-\udbff]$/,'')
  }
  function compare(field){
    const normalize=value=>value.trim().replace(/\s+/g,' ')
    const actual=normalize(text(field))
    if(actual&&actual===normalize(excerpt))return {matches:true}
    // The platform can impose a shorter native limit than the one known
    // to Studio. A matching prefix is proof only of the text that fitted.
    if(actual&&actual===normalize(fieldValue(field)))return {matches:true,limited:true}
    return {matches:false}
  }
  // Readback never installs handlers or writes to the page, including when
  // the visible control is empty. No field means no evidence either way.
  function inspect(field){
    if(!field)return
    const initial=compare(field)
    const value=text(field),size=limit(field)
    const sameField=()=>location.href===address&&locate()===field&&limit(field)===size
    // A framework can first echo our text and then hydrate its own automatic
    // abstract. An initial match alone must not clear an existing warning.
    return new Promise(resolve=>setTimeout(()=>{
      if(!sameField())return resolve()
      const current=compare(field)
      if(current.matches||text(field)===value)return resolve(current)
      if(!initial.matches)return resolve()
      const replacement=text(field)
      setTimeout(()=>{
        if(!sameField())return resolve()
        const final=compare(field)
        resolve(final.matches||text(field)===replacement?final:undefined)
      },350)
    },600))
  }
  if(mode==='verify'){
    const field=locate()
    if(field!==undefined)return inspect(field)
    // Some editors render the title or metadata just after the article.
    // Take one more read, never wait for a future publish dialog.
    return new Promise(resolve=>setTimeout(()=>{
      resolve(location.href===address?inspect(locate()):undefined)
    },450))
  }
  if(typeof mode!=='boolean')return
  // Only a writer that was blank before this transaction can have a generated
  // prefix replaced. Never attempt this on a reopened or restored draft.
  const initialField=fresh?Array.from(document.querySelectorAll(controls)).filter(isSummary):[]
  const richBody='.ProseMirror[contenteditable=true],.ql-editor[contenteditable=true],.public-DraftEditor-content[contenteditable=true],.tiptap[contenteditable=true]'
  const wasBlank=fresh&&initialField.length<=1&&initialField.every(el=>!text(el))&&
    [...titleFields(),...document.querySelectorAll(richBody)].every(el=>!text(el))
  function automaticPrefix(field){
    if(!wasBlank||!field.matches('textarea,input')||field.contains(document.activeElement))return ''
    const value=text(field)
    const compact=s=>s.replace(/[\s\u200b\ufeff]+/g,'')
    const prefix=compact(value)
    if(prefix.length<20||compare(field).matches)return ''
    const bodies=[...document.querySelectorAll(richBody)].filter(visible)
    if(bodies.length!==1||!compact(text(bodies[0])).startsWith(prefix))return ''
    return value
  }
  let timer,expiry,hydration,receivedTitle=false,hydrationChecks=0
  let stopped=false,checking=false
  // Only report text already present in the editor. A local input event
  // is not proof that the platform saved a newly filled summary.
  let sample,finish,deadline
  const readback=fresh?undefined:new Promise(resolve=>{
    finish=resolve
    deadline=setTimeout(resolve,1800)
  })
  function stop(){
    stopped=true
    clearTimeout(deadline)
    finish?.()
    clearTimeout(timer)
    clearTimeout(hydration)
    clearTimeout(expiry)
    observer.disconnect()
    document.removeEventListener('input',onInput,true)
    document.removeEventListener('beforeinput',onInput,true)
    window.removeEventListener('pagehide',stop)
    window.removeEventListener('popstate',stop)
    window.removeEventListener('hashchange',stop)
  }
  async function check(){
    if(stopped||checking)return
    timer=undefined
    clearTimeout(hydration)
    if(location.href!==address)return stop()
    // A new writer must first receive this attempt's title input event.
    if(fresh&&!receivedTitle)return
    const field=locate()
    if(!field){
      if(sample)return stop()
      // Frameworks can set title.value without an input event or DOM mutation.
      // Give a newly opened form a short window to settle. After that only
      // actual form mutations (such as opening publish settings) wake us up.
      if(!fresh&&hydrationChecks<6)hydration=setTimeout(schedule,350*++hydrationChecks)
      return
    }
    // A panel may appear minutes after opening this page. An explicit
    // acknowledgement in any studio tab wins over pending automatic fills.
    const generated=fresh?automaticPrefix(field):''
    const occupied=()=>field.contains(document.activeElement)||text(field)!==generated||limit(field)===0
    if(!fresh){
      if(field.contains(document.activeElement)||limit(field)===0)return stop()
      const value=text(field)
      // A framework can restore a saved value after mounting an empty
      // control, without a DOM mutation. Compare two independent reads.
      if(sample&&(sample.field!==field||sample.value&&!value))return stop()
      if(!sample||sample.value!==value||sample.limit!==limit(field)){
        sample={field,value,limit:limit(field)}
        timer=setTimeout(check,value?350:550)
        return
      }
      if(value){
        finish(compare(field))
        return stop()
      }
    }
    if(occupied())return stop()
    if(!fresh&&review){
      checking=true
      try{
        const allowed=await chrome.runtime.sendMessage({type:'canFillExcerpt',review})
        if(allowed!==true||stopped||location.href!==address||field!==locate()||occupied())return stop()
      }catch{return stop()}
    }
    stop()
    const value=fieldValue(field)
    if(!value)return
    // A native input can also be controlled by a framework. Give it the
    // same cancellation and remount guarantees as a contenteditable field.
    const plain=field.matches(editable)
    const writable=()=>!occupied()&&(!generated||automaticPrefix(field)===generated)&&(!plain||[...field.children].every(n=>n.tagName==='BR'))
    if(!writable())return
    const init={inputType:'insertText',data:value,bubbles:true}
    if(!field.dispatchEvent(new InputEvent('beforeinput',{...init,cancelable:true}))||
      location.href!==address||field!==locate()||!writable()||fieldValue(field)!==value)return
    if(plain)field.textContent=value
    else{
      const proto=field.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto,'value').set.call(field,value)
    }
    field.dispatchEvent(new InputEvent('input',init))
    if(location.href===address&&field===locate()&&text(field)===value.trim())
      field.dispatchEvent(new Event('change',{bubbles:true}))
  }
  function schedule(){
    if(!checking&&!stopped&&timer===undefined)timer=setTimeout(check,fresh?0:350)
  }
  function onInput(event){
    const target=event.target
    if(!target.matches)return
    const el=target.closest(editable)||target
    const heading=titleControl(el)&&!auxiliaryTitle(el)
    if(event.isTrusted&&(heading||isSummary(el)))return stop()
    if(event.type==='input'&&!event.isTrusted&&heading&&text(el)===title.trim()){
      receivedTitle=true
      schedule()
    }
  }
  const observer=new MutationObserver(records=>{
    // Ignore ordinary typing in rich article bodies while waiting for a
    // settings label to appear. The form itself is checked again on write.
    if(records.some(record=>record.type!=='characterData'||
      !record.target.parentElement?.closest('.CodeMirror,.cm-editor,.ProseMirror,.tiptap,.ql-editor,.public-DraftEditor-content')))schedule()
  })
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['hidden','inert','aria-hidden','style','class','placeholder','disabled','readonly','aria-disabled','aria-readonly','aria-label','aria-labelledby','role','open','name','id','for','type','maxlength','data-maxlength','data-placeholder','aria-placeholder','contenteditable']})
  document.addEventListener('input',onInput,true)
  document.addEventListener('beforeinput',onInput,true)
  window.addEventListener('pagehide',stop)
  window.addEventListener('popstate',stop)
  window.addEventListener('hashchange',stop)
  expiry=setTimeout(stop,fresh?60000:600000)
  if(!fresh)schedule()
  return readback
}

// Only prepare an existing, validated editor tab. Optional metadata must
// never cause a second draft write if the platform navigates mid-request.
export async function prepareExcerpt(tab,url,title,excerpt,mode=true,platform,review){
  if(!Number.isInteger(tab?.id)||typeof excerpt!=='string'||!excerpt.trim()||typeof title!=='string'||!title.trim())return
  try{
    const page=await chrome.tabs.get(tab.id)
    if(!page.url||page.pendingUrl)return
    const actual=new URL(page.url),expected=new URL(url)
    const tencent=mode===true&&expected.origin==='https://cloud.tencent.com'&&
      ['https://cloud.tencent.com','https://developer.cloud.tencent.com'].includes(actual.origin)&&
      /^\/(?:developer\/)?article\/write-new\/?$/.test(actual.pathname)
    if(mode===false&&platform&&actual.href!==expected.href){
      // Direct writers may redirect to a different official editor hostname.
      // Match the complete canonical draft, including the account if applicable.
      if(draftLink(platform,actual.href).url!==draftLink(platform,expected.href).url)return
    }else{
      if(!tencent&&(actual.origin!==expected.origin||actual.pathname!==expected.pathname))return
      if(mode!==true&&actual.href!==expected.href)return
    }
    const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:watchExcerpt,args:[actual.href,title,excerpt,mode,...(review?[review]:[])]})
    return frame?.result
  }catch{/* A closed or redirected tab is no longer a safe target. */}
}

// Hidden tabs can throttle timers or freeze entirely. Neither a saved
// article nor a foreground navigation depends on this optional read.
async function boundedRead(read){
  let deadline
  try{
    return await Promise.race([read,new Promise(resolve=>{deadline=setTimeout(resolve,2500)})])
  }catch{/* No evidence. */}
  finally{clearTimeout(deadline)}
}

export async function checkExcerpt(tab,url,title,excerpt,requireMatch=false){
  const result=await boundedRead(prepareExcerpt(tab,url,title,excerpt,'verify'))
  if(result?.matches===true)return {excerptVerified:result.limited===true?'field':'match'}
  return result?.matches===false||requireMatch?{excerptMismatch:true}:{}
}

// An editor has already been revealed. Slow loads still get their normal
// fill opportunity, but cannot hold the Open button or erase prior evidence.
export async function onEditorOpen(tab,url,title,excerpt,platform,review){
  const opened={opened:true}
  if(!tab?.id||!excerpt||!title)return opened
  async function inspect(){
    const ready=tab.status==='complete'||await new Promise(resolve=>{
      const {onUpdated,onRemoved}=chrome.tabs
      if(!onUpdated)return resolve(false)
      let settled=false
      function done(loaded){
        if(settled)return
        settled=true
        clearTimeout(timeout)
        onUpdated.removeListener(updated)
        onRemoved?.removeListener(removed)
        resolve(loaded)
      }
      function updated(id,change){
        if(id===tab.id&&change.status==='complete')done(true)
      }
      function removed(id){
        if(id===tab.id)done(false)
      }
      const timeout=setTimeout(()=>done(false),25000)
      onUpdated.addListener(updated)
      onRemoved?.addListener(removed)
      chrome.tabs.get(tab.id).then(page=>updated(tab.id,page),()=>done(false))
    })
    if(ready)return prepareExcerpt(tab,url,title,excerpt,false,platform,review)
  }
  const result=await boundedRead(inspect())
  if(typeof result?.matches==='boolean')return {...opened,excerptMatches:result.matches,...(result.limited===true?{excerptLimited:true}:{})}
  return opened
}
