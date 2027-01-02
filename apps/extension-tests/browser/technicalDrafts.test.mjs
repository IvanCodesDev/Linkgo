import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'
import {chooseTargets} from './articleFlow.mjs'
import {infoqSite} from './infoqWriter.mjs'
import {huaweiSite} from './huaweiWriter.mjs'
import {title,excerpt,order,longOrder,resumedUploads,checkLongContent,technicalPost,uploadNumber} from './technicalPost.mjs'
const primeOrigin='https://dev.primebot.com'
const oscOrigin='https://my.oschina.net'
const submitted='/submit/article?source=learn'
const primeId='draft_203'
const oscId='7410382050908812571'
const ctoOrigin='https://blog.51cto.com'
const ctoId='7362501234919125637'
const ctoAddress=ctoOrigin+'/blogger/draft/'+ctoId

function checkSaved(log,platform,long=false){
  assert.equal(log.writes.length,1)
  const post=log.writes[0]
  const body=platform==='primebot'?post.body:post.content
  assert.equal(post.title,title)
  assert.equal(platform==='51cto'?post.abstract:post.summary,excerpt)
  assert.doesNotMatch(body,/linkgoasset|data:image|blob:/)
  assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),long?longOrder:order)
  if(long)checkLongContent(body)
  assert.match(body,/步骤.*首图.*校对.*if saved:\n    check\(\).*参考资料.*结束段落/s)
  if(platform==='primebot'){
    assert.equal(post.publishStatus,'draft')
    assert.match(post.coverUrl,/image-0\.png/)
  }else if(platform==='51cto'){
    assert.equal(post.did,'')
    assert.equal(post.blog_id,'')
  }else assert.equal(post.privacy,true)
}
function primeSite(log,opts){
  const endpoint='/api/member/learn/contents'
  return {origin:primeOrigin,pages(url){
    if(url.pathname!=='/submit/article'||url.search!=='?source=learn')return
    return '<meta http-equiv="Content-Security-Policy" content="connect-src \'self\'"><h1>投稿</h1><script>'+
      'const login=()=>window.__QIYUAN_USER__={userId:"local-user"};'+(opts.cold?'setTimeout(login,1600)':'login()')+';'+
      'window.__QIYUAN_API__=async(path,options)=>{const form=options.body instanceof FormData;'+
      'const body=form?options.body:JSON.stringify(options.body);'+
      'const response=await fetch(path,{method:options.method,body});const result=await response.json();'+
      'if(result.switch)window.__QIYUAN_USER__={userId:"other"};return result}</script>'
  },api(req){
    const path=req.url.pathname
    if(path.startsWith('/api/member/learn/upload/')){
      assert.equal(req.method,'POST')
      const i=uploadNumber(req)
      log.uploads.push(i)
      if(opts.fail&&i===(opts.long?9:1))return {json:{code:500,msg:'测试断线'}}
      const asset='/image-'+(opts.duplicate&&i===1?0:i)+'.png'+(opts.rotating?'?signature=s'+i:'')
      if(opts.conflict==='uploadNested'&&i===1)return {json:{code:200,data:{url:asset,error_code:'503'}}}
      return {json:{code:200,data:{url:asset,width:128+i,height:120},switch:opts.switched&&i===1,
        ...(opts.conflict==='upload'&&i===1?{statusCode:503}:{})}}
    }
    if(req.method==='POST'){
      assert.equal(path,endpoint)
      log.writes.push(JSON.parse(req.body))
      if(opts.conflict==='saveNested')return {json:{code:200,data:{contentId:primeId,errors:{draft:'uncertain'}}}}
      return {json:{code:200,data:{contentId:primeId},...(opts.conflict==='save'?{ok:false}:{})}}
    }
    assert.equal(req.method,'GET')
    assert.equal(path,endpoint+'/'+primeId)
    log.reads.push(primeId)
    const saved=log.writes[0]
    const post={...saved,contentId:primeId}
    if(opts.readError)post.ok=false
    if(opts.shiftCell)post.body=post.body.replace('首图</td><td>','</td><td>首图')
    if(opts.emptyLink)post.body=post.body.replace('参考资料</a>','</a>参考资料')
    if(opts.hiddenRow)post.body=post.body.replace('<tr>','<tr hidden>')
    if(opts.swap)post.body=post.body.replace(/image-([12])\.png/g,(_,i)=>'image-'+(3-Number(i))+'.png')
    if(opts.changeCover)post.coverUrl='/image-2.png'
    if(opts.published)Object.assign(post,{publishStatus:'published',auditStatus:'draft'})
    if(opts.move)post.body=post.body.replace('参考资料</a></p><p>','参考资料</a></p><p>结束段落').replace('<p>结束段落</p>','<p></p>')
    if(opts.stub)post.body=post.body.replace(/src="[^"]+"/,'src="#"')
    if(opts.rotating){
      post.body=post.body.replaceAll('?signature=s','?signature=t')
      post.coverUrl=post.coverUrl.replace('?signature=s','?signature=t')
    }
    return {json:{code:200,data:post}}
  }}
}
function oscSite(log,opts){
  const cors={'Access-Control-Allow-Origin':oscOrigin,'Access-Control-Allow-Credentials':'true',
    'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'GET, POST, OPTIONS'}
  const respond=(result,extra={})=>({headers:cors,json:{success:true,result},...extra})
  const editor='/u/123/blog/ai-write/draft/'+oscId
  return {origin:oscOrigin,fixture:opts.virtual?'./oscFixture.js':undefined,apiHosts:['apiv1.oschina.net'],pages(url){
    if(url.pathname==='/')return '<main>写作</main>'
    if(url.pathname!==editor)return
    log.reads.push(oscId)
    if(opts.reload&&log.reads.length===1)return '<input id="title"><textarea class="article"></textarea>'+
      '<script>setTimeout(()=>location.reload(),1000)</script>'
    if(opts.cold&&log.reads.length===1)return '<input id="title"><textarea class="article"></textarea>'
    const post=log.writes[0]
    if(opts.virtual)return '<input id="title" value="'+title+'"><main></main>'+
      '<script>window.markdown='+JSON.stringify(post.content)+'</script><script src="/writer.js"></script>'
    return '<input id="title" value="'+title+'"><textarea class="article"></textarea>'+
      '<script>document.querySelector("textarea").value='+JSON.stringify(post.content)+'</script>'
  },api(req){
    const path=req.url.pathname
    if(req.method==='OPTIONS')return {headers:cors}
    if(path.endsWith('/user/myDetails')){
      assert.equal(req.method,'GET')
      log.sessions=(log.sessions||0)+1
      if(opts.accountConflict&&log.sessions===1)
        return {headers:cors,json:{success:true,result:{userId:'456'},statusCode:opts.accountConflict}}
      if(opts.nestedAccount&&log.sessions===1)return respond({userId:'456',error_code:'503'})
      if(opts.lateSwitch&&log.reads.length&&++opts.readChecks>=2)return respond({userId:'456'})
      if(opts.busy&&log.sessions===1)return {headers:cors,status:503}
      if(opts.partialAccount&&log.sessions===1)return respond({userId:'456'},{status:206})
      if(opts.accountCode&&log.sessions===2)return {headers:cors,json:{success:false,code:opts.accountCode}}
      if(opts.pause)return {json:{success:true,result:{userId:'123'}},
        status:503,headers:{...cors,'Access-Control-Expose-Headers':'Retry-After','Retry-After':'60'}}
      return respond({userId:opts.switched&&log.uploads.includes(1)?'456':'123'})
    }
    if(path.endsWith('/uploadDetail')){
      assert.equal(req.method,'POST')
      const i=uploadNumber(req)
      log.uploads.push(i)
      if(opts.imageConflict&&i===1)return respond({url:'/image-1.png',ok:false})
      if(opts.nestedImage&&i===1)return respond({url:'/image-1.png',errors:{file:'not saved'}})
      if(opts.fail&&i===(opts.long?9:1))return {headers:cors,status:503}
      return respond({url:'/image-'+(opts.duplicate&&i===1?0:i)+'.png'})
    }
    assert.equal(req.method,'POST')
    assert.ok(path.endsWith('/api/draft/save_draft'))
    const draft=JSON.parse(req.body)
    assert.equal(draft.user,123)
    log.writes.push(draft)
    if(opts.saveConflict)return {headers:cors,json:{success:true,errCode:503,result:{id:oscId}}}
    if(opts.nestedSave)return respond({id:oscId,error:{message:'not confirmed'}})
    if(opts.partial)return respond({id:oscId},{status:206})
    if(opts.envelope)return respond(null,{json:{success:'false',result:{id:oscId}}})
    if(opts.numeric)return respond(null,{text:'{"success":true,"result":{"id":'+oscId+'}}'})
    return respond({id:oscId})
  }}
}
function ctoSite(log,opts){
  const writer='/blogger/publish'
  const form='<meta name="csrf-token" content="mock-form"><form><input id="title" placeholder="标题">'+
    '<input type="hidden" name="uid" value="3141"><textarea id="content"></textarea></form>'
  let config=0
  return {origin:ctoOrigin,pages(url){
    if(url.pathname===writer){
      config=log.uploads.length&&log.uploads[0]===0?(opts.long?9:1):0
      return form+(opts.switchOnSecond?'<script>const send=window.fetch;window.fetch=async function(path,opts){'+
        'const response=await send(path,opts);if(String(path).endsWith("/put/1"))document.querySelector("[name=uid]").value="4321";return response}</script>':'')
    }
    if(url.pathname==='/creative-center/draft'){
      const href=opts.wrongId?ctoAddress+'1':ctoAddress
      return '<a href="'+href+'">'+title+'</a>'+(opts.ambiguous?'<a href="'+href+'2">'+title+'</a>':'')
    }
    if(url.href===ctoAddress||url.href===ctoAddress+'1'){
      log.reads.push(url.href)
      const draft=log.writes[0]
      return form+'<script>document.querySelector("#title").value='+JSON.stringify(draft.title)+';'+
        'document.querySelector("#content").value='+JSON.stringify(draft.content)+';'+
        (opts.changedUser?'document.querySelector("[name=uid]").value="4444";':'')+'</script>'
    }
  },api(req){
    const path=req.url.pathname
    if(req.method==='GET'&&path==='/')return {type:'text/html',text:'<main>51CTO</main>'}
    assert.equal(req.method,'POST',path)
    if(path==='/getUploadSign')return {json:{code:0,data:{sign:'local'},...(opts.invalidSign?{errorCode:429}:{})}}
    if(path==='/getUploadConfig'){
      const n=config++
      const key='images/image-'+(opts.repeatKey&&n===1?0:n)+'.png'
      return {json:{code:0,...(opts.invalidConfig?{statusCode:503}:{}),
        data:{url:ctoOrigin+'/put/'+n,fields:{key,policy:'local','x-amz-signature':'test'},
          ...(opts.staleConfig?{errors:{file:'temporary'}}:{})}}}
    }
    if(path.startsWith('/put/')){
      const index=uploadNumber(req)
      log.uploads.push(index)
      if(opts.storagePage&&index===1)return {type:'text/html',text:'<html><form>登录</form></html>'}
      if(opts.storageError&&index===1)return {type:'text/plain',text:'{"errors":{"file":"temporary"}}'}
      if(opts.storageKey&&index===1)return {type:'application/xml',text:'<PostResponse><Key>images/image-0.png</Key></PostResponse>'}
      if(opts.xml)return {type:'application/xml',status:201,text:'<PostResponse xmlns="urn:test"><Key>images/image-'+index+'.png</Key></PostResponse>'}
      if(opts.invalidStorage&&path.endsWith('/1'))return {json:{success:false}}
      if(opts.fail&&path.endsWith(opts.long?'/9':'/1'))return {status:503}
      return {status:204}
    }
    assert.equal(path,'/blogger/draft')
    log.writes.push(Object.fromEntries(new URLSearchParams(req.body.toString())))
    if(opts.partial)return {status:206,json:{status:1,data:{did:ctoId}}}
    if(opts.conflict)return {json:{status:1,success:false,data:{did:ctoId}}}
    if(opts.staleId)return {json:{status:1,data:{did:ctoId,errorCode:503}}}
    if(opts.errorMap)return {json:{status:1,data:{did:ctoId,errors:{save:'temporary'}}}}
    if(opts.xml)return {json:{status:1,data:{did:ctoId,errors:[]},error:{}}}
    if(opts.numeric)return {text:'{"status":1,"data":{"did":'+ctoId+'}}'}
    if(opts.missingId)return {json:{status:1,data:{}}}
    if(opts.lost)return {partial:true}
    if(opts.socket)return {disconnect:true}
    return {json:{status:1,data:{did:ctoId}}}
  }}
}
async function setup(t,platform,opts={}){
  const log={uploads:[],writes:[],reads:[]}
  const site={primebot:primeSite,oschina:oscSite,'51cto':ctoSite}[platform]
  const client=await browserWriter(t,site(log,opts))
  return {client,log,post:technicalPost(client,platform,opts.long)}
}

test('Workbench / fifteen pictures survive four different interruptions on the first submission',async t=>{
  const cto={uploads:[],writes:[],reads:[]},osc={uploads:[],writes:[],reads:[]}
  // Lost save response, partial profile, deferred preview and a remounted
  // editor. Each writer must resolve its own state within the same job.
  const client=await browserWriter(t,{...ctoSite(cto,{lost:true}),options:{bundled:true},
    imageHosts:['mmbiz.qpic.cn'],otherSites:[oscSite(osc,{partialAccount:true}),
      infoqSite({viewportSlots:[10]}),huaweiSite({mode:'remount before upload'})]})
  const {page,events}=client
  const order=Array.from({length:15},(_,i)=>i)
  const images=order.map(i=>'第 '+(i+1)+' 段\n\n![图'+i+'](https://mmbiz.qpic.cn/image-'+i+'.png?sig=private)')
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText(images.join('\n\n')+'\n\n结束段落。')
  await chooseTargets(page,['51cto','infoq','huawei','oschina'])
  const statuses=page.locator('.delivery-status')
  await statuses.filter({hasText:/^(已建稿|保存待确认|需要处理|需登录|平台拒绝|编辑器未就绪)$/})
    .nth(3).waitFor({timeout:170000}).catch(async error=>{
      client.assertHealthy()
      throw Error(await page.locator('.delivery-list').innerText(),{cause:error})
    })
  assert.equal(await statuses.filter({hasText:'已建稿'}).count(),4,await page.locator('.delivery-list').innerText())
  client.assertHealthy()
  assert.deepEqual(cto.reads,[ctoAddress])
  assert.deepEqual(osc.reads,[oscId])
  assert.deepEqual(events.filter(e=>'visited' in e).map(e=>e.visited),[10])
  assert.ok(events.some(e=>e.remount))
  assert.deepEqual(events.filter(e=>'upload' in e&&'hidden' in e).map(e=>e.upload),order.toReversed())
  for(const actual of [cto.uploads,osc.uploads,events.filter(e=>e.method==='picker').map(e=>e.upload)])
    assert.deepEqual(actual,order)
  assert.deepEqual([cto.writes.length,osc.writes.length],[1,1])
  const drafts=events.filter(e=>e.saved).map(e=>e.saved.markdown??e.saved)
  assert.equal(drafts.length,2)
  for(const body of [...drafts,cto.writes[0].content,osc.writes[0].content]){
    assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),order)
    assert.doesNotMatch(body,/sig=private|_linkgo|blob:|linkgoasset/)
  }
})

for(const platform of ['primebot','oschina','51cto'])test(platform+' / long manuscript interrupted at picture ten resumes after restarting Chromium',async t=>{
  const opts={long:true,fail:true}
  const {client,post,log}=await setup(t,platform,opts)
  const interrupted=await client.deliver(post)
  assert.ok(interrupted.error,JSON.stringify(interrupted))
  assert.equal(log.writes.length,0)
  assert.deepEqual(log.uploads,resumedUploads.slice(0,10))
  opts.fail=false
  await client.restart()
  if(platform==='51cto')opts.lost=true
  const result=await client.deliver(post)
  assert.ok(result.url,JSON.stringify(result))
  checkSaved(log,platform,true)
  assert.deepEqual(log.uploads,resumedUploads)
  assert.equal(log.reads.length,1)
})

for(const platform of ['primebot','oschina']){
  const url=platform==='primebot'?primeOrigin+submitted+'&edit='+primeId:oscOrigin+'/u/123/blog/ai-write/draft/'+oscId
  test(platform+' / resumes an interrupted upload and preserves a repeated image in a technical article',async t=>{
    const opts={fail:true}
    const {client,log,post}=await setup(t,platform,opts)
    const interrupted=await client.deliver(post)
    assert.ok(interrupted.error,JSON.stringify(interrupted))
    assert.deepEqual(log.uploads,[0,1])
    assert.equal(log.writes.length,0)
    await client.restart()
    opts.fail=false
    const result=await client.deliver(post)
    assert.equal(result.url,url,JSON.stringify({result,log}))
    assert.deepEqual(log.uploads,[0,1,1,2])
    checkSaved(log,platform)
    assert.ok(log.reads.length)
  })
  for(const issue of ['switched','duplicate'])test(platform+' / stops before saving on '+issue+' during the upload',async t=>{
    const opts={[issue]:true}
    const {client,log,post}=await setup(t,platform,opts)
    const result=await client.deliver(post)
    assert.equal(log.writes.length,0,JSON.stringify(result))
    assert.match(result.error,issue==='switched'?/账号已切换/:/地址重复/)
    assert.deepEqual(log.uploads,[0,1])
    opts[issue]=false
    const retried=await client.deliver(post)
    assert.equal(retried.url,url,JSON.stringify(retried))
    checkSaved(log,platform)
    assert.equal(log.uploads.filter(i=>i===1).length,2)
  })
}
for(const issue of ['swap','changeCover','move','stub','published','readError','shiftCell','emptyLink','hiddenRow'])
test('primebot / original draft is rechecked after '+issue+' without another upload',async t=>{
  const opts={[issue]:true}
  const {client,log,post}=await setup(t,'primebot',opts)
  const first=await client.deliver(post)
  assert.match(first.error||'',/核对平台草稿箱/,JSON.stringify(first))
  await client.restart()
  const verify=()=>client.deliver({...post,verifyOnly:true,images:[]})
  const bad=await verify()
  assert.match(bad.error||'',/核对平台草稿箱/,JSON.stringify(bad))
  opts[issue]=false
  const result=await verify()
  assert.equal(result.url,primeOrigin+submitted+'&edit='+primeId,JSON.stringify(result))
  checkSaved(log,'primebot')
  assert.deepEqual(log.uploads,[0,1,2])
  assert.deepEqual(log.reads,[primeId,primeId,primeId])
})
for(const conflict of ['upload','save','uploadNested','saveNested'])
test('primebot / a conflicting '+conflict+' response cannot identify a file or draft',async t=>{
  const opts={conflict}
  const {client,log,post}=await setup(t,'primebot',opts)
  const first=await client.deliver(post)
  assert.deepEqual(log.reads,[])
  if(conflict.startsWith('save')){
    assert.match(first.error||'',/核对平台草稿箱/)
    assert.equal(log.writes.length,1)
    assert.deepEqual(log.uploads,[0,1,2])
  }else{
    assert.match(first.error||'',/暂不可用/)
    assert.deepEqual(log.writes,[])
    assert.deepEqual(log.uploads,[0,1])
    opts.conflict=''
    assert.equal((await client.deliver(post)).url,primeOrigin+submitted+'&edit='+primeId)
    assert.deepEqual(log.uploads,[0,1,1,2])
  }
})

test('primebot / account arrives after the submission page initializes',async t=>{
  const {client,log,post}=await setup(t,'primebot',{cold:true})
  const result=await client.deliver(post)
  assert.ok(result.url,JSON.stringify(result))
  checkSaved(log,'primebot')
})
test('primebot / changing a signature must neither alias two images nor reject a valid draft',async t=>{
  const opts={rotating:true,duplicate:true}
  const {client,log,post}=await setup(t,'primebot',opts)
  assert.match((await client.deliver(post)).error||'',/地址重复/)
  assert.equal(log.writes.length,0)
  opts.duplicate=false
  const result=await client.deliver(post)
  assert.equal(result.url,primeOrigin+submitted+'&edit='+primeId,JSON.stringify(result))
  checkSaved(log,'primebot')
})
for(const platform of ['oschina','51cto','primebot'])test(platform+' / bind real image slots before uploads and leave unrelated text untouched',async t=>{
  const {client,log,post}=await setup(t,platform)
  const [a,b,c]=post.images
  const before=client.visits.slice()
  const reject=async patch=>{
    const result=await client.deliver({...post,...patch})
    assert.match(result.error||'',/图片|配图/,JSON.stringify(result))
    assert.deepEqual(client.visits,before)
    assert.deepEqual(log.uploads,[])
    assert.equal(log.writes.length,0)
  }
  await reject({attempt:'missing',images:[a,b]})
  await reject({attempt:'swapped',html:post.html.replace(a.marker,b.marker)})
  await reject({attempt:'repeated',images:[a,b,c,b]})
  const intro='正文 '+a.marker+' [链接]('+b.marker+')\n\n'
  const lead='<p>正文 '+a.marker+' <a href="'+b.marker+'">链接</a></p>'
  const result=await client.deliver({...post,attempt:'fixed',html:lead+post.html,markdown:platform==='primebot'?'':intro+post.markdown})
  assert.ok(result.url,JSON.stringify(result))
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,[0,1,2])
  const body=log.writes[0].content??log.writes[0].body
  assert.ok(body.startsWith(platform==='primebot'?lead:intro))
  assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),order)
})

for(const accountConflict of [429,503])test('oschina / ignore conflicting identity in a '+accountConflict+' envelope',async t=>{
  const {client,log,post}=await setup(t,'oschina',{accountConflict})
  const result=await client.deliver(post)
  if(accountConflict===429){
    assert.match(result.error||'',/限制请求/)
    assert.equal(log.sessions,1)
    assert.deepEqual(log.uploads,[])
    assert.equal(log.writes.length,0)
  }else{
    assert.ok(result.url,JSON.stringify(result))
    checkSaved(log,'oschina')
    assert.deepEqual(log.uploads,[0,1,2])
  }
})

for(const issue of ['imageConflict','nestedImage'])
test('oschina / conflicting upload URL is not cached during a restart '+issue,async t=>{
  const opts={[issue]:true}
  const {client,log,post}=await setup(t,'oschina',opts)
  const result=await client.deliver(post)
  assert.match(result.error||'',/第 2\/3 张图片上传失败/)
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,0)
  opts[issue]=false
  await client.restart()
  const fixed=await client.deliver({...post,attempt:'retry'})
  assert.ok(fixed.url,JSON.stringify(fixed))
  assert.deepEqual(log.uploads,[0,1,1,2])
  checkSaved(log,'oschina')
})

test('oschina / late account switch during readback never confirms or recreates a draft',async t=>{
  const opts={lateSwitch:true,readChecks:0}
  const {client,log,post}=await setup(t,'oschina',opts)
  const sent=await client.deliver(post)
  assert.match(sent.error||'',/账号已切换/,JSON.stringify(sent))
  assert.equal(opts.readChecks,2)
  await client.restart()
  const verify=()=>client.deliver({...post,verifyOnly:true,images:[]})
  assert.match((await verify()).error||'',/账号已切换/)
  opts.lateSwitch=false
  const result=await verify()
  assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  assert.deepEqual(log.reads,[oscId,oscId,oscId])
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'oschina')
})

test('oschina / a virtualized CodeMirror 6 shows only the top of a complete draft',async t=>{
  const {client,log,post}=await setup(t,'oschina',{virtual:true})
  const message={...post,markdown:post.markdown.replace('结束段落','行内容\n'.repeat(480)+'结束段落')}
  const result=await client.deliver(message)
  client.assertHealthy()
  assert.ok(client.events.some(event=>event.lines>480&&event.rendered<event.lines))
  assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  assert.deepEqual(log.reads,[oscId])
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'oschina')
})
for(const opts of [{busy:true},{partialAccount:true},{accountCode:'503'},{nestedAccount:true}])
test('oschina / one interrupted account read recovers without replaying a write '+JSON.stringify(opts),async t=>{
  const {client,log,post}=await setup(t,'oschina',opts)
  const result=await client.deliver(post)
  assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  checkSaved(log,'oschina')
  assert.equal(log.writes.length,1)
  assert.deepEqual(log.uploads,[0,1,2])
})
test('oschina / an account cooldown in a successful HTTP envelope stops at the first image',async t=>{
  const {client,log,post}=await setup(t,'oschina',{accountCode:429})
  const result=await client.deliver(post)
  assert.match(result.error||'',/暂时限制请求/)
  assert.equal(log.sessions,2)
  assert.deepEqual(log.uploads,[0])
  assert.equal(log.writes.length,0)
})
test('oschina / an editor reload during verification can recover without uploading or saving again',async t=>{
  const {client,log,post}=await setup(t,'oschina',{reload:true})
  const result=await client.deliver(post)
  client.assertHealthy()
  assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  assert.ok(log.reads.length>=2&&log.reads.length<=3&&log.reads.every(id=>id===oscId))
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'oschina')
})
test('oschina / an empty initial draft view reopens the saved ID once without repeating any uploads',async t=>{
  const {client,log,post}=await setup(t,'oschina',{cold:true})
  const result=await client.deliver(post)
  client.assertHealthy()
  assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  assert.deepEqual(log.reads,[oscId,oscId])
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'oschina')
})
test('oschina / an account query with a cooldown is never retried automatically',async t=>{
  const {client,log,post}=await setup(t,'oschina',{pause:true})
  const result=await client.deliver(post)
  assert.match(result.error||'',/稍后/)
  assert.equal(log.sessions,1)
  assert.equal(log.uploads.length,0)
  assert.equal(log.writes.length,0)
})
test('51cto / XML receipts match all stored keys before a single save',async t=>{
  const {client,log,post}=await setup(t,'51cto',{xml:true})
  const result=await client.deliver(post)
  assert.equal(result.url,ctoAddress,JSON.stringify(result))
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'51cto')
})
for(const issue of ['invalidSign','invalidConfig','staleConfig','invalidStorage','storagePage','storageError','storageKey'])
test('51cto / '+issue+' blocks a false upload and retries on the same author',async t=>{
  const opts={[issue]:true}
  const uploaded=issue==='invalidStorage'||issue.startsWith('storage')
  const {client,log,post}=await setup(t,'51cto',opts)
  const result=await client.deliver(post)
  assert.match(result.error||'',/上传失败/,JSON.stringify(result))
  assert.equal(log.writes.length,0)
  assert.deepEqual(log.uploads,uploaded?[0,1]:[])
  opts[issue]=false
  await client.restart()
  const retry=await client.deliver({...post,attempt:'retry'})
  assert.equal(retry.url,ctoAddress,JSON.stringify(retry))
  assert.deepEqual(log.uploads,uploaded?[0,1,1,2]:[0,1,2])
  checkSaved(log,'51cto')
})
for(const issue of ['repeatKey','switchOnSecond','fail'])test('51cto / '+issue+' stops the upload before a save',async t=>{
  const opts={[issue]:true}
  const {client,log,post}=await setup(t,'51cto',opts)
  const result=await client.deliver(post)
  assert.equal(log.writes.length,0,JSON.stringify(result))
  assert.match(result.error||'',issue==='repeatKey'?/重复/:issue==='fail'?/上传失败/:/账号已切换/)
  assert.deepEqual(log.uploads,issue==='repeatKey'?[0]:[0,1])
  opts[issue]=false
  await client.restart()
  const retry=await client.deliver(post)
  assert.equal(retry.url,ctoAddress,JSON.stringify(retry))
  checkSaved(log,'51cto')
  assert.deepEqual(log.uploads,issue==='repeatKey'?[0,1,2]:[0,1,1,2])
})
for(const changedUser of [false,true])test('51cto / accepted without an ID requires the same author and full draft, changed user='+changedUser,async t=>{
  const {client,log,post}=await setup(t,'51cto',{missingId:true,changedUser})
  const result=await client.deliver(post)
  if(changedUser){
    assert.ok(!result.url)
    assert.match(result.error||'',/账号已切换/)
  }else assert.equal(result.url,ctoAddress,JSON.stringify(result))
  assert.deepEqual(log.reads,[ctoAddress])
  assert.deepEqual(log.uploads,[0,1,2])
  checkSaved(log,'51cto')
})
test('51cto / closing a reused connection before HTTP headers never starts a second application save',async t=>{
  const {client,log,post}=await setup(t,'51cto',{socket:true})
  const requests=[]
  client.context.on('request',req=>{
    if(req.url()===ctoOrigin+'/blogger/draft'&&req.method()==='POST')requests.push(req.url())
  })
  const result=await client.deliver(post)
  assert.equal(result.url,ctoAddress,JSON.stringify(result))
  assert.deepEqual(log.reads,[ctoAddress])
  assert.equal(requests.length,1)
  const count=log.writes.length
  t.diagnostic(requests.length+' browser request, '+count+' wire attempt(s)')
  assert.ok(count>0)
  for(const submitted of log.writes)assert.deepEqual(submitted,log.writes[0])
  await client.deliver(post)
  assert.equal(requests.length,1)
  assert.equal(log.writes.length,count)
  assert.deepEqual(log.uploads,[0,1,2])
})
for(const issue of ['partial','conflict','staleId','errorMap','numeric','lost'])test('51cto / '+issue+' receipt with a 64-bit draft number',async t=>{
  const opts={[issue]:true,ambiguous:issue==='lost'}
  const {client,log,post}=await setup(t,'51cto',opts)
  const result=await client.deliver(post)
  checkSaved(log,'51cto')
  if(issue==='numeric')assert.equal(result.url,ctoAddress,JSON.stringify(result))
  else{
    assert.match(result.error||'',/核对平台草稿箱/,JSON.stringify(result))
    if(issue==='lost')assert.match(result.error,/同名/)
    assert.equal(log.reads.length,0)
    await client.restart()
    const verify=()=>client.deliver({...post,verifyOnly:true})
    if(issue==='lost'){
      opts.ambiguous=true
      assert.match((await verify()).error||'',/同名/)
      opts.ambiguous=false
      opts.changedUser=true
      assert.match((await verify()).error||'',/账号已切换/)
      opts.changedUser=false
    }
    const checked=await verify()
    assert.equal(checked.url,ctoAddress,JSON.stringify(checked))
    assert.deepEqual(log.reads,issue==='lost'?[ctoAddress,ctoAddress]:[ctoAddress])
    assert.equal(log.writes.length,1)
    assert.deepEqual(log.uploads,[0,1,2])
  }
})
for(const issue of ['partial','envelope','numeric','saveConflict','nestedSave'])test('oschina / save with '+issue+' result',async t=>{
  const {client,log,post}=await setup(t,'oschina',{[issue]:true})
  const result=await client.deliver(post)
  checkSaved(log,'oschina')
  if(issue==='numeric')assert.equal(result.url,oscOrigin+'/u/123/blog/ai-write/draft/'+oscId,JSON.stringify(result))
  else{
    assert.match(result.error||'',/核对草稿箱/,JSON.stringify(result))
    assert.equal(log.reads.length,0)
    if(issue==='saveConflict'||issue==='nestedSave')await client.restart()
    await client.deliver(post)
    assert.equal(log.writes.length,1)
  }
})
