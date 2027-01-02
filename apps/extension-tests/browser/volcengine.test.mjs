import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'

const origin='https://developer.volcengine.com'
const entry='/articles/draft'
const id='7718063042159003217'
const author='7400219387058210401'
const address=origin+entry+'/'+id
const post={taskId:'volc-original',platform:'volcengine',title:'写作页状态与草稿',markdown:'## 章节\n\n~~~ts\nconst day = 1\n~~~\n\n末段',excerpt:'一段摘要',images:[]}
const ok=data=>({json:{err_no:0,data}})
const identity=user_id=>ok({user_id})
async function writer(t,mode){
  const writes=[],readbacks=[],sessions=[],uploads=[],commits=[]
  let homeChecks=0,context
  const imageService='imagex.bytedanceapi.com',node='images.bytedtos.com'
  const object=n=>'tos-cn-i-tlddhu82om/'+n
  const client=await browserWriter(t,{origin,apiHosts:[imageService,node],pages:url=>{
    if([entry,'/'].includes(url.pathname))return '<main>开发者社区</main>'
  },api:async({url,method,headers,body})=>{
    if(url.hostname===imageService){
      if(url.searchParams.get('Action')==='ApplyImageUpload'){
        const key=String(uploads.length+1)
        return {json:{Result:{UploadAddress:{SessionKey:key,StoreInfos:[{Auth:'local',StoreUri:object(key)}],UploadHosts:[node]}}}}
      }
      assert.equal(url.searchParams.get('Action'),'CommitImageUpload')
      const Uri=object(url.searchParams.get('SessionKey'))
      commits.push(Uri)
      const item={Uri,UriStatus:2000}
      if(mode==='commitFailed'&&commits.length===2)item.Error={Code:'Denied'}
      return {json:{Result:{Results:[item]}}}
    }
    if(url.hostname===node){
      assert.equal(method,'PUT')
      uploads.push(body.readUInt32BE(16)-128)
      if(uploads.length===2&&mode==='putFailed')return {type:'text/plain',text:'<html>login</html>'}
      return {json:{code:2000,data:{size:body.length,crc32:headers['content-crc32']}}}
    }
    if(url.pathname==='/api/fe/v1/image/get-token')return ok({access_key_id:'test',secret_access_key:'test',session_token:'test'})
    if(url.pathname==='/api/fe/v1/image/get-url')return ok({main_url:'https://p3-volc-community-sign.byteimg.com/'+url.searchParams.get('uri')})
    const from=new URL(headers.referer||origin).pathname
    if(url.pathname==='/api/fe/v1/user'){
      assert.equal(method,'GET')
      sessions.push(from)
      if(from==='/'){
        homeChecks++
        if(mode==='frozenWriter'){
          const writer=context.pages().find(page=>page.url()===origin+entry)
          assert.ok(writer)
          const channel=await context.newCDPSession(writer)
          await channel.send('Page.setWebLifecycleState',{state:'frozen'})
        }
        if(mode==='homeUnavailable')return {status:502}
        if(mode==='bothGuest')return identity(0)
        return identity(author)
      }
      assert.equal(from,entry)
      if(mode==='gateway')return {status:500}
      if(mode==='nestedProfile')return ok({user_id:author,error_code:429})
      if(mode==='handoff'||mode==='frozenWriter')return identity(homeChecks?author:'0')
      if(['conflict','bothGuest','homeUnavailable'].includes(mode))return identity('0')
      if(mode==='staleProfile')return {json:{err_no:0,message:'需要安全验证',data:{user_id:author}}}
      if(mode==='throttledProfile')return {json:{err_no:0,statusCode:503,errorCode:429,errorMsg:'请重新登录',data:{user_id:author}}}
      if(mode==='broken'&&!homeChecks)return {type:'text/html',text:'<html>temporary outage</html>'}
      if(mode==='challenge')return {type:'text/html',text:'<div>需要安全验证</div>'}
      if(mode==='backoff')return {status:503,headers:{'Retry-After':'20'}}
      if(mode==='guest')return {status:401}
      if(['numericOwner','ownerChanged'].includes(mode)){
        const numeric=mode==='ownerChanged'&&sessions.length>1?'7400219387058210402':author
        return {text:'{"err_no":0,"data":{"user_id":'+numeric+'}}'}
      }
      if(mode==='switch'&&sessions.length>1)return identity('7400219387058210402')
      return identity(author)
    }
    assert.equal(from,entry)
    assert.equal(method,'POST')
    if(url.pathname==='/proxy_tech_api/v1/draft/publish'){
      writes.push(JSON.parse(body).article_info)
      if(mode==='saveError')return {status:502}
      if(mode==='nestedReceipt')return ok({article_info:{draft_id:id,errors:{service:'failed'}}})
      if(mode==='failedEnvelope')return {json:{err_no:0,success:false,data:{article_info:{draft_id:id}}}}
      if(mode==='staleReceipt')return {json:{err_no:0,statusCode:503,data:{article_info:{draft_id:id}}}}
      if(mode==='numeric')return {text:'{"err_no":0,"data":{"article_info":{"draft_id":'+id+'}}}'}
      return ok({article_info:{draft_id:id}})
    }
    assert.equal(url.pathname,'/proxy_tech_api/v1/draft/get')
    readbacks.push(JSON.parse(body).draft_id)
    if(mode==='readError'&&readbacks.length===1)return {status:502}
    const data={...writes[0],draft_id:id,user_id:mode==='wrongAuthor'?'1001':author}
    if(mode==='nestedRead'&&readbacks.length===1)return ok({...data,success:'false'})
    if(mode==='staleRead'&&readbacks.length===1)return {json:{err_no:0,errors:['gateway'],data}}
    if(mode==='numericOwner')return {text:JSON.stringify({err_no:0,data}).replace('"'+author+'"',author)}
    return mode==='numeric'?{text:JSON.stringify({err_no:0,data}).replace('"'+id+'"',id)}:ok(data)
  }})
  context=client.context
  return {...client,writes,readbacks,sessions,uploads,commits}
}
for(const mode of ['putFailed','commitFailed'])test('Volcengine / ImageX resumes at picture two after '+mode,async t=>{
  const {deliver,pictures,restart,writes,uploads,commits}=await writer(t,mode)
  const draft={...post,images:pictures.slice(0,2),markdown:'第一段\n\n![甲](picture-0)\n\n第二段\n\n![乙](picture-1)'}
  const result=await deliver(draft)
  assert.match(result.error||'',/第 2\/2 张图片/)
  assert.deepEqual(uploads,[0,1])
  assert.equal(commits.length,mode==='putFailed'?1:2)
  assert.equal(writes.length,0)
  await restart()
  const next=await deliver(draft)
  assert.equal(next.url,address,JSON.stringify(next))
  assert.deepEqual(uploads,[0,1,1])
  assert.equal(writes.length,1)
  assert.match(writes[0].content,/tlddhu82om\/1.*第二段.*tlddhu82om\/3/s)
})
test('Volcengine / a frozen writer is replaced before any content is sent',async t=>{
  const {deliver,writes,readbacks,sessions,visits}=await writer(t,'frozenWriter')
  const result=await deliver(post)
  assert.equal(result.url,address,JSON.stringify({result,sessions,visits}))
  assert.equal(visits.filter(path=>path===entry).length,2)
  assert.equal(sessions.filter(path=>path==='/').length,1)
  assert.equal(writes.length,1)
  assert.equal(writes[0].content,post.markdown)
  assert.deepEqual(readbacks,[id])
})
for(const mode of ['gateway','handoff','broken','numeric','numericOwner','readError'])test('Volcengine / packaged extension confirms a single draft after '+mode,async t=>{
  const {deliver,writes,readbacks,sessions}=await writer(t,mode)
  const result=await deliver(post)
  assert.equal(result.url,address,JSON.stringify({result,sessions,readbacks}))
  assert.equal(writes.length,1)
  assert.equal(writes[0].content,post.markdown)
  assert.equal(writes[0].summary,post.excerpt)
  assert.equal(readbacks.length,mode==='readError'?2:1)
  assert.ok(readbacks.every(n=>n===id))
  if(mode==='gateway')assert.equal(sessions.filter(s=>s==='/').length,2)
  if(['handoff','broken'].includes(mode))assert.deepEqual(sessions.slice(-3),['/',entry,entry])
})
for(const mode of ['backoff','conflict','guest','switch','ownerChanged','challenge','staleProfile','throttledProfile','bothGuest','homeUnavailable','nestedProfile'])test('Volcengine / packaged extension distinguishes '+mode+' without submitting',async t=>{
  const {deliver,writes,sessions,readbacks}=await writer(t,mode)
  const result=await deliver(post)
  assert.equal(writes.length,0,JSON.stringify({result,sessions}))
  assert.equal(readbacks.length,0)
  if(['backoff','challenge','staleProfile','throttledProfile','nestedProfile'].includes(mode))assert.deepEqual(sessions,[entry])
  if(mode==='ownerChanged')assert.match(result.error||'',/已切换/)
  if(['guest','bothGuest'].includes(mode))assert.match(result.error||'',/请登录火山引擎/)
  else assert.doesNotMatch(result.error||'',/请登录/)
  assert.match(result.error||'',/403|503|稍后|切换|请登录/)
})
for(const mode of ['staleRead','nestedRead'])test('Volcengine / packaged extension rechecks only the confirmed ID after a '+mode,async t=>{
  const {deliver,writes,readbacks}=await writer(t,mode)
  const result=await deliver(post)
  assert.match(result.error||'',/核对平台草稿箱/)
  assert.deepEqual(readbacks,[id])
  assert.equal((await deliver(post)).url,address)
  assert.deepEqual(readbacks,[id,id])
  assert.equal(writes.length,1)
})
for(const mode of ['saveError','failedEnvelope','staleReceipt','wrongAuthor','nestedReceipt'])test('Volcengine / packaged extension never resends on '+mode,async t=>{
  const {deliver,writes,readbacks}=await writer(t,mode)
  for(let i=0;i<2;i++){
    const result=await deliver(post)
    assert.ok(!result.url,JSON.stringify({result,writes,readbacks}))
    assert.match(result.error||'',/核对平台草稿箱|账号不符|作者不符/)
    assert.equal(writes.length,1)
    if(mode!=='wrongAuthor')assert.equal(readbacks.length,0)
  }
})
