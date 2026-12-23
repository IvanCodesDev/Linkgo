import {withDraftTab} from './draftTabs.js'
import {bindDraftAccount,imageDigest} from './uploadCache.js'
import {checkedDocumentLink} from './documentLinks.mjs'

const home='https://my.feishu.cn/drive/home/'
const login='请登录飞书个人版后继续'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Runs in a dedicated, inactive personal drive tab. Only operate on the
// native Word import dialog. No changes to sharing or existing documents.
export async function drivePage(action,p={}){
  if(location.origin!=='https://my.feishu.cn'||!location.pathname.startsWith('/drive/home'))return {error:'请登录飞书个人版后继续'}
  const visible=el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'
  function exact(text,root=document){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
      const el=walker.currentNode.parentElement
      if(walker.currentNode.nodeValue.trim()===text&&el&&visible(el))return el
    }
    return [...root.querySelectorAll('button,li,[role=button]')].find(el=>el.innerText?.trim()===text&&visible(el))
  }
  const wait=async(fn,ms=10000)=>{
    const end=Date.now()+ms
    do{
      const value=fn()
      if(value)return value
      await new Promise(resolve=>setTimeout(resolve,180))
    }while(Date.now()<end)
  }
  const link=(unique=false)=>{
    let label
    if(unique){
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const node=walker.currentNode
        const text=node.nodeValue.trim()
        if((text!==p.title&&text!==p.title+'.docx')||!node.parentElement||!visible(node.parentElement))continue
        if(label)return {exists:true,error:'飞书有多条同名文档，请手动核对'}
        label=node.parentElement
      }
    }else label=exact(p.title)||exact(p.title+'.docx')
    if(!label)return {}
    const row=label.closest('tr,[role=row],[data-obj-token],[data-node-token],[class*="list-item"]')
    const anchor=label.closest('a[href]')||row?.querySelector('a[href*="/docx/"]')
    const token=row?.getAttribute('data-obj-token')
    const href=anchor?.href||((token&&/^[a-zA-Z0-9]{10,80}$/.test(token))?'https://my.feishu.cn/docx/'+token:'')
    if(href){
      const address=new URL(href)
      if(address.origin===location.origin&&/^\/docx\/[a-zA-Z0-9]{10,80}$/.test(address.pathname))return {exists:true,url:address.origin+address.pathname}
    }
    return {exists:true}
  }
  if(action==='identity'){
    if(!exact('上传'))return {loading:true,stage:document.body.innerText.includes('上传')?'正在加载上传控件':'正在加载云文档主页'}
    const avatar=[...document.querySelectorAll('img')].find(img=>visible(img)&&img.getBoundingClientRect().top<100&&
      img.closest('[class*="avatar" i]')&&!img.closest('tr,[role=row],[data-obj-token],[data-node-token]'))
    if(!avatar?.src)return {loading:true,stage:'未识别到个人账号头像'}
    const path=new URL(avatar.src,location.href).pathname
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('feishu-personal:'+path))
    return {account:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')}
  }
  if(action==='find'){
    const owned=await wait(()=>exact('归我所有'))
    if(!owned)return {error:'飞书归我所有列表未就绪'}
    owned.click()
    await new Promise(resolve=>setTimeout(resolve,900))
    await wait(()=>link().exists,6500)
    return link(true)
  }
  if(action==='prepare'){
    if(link().exists)return {error:'飞书已有同名记录，请修改标题后再导入'}
    const upload=exact('上传')
    if(!upload) return {error:'飞书上传菜单未就绪'}
    const box=upload.getBoundingClientRect()
    const pointer={bubbles:true,clientX:box.x+box.width/2,clientY:box.y+box.height/2}
    upload.dispatchEvent(new PointerEvent('pointerover',pointer))
    upload.dispatchEvent(new MouseEvent('mouseover',pointer))
    for(let el=upload,n=0;el&&n<5;el=el.parentElement,n++)el.dispatchEvent(new MouseEvent('mouseenter',{...pointer,bubbles:false}))
    if(!await wait(()=>exact('导入为在线文档'),1400))upload.click()
    const menu=await wait(()=>exact('导入为在线文档'))
    if(!menu)return {error:'飞书未显示在线文档导入入口'}
    menu.click()
    const my=await wait(()=>exact('导入到')&&exact('我的文件夹'))
    if(!my)return {error:'飞书个人文件夹未加载'}
    my.click()
    if(!await wait(()=>[...document.querySelectorAll('div,span')].some(el=>visible(el)&&el.textContent.trim()==='我的文件夹'&&!el.closest('li,[role=listitem]')&&el!==my)))return {error:'飞书未选中个人文件夹'}
    const confirm=await wait(()=>[...document.querySelectorAll('button')].find(b=>!b.disabled&&visible(b)&&b.textContent.replace(/\s/g,'')==='确定'))
    if(!confirm||!exact('导入到'))return {error:'飞书未确认个人文件夹'}
    confirm.click()
    if(!await wait(()=>exact('Microsoft Word')&&exact('批量导入')))return {error:'飞书未显示 Word 导入选项'}
    return {ready:true}
  }
  if(action==='submit'){
    const word=exact('Microsoft Word')
    if(!word||!exact('批量导入'))return {error:'飞书导入窗口已关闭'}
    const bytes=Uint8Array.from(atob(p.file),c=>c.charCodeAt(0))
    const files=new DataTransfer()
    files.items.add(new File([bytes],p.title+'.docx',{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}))
    let input
    const capture=e=>{
      if(e.target instanceof HTMLInputElement&&e.target.type==='file'){
        e.preventDefault()
        input=e.target
      }
    }
    document.addEventListener('click',capture,true)
    try{
      word.click()
      input=await wait(()=>input||document.querySelector('input[type=file][accept*=".docx"]'),2500)
    }finally{document.removeEventListener('click',capture,true)}
    if(!input)return {error:'飞书未提供 Word 文件选择器'}
    input.files=files.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
    return {submitted:true}
  }
  if(action==='status'){
    if(link().exists&&document.body.innerText.replace(/\s/g,'').includes('全部上传成功'))return {completed:true}
    if(exact('导入失败'))return {error:'飞书导入失败'}
    return {}
  }
  return {error:'飞书操作无效'}
}

// A personal drive row is often a button with no anchor. Resolve only its
// synchronous editor navigation in our own helper tab. Do not open a popup,
// copy a link to the clipboard or interact with sharing controls.
export function editorAddress(title){
  if(location.origin!=='https://my.feishu.cn'||!location.pathname.startsWith('/drive/home'))return {}
  const labels=[]
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
    const el=walker.currentNode.parentElement
    const text=walker.currentNode.nodeValue.trim()
    if((text===title||text===title+'.docx')&&el?.getClientRects().length)labels.push(el)
  }
  if(labels.length!==1)return {ambiguous:labels.length>1}
  let url
  const open=window.open
  try{
    window.open=address=>{
      const target=new URL(address,location.origin)
      if(target.origin===location.origin&&/^\/docx\/[a-zA-Z0-9]{10,80}$/.test(target.pathname))url=target.origin+target.pathname
      return null
    }
    labels[0].click()
  }finally{window.open=open}
  return {url}
}

function workspace(work){
  return withDraftTab(home,async tab=>{
    const call=async(action,params={})=>{
      const [reply]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:drivePage,args:[action,params]})
      if(!reply?.result||reply.result.error)throw Error(reply?.result?.error||'飞书云盘未返回操作结果')
      return reply.result
    }
    const find=async(title,account)=>{
      const result=await call('find',{title})
      // The owned list can take seconds to populate. Never link a title
      // from a different session, even when the list included a direct URL.
      if((await call('identity')).account!==account)throw Error('飞书账号已切换，请切回原账号核对')
      if(result.url||!result.exists)return result
      const [reply]=await chrome.scripting.executeScript({world:'MAIN',target:{tabId:tab.id},func:editorAddress,args:[title]})
      if(reply?.result?.ambiguous)throw Error('飞书有多条同名文档，请手动核对')
      if((await call('identity')).account!==account)throw Error('飞书账号已切换，请切回原账号核对')
      return {...result,...reply?.result}
    }
    let last
    for(let i=0;i<85;i++){
      const current=await chrome.tabs.get(tab.id)
      if(current.url?.startsWith(home)||current.status==='complete'){
        if(!current.url?.startsWith('https://my.feishu.cn/'))throw Error(login)
        last=await call('identity').catch(()=>({loading:true,stage:'等待飞书页面初始化'}))
        if(last.account)return work(last.account,call,title=>find(title,last.account))
      }
      await pause(400)
    }
    throw Error('飞书个人云盘未就绪，'+(last?.stage||'请登录后刷新'))
  })
}
export function personalFolders(){
  return workspace(account=>({account,folders:[{id:'personal-drive',name:'我的文件夹'}]}))
}

export async function personalDraft(article,progress,checkpoint){
  const title=article.title.trim()
  if(!title||/[\\/:*?"<>|\x00-\x1f]/.test(title)||title.length>160)throw Error('飞书导入文件名无效，请缩短标题或去除特殊字符')
  const pending='飞书未确认保存，请核对个人云盘'
  const tag='web_'+await imageDigest(article.taskId+':'+title)
  return workspace(async(account,call,find)=>{
    if(account!==article.destination?.account||article.destination.id!=='personal-drive')throw Error('飞书账号已变更，请切回原账号')
    await bindDraftAccount('feishu',article.taskId,account,article.verifyOnly)
    if(article.verifyOnly){
      if(article.receiptId!==tag)throw Error(pending)
      progress(83,'核对飞书个人云盘')
      const result=await find(title)
      if(!result.url)throw Error(pending+(result.exists?'。已找到同名文档，未读取到直达链接':'。归我所有列表未找到匹配的文档'))
      return {url:checkedDocumentLink('feishu',result.url)}
    }
    if(!article.word?.startsWith('UEsDB'))throw Error('飞书文档未生成，请刷新文章编辑器后重试')
    progress(45,'选择飞书个人文件夹')
    if((await call('find',{title})).exists)throw Error('飞书已有同名记录，请修改标题后再导入')
    await call('prepare',{title})
    progress(62,'导入飞书在线文档')
    if((await call('identity')).account!==account)throw Error('飞书账号已变更，请切回原账号')
    let dispatched=false
    try{
      dispatched=true
      await call('submit',{title,file:article.word})
      dispatched=false
      await checkpoint(tag)
      for(let i=0;i<55;i++){
        await pause(650)
        if((await call('status',{title})).completed)break
        if(!(i%5))progress(72+Math.floor(i/3),'等待飞书转换并核对文档')
      }
      progress(93,'核对飞书个人云盘')
      // The completion toast may disappear before the next poll. Use the
      // same clean, account-bound list as recovery after a lost reply.
      // The first list can be a stale snapshot even after the conversion
      // toast. Reopen the owned list once, without touching the import form.
      for(let i=0;i<2;i++){
        if(i){
          progress(96,'等待飞书个人云盘同步')
          await pause(1800)
        }
        const found=await workspace(async(owner,_,lookup)=>{
          if(owner!==account)throw Error('飞书账号已切换')
          return lookup(title)
        })
        if(found.url)return {url:checkedDocumentLink('feishu',found.url)}
      }
      throw Error('暂未取得文档链接')
    }catch(e){
      if(e.message.includes('未提供 Word')||e.message.includes('导入窗口已关闭'))throw e
      if(dispatched)await checkpoint(tag)
      throw Error(pending+'。'+e.message)
    }
  })
}
