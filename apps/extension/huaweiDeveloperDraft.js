import {draftScript,withUploadTab} from './draftTabs.js'
import {articlePicturePlan,imageData,markdownImageAddress} from './imageData.js'
import {bindDraftAccount,imageDigest} from './uploadCache.js'
import {draftLink,validDigestId} from './draftLinks.mjs'

const base='https://developer.huawei.com/consumer/cn/blog/'
const writer=base+'create?editorType=2'
const login='请登录华为开发者社区后继续分发'
const uncertain='华为开发者社区未确认保存，请核对草稿箱'
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Runs in a private background tab on the alliance site. Use the mounted
// editor's own upload, Markdown conversion and draft services. Never mutate
// its form or cached article, which could belong to an earlier session.
export async function allianceEditor(action,payload){
  const pending='华为开发者社区未确认保存，请核对草稿箱'
  const signIn='请登录华为开发者社区后继续分发'
  const unavailable='华为开发者社区写作服务未就绪'
  function onWriter(){
    const page=new URL(location.href)
    return page.origin==='https://developer.huawei.com'&&/^\/consumer\/cn\/blog\/create\/?$/.test(page.pathname)&&
      !page.username&&!page.password&&page.searchParams.getAll('editorType').join(',')==='2'&&
      [...page.searchParams.keys()].every(key=>/^(editorType|from|source|spm|utm_\w+)$/.test(key))&&
      (!page.hash||/^#[\w-]+$/.test(page.hash))
  }
  if(!onWriter())return {error:unavailable}
  const validFile=url=>typeof url==='string'&&/^https:\/\/(?:communityfile-dr(?:cn|a|ru|e)\.op\.hicloud\.com|alliance-communityfile-drcn\.dbankcdn\.com)\/[^\s<>"']+$/i.test(url)
  const sha=async buffer=>{
    const bytes=await crypto.subtle.digest('SHA-256',buffer)
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
  }
  function editorContext(){
    // The nav and the authoring page can be independently mounted apps.
    // Collect editor candidates across mounted roots, not just the first.
    function active(host){
      if(!host||host.isConnected===false||host.closest?.('[hidden],[inert],[aria-hidden=true]'))return false
      const style=host.ownerDocument?.defaultView?.getComputedStyle(host)
      return style?.display!=='none'&&style?.visibility!=='hidden'
    }
    const hosts=Array.from(document.querySelectorAll?.('[ng-version]')||[document.querySelector('[ng-version]')]).filter(active)
    if(!hosts.length)return {}
    const seen=new Set()
    const editors=new Set(),uploads=new Set()
    const needUpload=action==='image'||action==='ready'&&payload.images
    function component(item){
      if(!item?.forumHttpCallService)return
      if(item.blogDataForm&&item.markdownAuthService&&typeof item.getSubmitData==='function')editors.add(item)
      if(typeof item.fileupload==='function'&&(item.coverImageUpload||item.myUpload))uploads.add(item)
    }
    function selection(){
      if(editors.size>1)return {ambiguous:true}
      const [editor]=editors
      if(!editor||!needUpload)return {editor}
      // Avoid pairing a form with another app's upload component.
      const linked=[...uploads].filter(item=>item===editor||item===editor.myUpload||item===editor.coverImageUpload)
      const candidates=linked.length?linked:[...uploads].filter(item=>item.forumHttpCallService===editor.forumHttpCallService)
      return candidates.length>1?{ambiguous:true}:{editor,upload:candidates[0]}
    }
    // Only follow Angular views/containers. Do not inspect arbitrary service
    // objects, editor text, authentication storage or user profiles.
    function view(array){
      if(!Array.isArray(array)||seen.has(array)||seen.size>=3000)return
      seen.add(array)
      for(const item of array){
        if(Array.isArray(item))view(item)
        else component(item)
      }
    }
    // Prefer the already mounted editor. Releases can change the bundle
    // module numbers independently of the form and its Angular services.
    for(const host of hosts){
      const controls=host.querySelectorAll?.('app-blog-create,app-blog-editor,app-blog-edit,app-upload,form,[formcontrolname="title"],input[type=file]')||[]
      for(const node of [host,...controls]){
        view(node.__ngContext__)
        for(const read of ['getComponent','getOwningComponent']){
          try{component(window.ng?.[read]?.(node))}catch{/* A plain HTML control may have no component. */}
        }
      }
    }
    const mounted=selection()
    if(mounted.ambiguous||mounted.editor&&(!needUpload||mounted.upload))return mounted
    const chunks=window.webpackChunkcommunity_forum_portal
    if(chunks&&chunks.push!==Array.prototype.push){
      try{
        chunks.push([['linkgo-'+crypto.randomUUID()],{},load=>{
          const factory=load(17705).oH4,token=load(73664).o8S
          const ref=factory(null,'LinkGo')()._modules.find(m=>m.injector.get(token,null)?.components?.length)
          for(const root of ref?.injector.get(token)?.components||[]){
            if(!root.location?.nativeElement||active(root.location.nativeElement))view(root.hostView?._lView)
          }
        }])
      }catch{/* The legacy bundle is optional while the editor is mounting. */}
    }
    return selection()
  }
  function response(source,upload=false){
    return new Promise((resolve,reject)=>{
      let subscription
      const timer=setTimeout(()=>finish(null),upload?45000:25000)
      function finish(value){
        clearTimeout(timer)
        subscription?.unsubscribe()
        if(value)resolve(value)
        else reject(Error('no response'))
      }
      try{
        subscription=source.subscribe(value=>{
          if(!upload||value?.body||value?.status>=400)finish(value)
        },()=>finish(null),()=>finish(null))
      }catch{finish(null)}
    })
  }
  // An HTTP failure or a failed service envelope can still contain a
  // populated result. Never take that object as proof of a successful write.
  function failed(reply){
    const ok=value=>value==null||value===''||['number','string'].includes(typeof value)&&/^(?:0+|20[01])$/.test(value)
    const no=value=>[false,'false',0,'0'].includes(value)
    return !reply||no(reply.ok)||no(reply.success)||!ok(reply.code)||!ok(reply.statusCode)||!ok(reply.errorCode)||
      (reply.error&&reply.error!=='0')||(Array.isArray(reply.errors)&&reply.errors.length>0)
  }
  let submitted=false
  try{
    const {editor,upload,ambiguous}=editorContext()
    if(ambiguous)return {error:'华为开发者社区有多个编辑器或上传组件，无法确认写作位置'}
    const loginPrompt=()=>document.querySelector('a[href*="login"]')&&/登录后|请先登录/.test(document.body?.innerText)
    if(!editor){
      if(loginPrompt())return {error:signIn}
      return {waiting:'编辑器'}
    }
    if(typeof editor.authService?.isLogin!=='function'||document.readyState==='loading')return {waiting:'账号信息'}
    if(!editor.authService.isLogin()){
      if(action==='ready'&&!loginPrompt())return {waiting:'账号信息',guest:true}
      return {error:signIn}
    }
    const uid=editor.userInfo?.uid
    if(typeof uid!=='string'&&!Number.isSafeInteger(uid)||!String(uid).trim()||/^0+$/.test(uid))return {waiting:'账号信息'}
    const account=String(uid)
    if(action!=='ready'&&payload.account!==account)return {error:'当前账号已切换，请切回原账号后重试'}
    const guard=()=>!onWriter()?unavailable:!editor.authService.isLogin()?signIn:
      String(editor.userInfo?.uid)!==account?'当前账号已切换，请切回原账号后重试':''
    const service=editor.forumHttpCallService,md=editor.markdownAuthService
    if(action==='ready'){
      if(typeof service.getBlogInfoByIDAuth!=='function'||!payload.verifyOnly&&typeof service.draftBlogDataAuth!=='function'||
        typeof md.placeholderToMarked!=='function')return {waiting:'草稿服务'}
      if(payload.images&&!upload)return {waiting:'图片上传组件'}
      if(payload.images&&editor.allowImage===false)return {error:'华为开发者社区当前账号没有图片上传权限'}
      if(editor.isDraftBoxFull&&!payload.verifyOnly)return {error:'华为开发者社区草稿箱已满'}
      return {ready:true,account}
    }
    if(action==='image'){
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(payload.data)
      if(!upload||!format||payload.data.length===format[0].length)return {error:'华为开发者社区图片格式不支持'}
      const raw=atob(payload.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      if(!blob.size||blob.size>=5*1024*1024||payload.cover&&blob.type==='image/gif')
        return {error:'华为开发者社区图片需小于 5 MB，封面限 JPG 或 PNG'}
      const name='linkgo-'+payload.index+'.'+blob.type.split('/')[1]
      const error=guard()
      if(error)return {error}
      const result=await response(upload.fileupload(new File([blob],name,{type:blob.type}),name,1),true)
      const data=result.body?.result
      const files=data?.UploadFileRsp?.fileInfoList
      const url=files?.[0]?.fileDestUlr
      if(result.status!=null&&![200,201].includes(result.status)||failed(result)||failed(result.body)||failed(data)||
        ![0,'0'].includes(data.resultCode)||!Array.isArray(files)||files.length!==1||!validFile(url))
        return {error:'华为开发者社区未确认图片上传'}
      return {url,hash:'sha256:'+await sha(await blob.arrayBuffer())}
    }
    if(action==='verify'){
      const reply=await response(service.getBlogInfoByIDAuth({blogId:payload.id}))
      const data=reply?.result
      const issues=[]
      if(failed(reply)||![0,'0'].includes(reply.code)||!data)return {verified:false,detail:'平台尚未返回草稿'}
      if(String(data.blogId)!==payload.id)issues.push(data.blogId?'编号不符':'未返回编号')
      if(![0,'0'].includes(data.status))issues.push('不是草稿状态')
      if(Number(data.editorType)!==2||typeof data.mdContent!=='string')issues.push('未读取到 Markdown')
      if(data.title!==payload.title)issues.push('标题不符')
      if(String(data.authorId)!==account)issues.push('作者不符')
      if(issues.length)return {verified:false,detail:issues.join('、')}
      // Upload URLs may change. Verify the bytes at each Markdown position
      // and the independent cover. Never send credentials to the file host.
      const photos=(data.uploadInfoList||[]).filter(p=>/^pic_\d+$/.test(p.fileName))
      const files=[...new Set([...photos.map(p=>p.filePath),...(data.coverPic?[data.coverPic]:[])])]
      if(files.some(url=>!validFile(url)))return {verified:false,detail:'配图地址无效'}
      const media=new Map()
      const queue=files.values()
      async function read(){
        for(const url of queue){
          const res=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)})
          if(res.status!==200||res.headers.has('content-range')||!res.headers.get('content-type')?.startsWith('image/')||Number(res.headers.get('content-length'))>5242880)
            throw Error('image')
          const buffer=await res.arrayBuffer()
          if(!buffer.byteLength||buffer.byteLength>5242880)throw Error('size')
          media.set(url,'sha256:'+await sha(buffer))
        }
      }
      try{await Promise.all(Array.from({length:Math.min(3,files.length)},read))}
      catch{return {verified:false,detail:'尚未读回全部配图和封面'}}
      const mapped=photos.map(p=>({...p,filePath:media.get(p.filePath)}))
      const source=md.placeholderToMarked(data.mdContent,mapped,data.hrefInfoList||[],data.videoList||[])
      const value=JSON.stringify([data.title,source.replace(/\r\n?/g,'\n').trimEnd(),media.get(data.coverPic)||''])
      const digest=await sha(new TextEncoder().encode(value))
      const error=guard()
      if(error)return {error}
      const clean=s=>String(s||'').trim().replace(/\s+/g,' ')
      if(digest!==payload.digest)return {verified:false,detail:'正文、配图或封面不符'}
      return {verified:true,excerptMismatch:!!payload.excerpt&&clean(data.summary)!==clean(payload.excerpt)}
    }
    if(action!=='save')return {error:unavailable}
    const {title,markdown,html,excerpt,cover}=payload
    // Use a separate data model so the native serializer cannot pick up an
    // unrelated draft ID, attribution, category or previously edited cover.
    const params=editor.getSubmitData.call({
      editorType:2,markdownContent:markdown,markdownHtml:html,markdownAuthService:md,
      blogDataForm:{value:{title,abstract:excerpt||'',column_classification:'',tech_classification:''}},
      coverImage:cover?{fileDestUlr:cover}:null
    })
    // The native serializer may copy the literal Markdown spelling into
    // pictureList. Only undo our own escaping of known uploads, and keep
    // the separate HTML and cover in their original representations.
    if(payload.rewrites?.length&&Array.isArray(params.pictureList)){
      const originals=new Map(payload.rewrites)
      params.pictureList=params.pictureList.map(file=>originals.has(file.filePath)?
        {...file,filePath:originals.get(file.filePath)}:file)
    }
    // Reconstruct the leading, middle and trailing text, not just the set
    // of uploaded URLs. A bad conversion can retain the whole picture list
    // while silently clipping a paragraph or swapping its placeholders.
    const escaped=new Map((payload.rewrites||[]).map(([address,url])=>[url,address]))
    const photos=(params.pictureList||[]).map(file=>({...file,filePath:escaped.get(file.filePath)||file.filePath}))
    const restored=md.placeholderToMarked(params.mdContent,photos,params.hrefInfoList||params.hrefList||[],params.videoList||[])
    if(params.blogId||params.tid||params.title!==title||params.editorType!==2||!params.mdContent||!params.content||
      typeof restored!=='string'||restored.replace(/\r\n?/g,'\n').trimEnd()!==markdown.trimEnd()||
      (params.coverPic||'')!==cover||params.summary!==(excerpt||'')||
      payload.urls.some(url=>!params.pictureList?.some(p=>p.filePath===url)))
      return {error:'华为开发者社区未完整转换稿件，请检查图片和正文'}
    const error=guard()
    if(error)return {error}
    submitted=true
    const reply=await response(service.draftBlogDataAuth(params))
    if(![0,'0'].includes(reply?.code))return {error:reply?.code&&!reply?.result?.blogId?'华为开发者社区拒绝保存草稿（'+String(reply.code).slice(0,12)+'）':pending}
    if(failed(reply))return {error:pending}
    return {id:reply.result?.blogId}
  }catch{
    return {error:submitted?pending:action==='image'?'华为开发者社区图片上传失败':unavailable}
  }
}

export async function huaweiDeveloperDraft(message,report,checkpoint){
  const {verifyOnly,receiptId,bodyDigest,requireDraftId,title,excerpt='',images=[]}=message
  if(verifyOnly||receiptId||requireDraftId){
    if(!verifyOnly||!validDigestId('huaweidev',receiptId)||!/^[a-f0-9]{64}$/.test(bodyDigest))
      throw Error('华为开发者社区缺少原稿校验记录，请核对草稿箱')
  }else if(!title?.trim()||title.length>120||excerpt.length>200||!message.markdown?.trim()||!message.html)
    throw Error('请检查华为开发者社区稿件的标题、简介和正文')
  const render=verifyOnly?null:articlePicturePlan('华为开发者社区',{
    markdown:message.markdown.replace(/\r\n?/g,'\n'),html:message.html,images,cover:message.cover
  })
  // A reconnect belongs to this invocation, not to any later edit of the
  // article. Retain confirmed files only in memory and only for this owner.
  const uploaded=new Map()
  const files=new Map()
  let owner
  let committed=verifyOnly?{id:receiptId,digest:bodyDigest}:null
  const disconnected=message=>Object.assign(Error(message),{loading:true})
  async function work(tab,transfers){
    let account,documentId
    async function run(action,payload){
      if(account)payload.account=account
      const page=await chrome.tabs.get(tab.id).catch(()=>null)
      if(!page)throw disconnected('华为开发者社区写作页已关闭')
      if(page.pendingUrl||page.url?.split(/[?#]/)[0].replace(/\/$/,'')!==base+'create'){
        if(/login|passport|id[0-9]*\.cloud\.huawei\.com/i.test(page.pendingUrl||page.url||''))throw Error(login)
        if(action==='ready')return {waiting:'写作页'}
        throw disconnected('华为开发者社区写作页已变化')
      }
      const target={tabId:tab.id,...(documentId?{documentIds:[documentId]}:{})}
      // A frozen Angular view stops both its network timer and the
      // subscription timer. The verification can also fetch each image.
      const limit={ready:10000,image:60000,save:45000,verify:230000}[action]
      const [frame]=await draftScript({target,world:'MAIN',func:allianceEditor,args:[action,payload]},limit,
        '华为开发者社区写作页未响应').catch(error=>{
          if(!error.pageTimeout)return []
          if(action==='save')throw Error(uncertain)
          if(action==='image')throw Object.assign(error,{message:'华为开发者社区上传配图时未响应，请稍后重试'})
          throw disconnected(error.message)
        })
      const result=documentId&&frame?.documentId&&documentId!==frame.documentId?undefined:frame?.result
      if(action==='ready'&&!result)return {waiting:'写作页'}
      // A missing answer after invoking save is ambiguous. A fresh writer
      // may resume uploads or read a pinned ID, never create another draft.
      if(!result){
        if(action==='save')throw Error(uncertain)
        throw disconnected('华为开发者社区写作页未响应')
      }
      if(result.error)throw Error(result.error)
      if(action==='ready'&&result.ready)documentId=frame.documentId
      if(action!=='ready'&&result.waiting)throw disconnected('华为开发者社区'+result.waiting+'未就绪')
      return result
    }
    async function connect(next){
      tab=next
      account=documentId=undefined
      let guest=0
      for(let i=0;i<60;i++){
        await sleep(400)
        const ready=await run('ready',{images:!committed&&images.length>0,verifyOnly:!!committed})
        guest=ready.guest?guest+1:0
        if(guest>=10)throw Error(login)
        if(ready.ready&&ready.account){
          account=ready.account
          if(owner&&account!==owner)throw Error('当前账号已切换，请切回原账号后重试')
          owner=account
          await bindDraftAccount('huaweidev',message.taskId,account,!!committed)
          return account
        }
        if(i===59)throw disconnected('华为开发者社区'+(ready.waiting||'写作页')+'未就绪')
      }
    }
    await connect(tab)
    const transfer=transfers(owner,images.length,report,connect)
    async function verify(id,digest){
      report(95,'核对华为开发者社区草稿')
      let detail
      for(let i=0;i<4;i++){
        await sleep(600)
        const check=await run('verify',{id,digest,title,excerpt}).catch(error=>{
          if(error.loading||error.message===login||/账号已切换/.test(error.message))throw error
        })
        if(check?.detail){
          detail=check.detail
          if(!detail.includes('尚未返回')&&i>=1)break
        }
        if(check?.verified){
          const {url}=draftLink('huaweidev',base+'edit?did='+id+'&editorType=2')
          return {url,...(check.excerptMismatch?{excerptMismatch:true}:{})}
        }
      }
      throw Error(uncertain+'（编号 '+id+'）'+(detail?'。'+detail:''))
    }
    if(committed)return verify(committed.id,committed.digest)
    const links=new Map(),hashes=new Map()
    let cover='',coverProof=''
    const urls=[],rewrites=[]
    for(const [i,{source,marker}] of images.entries()){
      const isCover=marker===message.cover
      report(40+Math.floor(i*42/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      let file=uploaded.get(i)
      if(!file){
        const data=await imageData(source,{portable:true,maxBytes:5*1024*1024-1})
        file=await transfer(i,()=>run('image',{data,index:i+1,cover:isCover}))
      }
      const {url,hash}=file
      if(!/^sha256:[a-f0-9]{64}$/.test(hash)||!url)throw Error('华为开发者社区未确认图片上传')
      // Distinct files cannot occupy the exact same slot, even when one
      // is a separate cover. Reusing the same bytes is valid.
      const previous=files.get(url)
      if(previous&&previous.hash!==hash)
        throw Error('华为开发者社区第 '+(i+1)+'/'+images.length+' 张图片与第 '+previous.position+' 张地址重复，已停止写入')
      if(!previous)files.set(url,{hash,position:i+1})
      uploaded.set(i,{url,hash})
      hashes.set(marker,hash)
      links.set(marker,url)
      if(isCover)coverProof=hash
      if(isCover)cover=url
      if(render.inBody(marker)){
        urls.push(url)
        const address=markdownImageAddress(url)
        if(address!==url)rewrites.push([address,url])
      }
    }
    const {html,markdown}=render(links)
    const proof=render(hashes).markdown
    const digest=await imageDigest(JSON.stringify([title,proof.trimEnd(),coverProof]))
    if(markdown.length>50000)throw Error('华为开发者社区正文不能超过 50000 字符')
    if(message.cover&&!cover)throw Error('华为开发者社区未收到封面')
    report(88,'保存华为开发者社区草稿')
    const {id}=await run('save',{title,markdown,html,cover,urls,rewrites,excerpt})
    if(!validDigestId('huaweidev',id))throw Error(uncertain)
    committed={id,digest}
    await checkpoint(id,undefined,digest)
    return verify(id,digest)
  }
  report(34,'连接华为开发者社区')
  const retried=new Set()
  for(;;){
    try{return await withUploadTab(writer,work)}
    catch(error){
      const stage=committed?'verify':'prepare'
      if(!error.loading||retried.has(stage)){
        if(committed&&error.loading)throw Error(uncertain+'（编号 '+committed.id+'）')
        throw error
      }
      retried.add(stage)
      if(committed)report(95,'重连并核对原华为开发者社区草稿')
      else report(35,'重新加载华为开发者社区写作页')
    }
  }
}
