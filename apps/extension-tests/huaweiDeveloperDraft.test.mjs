import test from 'node:test'
import assert from 'node:assert/strict'
import {allianceEditor,huaweiDeveloperDraft} from '../extension/huaweiDeveloperDraft.js'
import {draftLink} from '../extension/draftLinks.mjs'
import {startDelivery,deliveryStatus} from '../extension/deliveryJobs.js'

const base='https://developer.huawei.com/consumer/cn/blog/'
const writer=base+'create?editorType=2'
const id='03591609533670113',url=base+'edit?did='+id+'&editorType=2'
const content={title:'图文记录',excerpt:'样例简介',markdown:'## 采样\n\n![位置](PHOTO)\n\n    x = 1',
  html:'<h2>采样</h2><img src="PHOTO"><pre>    x = 1</pre>',cover:'COVER',
  images:[{marker:'PHOTO',source:'data:image/png;base64,YQ=='},{marker:'COVER',source:'data:image/jpeg;base64,Yg=='}]}
const host='https://communityfile-drcn.op.hicloud.com/FileServer/'
const reply=data=>({subscribe(next){queueMicrotask(()=>next(data));return {unsubscribe(){}}}})
function setup(t){
  const state={records:{},downloads:[],saves:[],uploads:[],tabs:[],reads:[],closed:[],signedIn:true,change:d=>d}
  const fetchSource=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.startsWith('data:'))return fetchSource(url,options)
    state.downloads.push(url)
    assert.ok(url.startsWith(host))
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    return new Response(url.includes('linkgo-1.')?'a':'b',{status:state.status||200,headers:{'content-type':'image/png',...state.headers}})
  })
  const service={
    draftBlogDataAuth(params){
      state.saves.push(params)
      return reply({code:0,result:{blogId:id}})
    },
    getBlogInfoByIDAuth({blogId}){
      state.reads.push(blogId)
      const original=state.saves[0]
      const data={...original,status:0,blogId:id,authorId:'author',uploadInfoList:original.pictureList}
      return reply({code:0,result:state.change(data)})
    }
  }
  const editor={forumHttpCallService:service,userInfo:{uid:'author'},authService:{isLogin:()=>state.signedIn},
    blogDataForm:{value:{title:'用户旧稿'}},draftId:'123',markdownAuthService:{
      placeholderToMarked(source,images){return source.replace('cid:pic_1',images[0]?.filePath)}
    },
    getSubmitData(){
      const form=this.blogDataForm.value,photo=this.markdownContent.match(/\]\((https:[^)]+)\)/)?.[1]
      return {title:form.title,editorType:this.editorType,summary:form.abstract,coverPic:this.coverImage?.fileDestUlr,
        blogId:this.draftId,sectionId:form.tech_classification,pictureList:photo?[{filePath:photo,fileName:'pic_1'}]:[],
        content:this.markdownHtml,mdContent:this.markdownContent.replace(photo,'cid:pic_1')}
    }}
  const upload={forumHttpCallService:service,coverImageUpload:{},fileupload(file,name,scene){
    state.uploads.push({name,scene,type:file.type})
    const fileDestUlr=(state.host||host)+name
    return reply({body:{result:{resultCode:'0',UploadFileRsp:{fileInfoList:[{fileDestUlr}]}}}})
  }}
  const root=[[editor],[upload]]
  root.push(root)
  const module={injector:{get:()=>({components:[{hostView:{_lView:root}}]})}}
  globalThis.window={webpackChunkcommunity_forum_portal:{push:entry=>entry[2](()=>({oH4:()=>()=>({_modules:[module]})}))}}
  globalThis.document={querySelector:()=>true}
  globalThis.location=new URL(writer)
  globalThis.FileReader=class{async readAsDataURL(blob){
    this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload()
  }}
  globalThis.chrome={tabs:{
    async create(tab){state.tabs.push(tab);return {id:state.tabs.length}},
    async get(n){return state.tabs[n-1]},async remove(n){state.closed.push(n)}
  },storage:{local:{
    async get(k){return {[k]:state.records[k]}},async set(delta){Object.assign(state.records,structuredClone(delta))}
  }},scripting:{executeScript:async({args,func,world})=>{
    assert.equal(func,allianceEditor)
    assert.equal(world,'MAIN')
    return [{result:await func(...args)}]
  }}}
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...a)=>timer(fn,[400,600].includes(ms)?1:ms,...a))
  t.after(()=>{for(const k of ['chrome','FileReader','window','document','location'])delete globalThis[k]})
  return {state,editor,upload,send:(job=content)=>huaweiDeveloperDraft(job,()=>{},(...proof)=>{state.proof=proof})}
}

for(const mode of ['angular views','mounted form']){
  test('Alliance can use '+mode+' after a bundle change and benign writer redirect',async t=>{
    const {state,editor,upload,send}=setup(t)
    const root={},form={},input={}
    root.querySelectorAll=()=>[form,input]
    globalThis.window={}
    globalThis.document={querySelector:selector=>selector==='[ng-version]'?root:null}
    if(mode==='angular views'){
      root.__ngContext__=[[editor],[upload]]
      root.__ngContext__.push(root.__ngContext__)
    }else window.ng={getComponent:()=>null,getOwningComponent:node=>node===form?editor:node===input?upload:null}
    globalThis.location=new URL(base+'create/?from=blog&editorType=2#top')
    chrome.tabs.get=async()=>({url:location.href})
    assert.deepEqual(await send(),{url})
    assert.equal(state.uploads.length,2)
    assert.equal(state.saves.length,1)
    assert.equal(state.tabs.length,1)
    assert.equal(editor.blogDataForm.value.title,'用户旧稿')
  })
}

test('Alliance rejects ambiguous create URLs even if the form looks ready',async t=>{
  const {state}=setup(t)
  for(const invalid of [writer+'&did=11',writer+'&editorType=2',writer+'#/edit',writer.replace('=2','=1'),
    writer.replace('.com/','.com.invalid/'),writer.replace('create','edit')]){
    globalThis.location=new URL(invalid)
    assert.ok((await allianceEditor('ready',{images:false})).error)
  }
  assert.equal(state.saves.length,0)
})

test('Alliance retries lost readiness messages, reopens a stalled editor once and never replays a lost save',async t=>{
  const {state,send}=setup(t)
  const execute=chrome.scripting.executeScript
  let probes=0
  chrome.scripting.executeScript=async params=>{
    if(params.args[0]==='ready'){
      if(++probes===1)throw Error('Frame removed')
      if(params.target.tabId===1)return [{result:{waiting:'编辑器'}}]
    }
    const result=await execute(params)
    if(params.args[0]==='save')return []
    return result
  }
  await assert.rejects(send(),/核对草稿箱/)
  assert.equal(state.saves.length,1)
  assert.equal(state.uploads.length,2)
  assert.equal(state.tabs.length,2)
  assert.deepEqual(state.closed,[1,2])
})

test('Alliance stops after a bounded wait when the editor never mounts',async t=>{
  const {state,send}=setup(t)
  window.webpackChunkcommunity_forum_portal.push=()=>{throw Error('bundle changed')}
  await assert.rejects(send(),/编辑器未就绪/)
  assert.equal(state.saves.length,0)
  assert.equal(state.uploads.length,0)
  assert.deepEqual(state.closed,[1,2])
})

test('Alliance draft links retain leading zeros and cannot refer to cloud, published or ambiguous posts',()=>{
  assert.deepEqual(draftLink('huaweidev',url+'&from=feed'),{id,url,direct:true})
  for(const invalid of [url+'&bid=3',url+'&did=4',url+'&editorType=2',url.replace('did','bid'),
    url.replace('=2','=1'),url.replace(id,'000'),url.replace(id,'-3'),url.replace('.com/','.com.evil/'),
    'https://huaweicloud.atomgit.com/creator/post?type=article&id=8'])assert.throws(()=>draftLink('huaweidev',invalid))
  assert.throws(()=>draftLink('huawei',url))
})

test('Alliance keeps the restored editor untouched and stores a separate cover, excerpt and body photo',async t=>{
  const {send,state,editor}=setup(t)
  assert.deepEqual(await send(),{url})
  assert.equal(editor.blogDataForm.value.title,'用户旧稿')
  assert.equal(editor.draftId,'123')
  assert.equal(state.saves.length,1)
  assert.equal(state.saves[0].blogId,undefined)
  assert.equal(state.saves[0].sectionId,'')
  assert.equal(state.saves[0].summary,content.excerpt)
  assert.equal(state.saves[0].coverPic,host+'linkgo-2.jpeg')
  assert.equal(state.saves[0].mdContent,content.markdown.replace('PHOTO','cid:pic_1'))
  assert.equal(state.saves[0].content,content.html.replace('PHOTO',host+'linkgo-1.png'))
  assert.equal(state.proof[0],id)
  assert.match(state.proof[2],/^[a-f0-9]{64}$/)
  assert.deepEqual(state.reads,[id])
  assert.deepEqual(state.tabs,[{url:writer,active:false}])
  assert.deepEqual(state.closed,[1])
})

test('Alliance binds the independent cover and only replaces the exact picture slots in both formats',async t=>{
  const {send,state}=setup(t)
  const [image,cover]=content.images
  for(const patch of [
    {images:[cover]},
    {images:[image]},
    {images:[image,cover,cover]},
    {images:[image,cover,{...image,marker:'unused'}]},
    {html:content.html.replace(image.marker,cover.marker)}
  ])await assert.rejects(send({...content,...patch}),/图片|配图|封面/)
  assert.deepEqual(state.tabs,[])
  assert.deepEqual(state.uploads,[])
  const intro='PHOTO [地址](COVER)\n\n'
  const lead='<p>PHOTO <a href="COVER">地址</a></p>'
  assert.deepEqual(await send({...content,markdown:intro+content.markdown,html:lead+content.html}),{url})
  assert.equal(state.saves.length,1)
  assert.equal(state.saves[0].mdContent,intro+content.markdown.replace('PHOTO','cid:pic_1'))
  assert.equal(state.saves[0].content,lead+content.html.replace('PHOTO',host+'linkgo-1.png'))
  assert.equal(state.saves[0].coverPic,host+'linkgo-2.jpeg')
  assert.equal(state.uploads.length,2)
})

test('Alliance refuses a failed or ambiguous transfer even when the response includes a prior picture URL',async t=>{
  const {send,state,upload}=setup(t)
  const photo={fileDestUlr:host+'linkgo-1.png'}
  const result={resultCode:0,UploadFileRsp:{fileInfoList:[photo]}}
  for(const patch of [
    {status:403},{ok:false},{status:206},{body:{success:false,result}},
    {body:{code:429,result}},{body:{result:{...result,UploadFileRsp:{fileInfoList:[photo,photo]}}}}
  ]){
    upload.fileupload=()=>reply({body:{result},...patch})
    await assert.rejects(send(),/未确认图片上传/)
  }
  assert.deepEqual(state.saves,[])
})

test('Alliance refuses stale IDs and data in a conflicting save or verification reply',async t=>{
  const {editor,state,send}=setup(t)
  const service=editor.forumHttpCallService
  const save=service.draftBlogDataAuth
  service.draftBlogDataAuth=()=>reply({code:0,success:false,result:{blogId:id}})
  await assert.rejects(send(),/核对草稿箱/)
  assert.equal(state.proof,undefined)
  assert.deepEqual(state.reads,[])
  service.draftBlogDataAuth=save
  const read=service.getBlogInfoByIDAuth
  service.getBlogInfoByIDAuth=data=>({subscribe(next){
    return read(data).subscribe(value=>next({...value,statusCode:503}))
  }})
  await assert.rejects(send(),/核对草稿箱/)
  assert.equal(state.proof[0],id)
  service.getBlogInfoByIDAuth=read
  assert.deepEqual(await send({title:content.title,excerpt:content.excerpt,verifyOnly:true,receiptId:id,bodyDigest:state.proof[2]}),{url})
  assert.equal(state.saves.length,1)
})

test('Alliance requires a whole response for every downloaded photo even if partial bytes match',async t=>{
  const {send,state}=setup(t)
  state.status=206
  await assert.rejects(send(),/尚未读回全部配图/)
  const check={title:content.title,excerpt:content.excerpt,verifyOnly:true,receiptId:id,bodyDigest:state.proof[2]}
  state.status=200
  state.headers={'content-range':'bytes 0-0/3'}
  await assert.rejects(send(check),/尚未读回全部配图/)
  state.headers={}
  assert.deepEqual(await send(check),{url})
  assert.equal(state.saves.length,1)
  assert.equal(state.uploads.length,2)
})

test('Alliance verifies photo and cover bytes across renewed URLs and never reuploads on recovery',async t=>{
  const {send,state}=setup(t)
  state.change=data=>({...data,uploadInfoList:data.uploadInfoList.map(p=>({...p,filePath:p.filePath+'?renew=1'})),coverPic:data.coverPic+'?renew=2'})
  assert.deepEqual(await send(),{url})
  assert.deepEqual(state.downloads,[host+'linkgo-1.png?renew=1',host+'linkgo-2.jpeg?renew=2'])
  assert.deepEqual(await send({title:content.title,excerpt:content.excerpt,verifyOnly:true,receiptId:id,
    bodyDigest:state.proof[2],images:[{source:'invalid'}]}),{url})
  assert.equal(state.saves.length,1)
  assert.equal(state.uploads.length,2)
  assert.deepEqual(state.reads,[id,id])
})

test('Alliance accepts a text-only article and does not invent a cover or summary',async t=>{
  const {send,state}=setup(t)
  assert.deepEqual(await send({title:'纯文字',markdown:'段落',html:'<p>段落</p>'}),{url})
  assert.equal(state.saves[0].summary,'')
  assert.equal(state.saves[0].coverPic,undefined)
  assert.deepEqual(state.downloads,[])
})

test('Alliance detects a missing excerpt without resaving the article',async t=>{
  const {send,state}=setup(t)
  state.change=data=>({...data,summary:''})
  assert.deepEqual(await send(),{url,excerptMismatch:true})
  assert.equal(state.saves.length,1)
})

test('Alliance refuses an unrelated reply or a cover, picture or Markdown change on readback',async t=>{
  const {send,state}=setup(t)
  await send()
  for(const changes of [{blogId:'99'},{authorId:'else'},{status:1},{title:'不同'},{editorType:1},{coverPic:''},
    {mdContent:'## 采样'},{uploadInfoList:[]},{coverPic:host+'linkgo-1.png'},
    {uploadInfoList:[{fileName:'pic_1',filePath:host+'linkgo-2.jpeg'}]},{coverPic:'https://unrelated.example/pic.png'}]){
    state.change=data=>({...data,...changes})
    await assert.rejects(send({...content,verifyOnly:true,receiptId:id,bodyDigest:state.proof[2]}),/核对草稿箱/)
  }
  assert.equal(state.saves.length,1)
  assert.equal(state.uploads.length,2)
  assert.ok(state.downloads.every(url=>url.startsWith(host)))
})

test('Alliance validates login and upload destination before submitting',async t=>{
  const {send,state}=setup(t)
  state.signedIn=false
  await assert.rejects(send(),/请登录华为开发者社区/)
  assert.equal(state.uploads.length,0)
  state.signedIn=true
  state.host='https://unrelated.example/'
  await assert.rejects(send(),/未确认图片上传/)
  await assert.rejects(send({...content,verifyOnly:true}),/校验记录/)
  await assert.rejects(send({...content,title:'文'.repeat(121)}),/标题/)
  await assert.rejects(send({...content,excerpt:'文'.repeat(201)}),/简介/)
  await assert.rejects(send({title:'纯文字',html:'<p>正文</p>',images:[],markdown:'文'.repeat(50001)}),/50000/)
  assert.equal(state.saves.length,0)
})

test('Alliance leaves an inactive Angular app alone even if a fallback bundle is present',async t=>{
  const {state}=setup(t)
  const hidden={closest:()=>hidden}
  globalThis.document={querySelectorAll:()=>[hidden],querySelector:()=>null}
  assert.deepEqual(await allianceEditor('ready',{images:true}),{waiting:'编辑器'})
  assert.equal(state.uploads.length,0)
  assert.equal(state.saves.length,0)
})

test('Alliance does not submit a truncated Markdown conversion even when the image list is intact',async t=>{
  const {send,editor,state}=setup(t)
  const getSubmitData=editor.getSubmitData
  editor.getSubmitData=function(){
    const params=getSubmitData.call(this)
    params.mdContent=params.mdContent.slice(0,-5)
    return params
  }
  await assert.rejects(send(),/未完整转换/)
  assert.equal(state.uploads.length,2)
  assert.equal(state.saves.length,0)
})

test('Alliance checks that the writer still belongs to the same user after serialization',async t=>{
  const {send,editor,state}=setup(t)
  const serialize=editor.getSubmitData
  editor.getSubmitData=function(){
    const result=serialize.call(this)
    editor.userInfo.uid='changed'
    return result
  }
  await assert.rejects(send(),/账号已切换/)
  assert.equal(state.saves.length,0)
})

for(const interruption of ['image','verify'])test('Alliance rejects a different user after reconnect during '+interruption,async t=>{
  const {state,editor,send}=setup(t)
  const execute=chrome.scripting.executeScript
  chrome.scripting.executeScript=async params=>{
    if(params.args[0]===interruption&&state.tabs.length===1&&(interruption==='verify'||params.args[1].index===2)){
      editor.userInfo.uid='changed'
      return []
    }
    return execute(params)
  }
  await assert.rejects(send({...content,taskId:'switch-'+interruption}),/账号已切换/)
  assert.equal(state.uploads.length,interruption==='verify'?2:1)
  assert.equal(state.saves.length,interruption==='verify'?1:0)
  assert.equal(state.reads.length,0)
  if(interruption==='verify')assert.equal(state.proof[0],id)
})

test('Alliance does not interpret a missing draft state as a successful readback',async t=>{
  const {send,state}=setup(t)
  state.change=data=>({...data,status:null})
  await assert.rejects(send(),/草稿状态/)
  assert.equal(state.proof[0],id)
  assert.equal(state.saves.length,1)
})

test('Alliance refuses to retry under a different account before uploading any files',async t=>{
  const {send,state,editor}=setup(t)
  const job={...content,taskId:'alliance-account'}
  state.host='https://unrelated.example/'
  await assert.rejects(send(job),/未确认图片上传/)
  editor.userInfo.uid='another'
  await assert.rejects(send(job),/账号已切换/)
  assert.equal(state.uploads.length,1)
  assert.equal(state.saves.length,0)
  assert.doesNotMatch(JSON.stringify(state.records),/author|another/)
})

test('Alliance resumes only its own saved ID and digest after a stalled readback, even on stale retry',async t=>{
  const {state}=setup(t),origin='http://localhost:5176'
  const job={...content,taskId:'alliance-resume',platform:'huaweidev'}
  const run=async opts=>{
    await startDelivery({...job,...opts},origin,huaweiDeveloperDraft,{waitForResult:true})
    return (await deliveryStatus(job,origin)).result
  }
  state.change=data=>({...data,mdContent:'loading'})
  assert.equal((await run({attempt:'first'})).hasDraftId,true)
  state.change=data=>data
  assert.deepEqual(await run({attempt:'second',confirmedNoDraft:true,receiptId:'123',images:[]}),{url})
  assert.equal(state.saves.length,1)
  assert.equal(state.uploads.length,2)
  assert.ok(state.reads.every(value=>value===id))
  assert.doesNotMatch(JSON.stringify(state.records),/用户旧稿|样例简介|采样|base64/)
})

test('Alliance Markdown protects a table slot while the native image list and cover use the returned file paths',async t=>{
  const {send,state,editor}=setup(t)
  const prefix=host+'set(a|b)/'
  state.host=prefix
  const job={...content,markdown:'| 记录 | 数值 |\n|---|---|\n| ![图](PHOTO) | 0 |'}
  let input
  const serialize=editor.getSubmitData
  editor.getSubmitData=function(){input=this.markdownContent;return serialize.call(this)}
  assert.deepEqual(await send(job),{url})
  assert.equal(input,job.markdown.replace('PHOTO',host+'set%28a%7Cb%29/linkgo-1.png'))
  assert.equal(state.saves.length,1)
  assert.equal(state.saves[0].pictureList[0].filePath,prefix+'linkgo-1.png')
  assert.equal(state.saves[0].coverPic,prefix+'linkgo-2.jpeg')
  assert.ok(state.downloads.every(item=>item.startsWith(prefix)))
})
