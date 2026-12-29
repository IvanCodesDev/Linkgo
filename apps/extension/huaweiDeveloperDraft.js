import {withDraftTab} from './draftTabs.js'
import {imageData,markdownImageAddress} from './imageData.js'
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
  const page=new URL(location.href)
  if(page.origin!=='https://developer.huawei.com'||!/^\/consumer\/cn\/blog\/create\/?$/.test(page.pathname)||
    page.username||page.password||page.searchParams.getAll('editorType').join(',')!=='2'||
    [...page.searchParams.keys()].some(key=>!/^(editorType|from|source|spm|utm_\w+)$/.test(key))||
    page.hash&&!/^#[\w-]+$/.test(page.hash))
    return {error:unavailable}
  const validFile=url=>typeof url==='string'&&/^https:\/\/(?:communityfile-dr(?:cn|a|ru|e)\.op\.hicloud\.com|alliance-communityfile-drcn\.dbankcdn\.com)\/[^\s<>"']+$/i.test(url)
  const sha=async buffer=>{
    const bytes=await crypto.subtle.digest('SHA-256',buffer)
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
  }
  function editorContext(){
    const host=document.querySelector('[ng-version]')
    if(!host)return
    const seen=new Set()
    let editor,upload
    function component(item){
      if(!item?.forumHttpCallService)return
      if(item.blogDataForm&&item.markdownAuthService&&typeof item.getSubmitData==='function')editor=item
      if(typeof item.fileupload==='function'&&(item.coverImageUpload||item.myUpload))upload=item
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
    const controls=host.querySelectorAll?.('app-blog-create,app-blog-editor,app-blog-edit,app-upload,form,[formcontrolname="title"],input[type=file]')||[]
    for(const node of [host,...controls]){
      view(node.__ngContext__)
      for(const read of ['getComponent','getOwningComponent']){
        try{component(window.ng?.[read]?.(node))}catch{/* A plain HTML control may have no component. */}
      }
    }
    const needUpload=action==='image'||action==='ready'&&payload.images
    if(editor&&(!needUpload||upload))return {editor,upload}
    const chunks=window.webpackChunkcommunity_forum_portal
    if(chunks&&chunks.push!==Array.prototype.push){
      try{
        chunks.push([['linkgo-'+crypto.randomUUID()],{},load=>{
          const factory=load(17705).oH4,token=load(73664).o8S
          const ref=factory(null,'LinkGo')()._modules.find(m=>m.injector.get(token,null)?.components?.length)
          for(const root of ref?.injector.get(token)?.components||[])view(root.hostView?._lView)
        }])
      }catch{/* The legacy bundle is optional while the editor is mounting. */}
    }
    return {editor,upload}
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
  let submitted=false
  try{
    const {editor,upload}=editorContext()||{}
    if(!editor){
      if(document.querySelector('a[href*="login"]')&&/登录后|请先登录/.test(document.body?.innerText))return {error:signIn}
      return {waiting:'编辑器'}
    }
    if(typeof editor.authService?.isLogin!=='function'||document.readyState==='loading')return {waiting:'账号信息'}
    if(!editor.authService.isLogin())return {error:signIn}
    if(!editor.userInfo?.uid)return {waiting:'账号信息'}
    const account=String(editor.userInfo.uid)
    if(action!=='ready'&&payload.account!==account)return {error:'当前账号已切换，请切回原账号后重试'}
    const service=editor.forumHttpCallService,md=editor.markdownAuthService
    if(action==='ready'){
      if(!service.draftBlogDataAuth||!service.getBlogInfoByIDAuth)return {waiting:'草稿服务'}
      if(payload.images&&!upload)return {waiting:'图片上传组件'}
      if(payload.images&&editor.allowImage===false)return {error:'华为开发者社区当前账号没有图片上传权限'}
      if(editor.isDraftBoxFull&&!payload.verifyOnly)return {error:'华为开发者社区草稿箱已满'}
      return {ready:true,account}
    }
    if(action==='image'){
      if(!upload||!/^data:image\/(png|jpeg|gif);base64,/i.test(payload.data))return {error:'华为开发者社区图片格式不支持'}
      const blob=await (await fetch(payload.data)).blob()
      if(!blob.size||blob.size>=5*1024*1024||payload.cover&&blob.type==='image/gif')
        return {error:'华为开发者社区图片需小于 5 MB，封面限 JPG 或 PNG'}
      const name='linkgo-'+payload.index+'.'+blob.type.split('/')[1]
      const result=await response(upload.fileupload(new File([blob],name,{type:blob.type}),name,1),true)
      const data=result.body?.result
      const url=data?.UploadFileRsp?.fileInfoList?.[0]?.fileDestUlr
      if(String(data?.resultCode)!=='0'||!validFile(url))
        return {error:'华为开发者社区未确认图片上传'}
      return {url,hash:'sha256:'+await sha(await blob.arrayBuffer())}
    }
    if(action==='verify'){
      const reply=await response(service.getBlogInfoByIDAuth({blogId:payload.id}))
      const data=reply?.result
      const issues=[]
      if(Number(reply?.code)!==0||!data)return {verified:false,detail:'平台尚未返回草稿'}
      if(String(data.blogId)!==payload.id)issues.push(data.blogId?'编号不符':'未返回编号')
      if(Number(data.status)!==0)issues.push('不是草稿状态')
      if(Number(data.editorType)!==2||typeof data.mdContent!=='string')issues.push('未读取到 Markdown')
      if(data.title!==payload.title)issues.push('标题不符')
      if(String(data.authorId)!==String(editor.userInfo.uid))issues.push('作者不符')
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
          if(!res.ok||!res.headers.get('content-type')?.startsWith('image/')||Number(res.headers.get('content-length'))>5242880)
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
    if(params.blogId||params.tid||params.title!==title||params.editorType!==2||!params.mdContent||!params.content||
      (params.coverPic||'')!==cover||params.summary!==(excerpt||'')||
      payload.urls.some(url=>!params.pictureList?.some(p=>p.filePath===url)))
      return {error:'华为开发者社区未完整转换稿件，请检查图片和正文'}
    submitted=true
    const reply=await response(service.draftBlogDataAuth(params))
    if(Number(reply?.code)!==0)return {error:reply?.code?'华为开发者社区拒绝保存草稿（'+String(reply.code).slice(0,12)+'）':pending}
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
  async function work(tab){
    let account,documentId
    async function run(action,payload){
      if(account)payload.account=account
      const page=await chrome.tabs.get(tab.id)
      if(page.pendingUrl||page.url?.split(/[?#]/)[0].replace(/\/$/,'')!==base+'create'){
        if(/login|passport|id[0-9]*\.cloud\.huawei\.com/i.test(page.pendingUrl||page.url||''))throw Error(login)
        if(action==='ready')return {waiting:'写作页'}
        throw Error('华为开发者社区写作页已变化')
      }
      const target={tabId:tab.id,...(documentId?{documentIds:[documentId]}:{})}
      const [frame]=await chrome.scripting.executeScript({target,world:'MAIN',func:allianceEditor,args:[action,payload]}).catch(()=>[])
      const result=frame?.result
      if(action==='ready'&&!result)return {waiting:'写作页'}
      if(!result||result.error)throw Error(result?.error||(action==='save'?uncertain:'华为开发者社区写作页未响应'))
      if(action==='ready'&&result.ready)documentId=frame.documentId
      if(action!=='ready'&&result.waiting)throw Error('华为开发者社区'+result.waiting+'未就绪')
      return result
    }
    for(let i=0;i<60;i++){
      await sleep(400)
      const ready=await run('ready',{images:!verifyOnly&&images.length>0,verifyOnly:!!verifyOnly})
      if(ready.ready&&ready.account){
        account=ready.account
        await bindDraftAccount('huaweidev',message.taskId,account,verifyOnly)
        break
      }
      if(i===59)throw Object.assign(Error('华为开发者社区'+(ready.waiting||'写作页')+'未就绪'),{loading:true})
    }
    async function verify(id,digest){
      report(95,'核对华为开发者社区草稿')
      let detail
      for(let i=0;i<4;i++){
        await sleep(600)
        const check=await run('verify',{id,digest,title,excerpt}).catch(error=>{
          if(error.message===login)throw error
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
    if(verifyOnly)return verify(receiptId,bodyDigest)
    let markdown=message.markdown.replace(/\r\n?/g,'\n'),html=message.html,cover=''
    let proof=markdown,coverProof=''
    const urls=[],rewrites=[]
    for(const [i,{source,marker}] of images.entries()){
      const isCover=marker===message.cover,body=markdown.includes(marker)
      if(!marker||!isCover&&!body)throw Error('华为开发者社区正文缺少图片位置')
      report(40+Math.floor(i*42/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const data=await imageData(source,{portable:true,maxBytes:5*1024*1024-1})
      const {url,hash}=await run('image',{data,index:i+1,cover:isCover})
      if(!/^sha256:[a-f0-9]{64}$/.test(hash)||!url)throw Error('华为开发者社区未确认图片上传')
      proof=proof.replaceAll(marker,hash)
      if(isCover)coverProof=hash
      if(isCover)cover=url
      if(body){
        urls.push(url)
        const address=markdownImageAddress(url)
        if(address!==url)rewrites.push([address,url])
        markdown=markdown.replaceAll(marker,()=>address)
      }
      html=html.replaceAll(marker,()=>url.replaceAll('&','&amp;'))
    }
    const digest=await imageDigest(JSON.stringify([title,proof.trimEnd(),coverProof]))
    if(markdown.length>50000)throw Error('华为开发者社区正文不能超过 50000 字符')
    if(message.cover&&!cover)throw Error('华为开发者社区未收到封面')
    report(88,'保存华为开发者社区草稿')
    const {id}=await run('save',{title,markdown,html,cover,urls,rewrites,excerpt})
    if(!validDigestId('huaweidev',id))throw Error(uncertain)
    await checkpoint(id,undefined,digest)
    return verify(id,digest)
  }
  report(34,'连接华为开发者社区')
  try{return await withDraftTab(writer,work)}
  catch(error){
    if(!error.loading)throw error
    // No upload or save was attempted during the readiness loop.
    report(35,'重新加载华为开发者社区写作页')
    return withDraftTab(writer,work)
  }
}
