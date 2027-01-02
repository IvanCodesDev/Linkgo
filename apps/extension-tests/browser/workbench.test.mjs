import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {juejinWriter,logger} from './articleTargets.mjs'
import {technicalPost} from './technicalPost.mjs'

const title='四个技术社区的图文分发'
const excerpt='多张配图和一段代码'
const communities=['腾讯云开发者社区','阿里云开发者社区','华为开发者社区','火山引擎开发者社区']
const ali='https://developer.aliyun.com'
const volc='https://developer.volcengine.com'
const storeHost='images.bytedtos.com'
const imageService='imagex.bytedanceapi.com'
const object=i=>'tos-cn-i-tlddhu82om/'+i
const number=body=>body.readUInt32BE(16)-128

// Start with a clean extension profile. Use the real editor, file chooser,
// task creation, concurrent jobs, browser storage and history navigation.
// Only the four remote writer surfaces and image endpoints are stand-ins.
async function typeArticle(page,pictures){
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  const body=page.locator('.md-source .cm-content')
  await body.click()
  await page.keyboard.insertText('## 第一节\n\n导语与样例。\n\n')
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByLabel('上传图片',{exact:true}).click()])
  await picker.setFiles(pictures.map(({source},index)=>({
    name:'photo-'+index+'.png',mimeType:'image/png',buffer:Buffer.from(source.split(',')[1],'base64')
  })))
  await body.getByText('photo-'+(pictures.length-1)).first().waitFor()
  await body.press('Control+End')
  await page.keyboard.insertText('\n\n~~~js\nconst n = 1\n~~~\n\n最后一段。')
  await page.getByLabel('文章简介',{exact:true}).fill(excerpt)
  for(const name of communities)await page.locator('aside label.platform').getByText(name,{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog[open]')
  await review.getByRole('button',{name:'分发到 4 个平台',exact:true}).click()
  await page.locator('.delivery-status').nth(3).waitFor()
}
// Read-only views used by the editor's history links. None of these URLs
// should start a fresh write, including the link to a partial Aliyun draft.
function draftView(item){
  if(!item)return
  const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
  return '<input id="title" placeholder="标题" value="'+escape(item.title)+'"><textarea placeholder="文章简介">'+
    escape(item.abstractContent||item.summary||'')+'</textarea><pre>'+escape(item.content)+'</pre>'
}
function aliWriter(uploads,writes,conflict,count){
  let next=0,failed=false,receipt
  const ok=data=>({json:{success:true,code:0,data}})
  return {origin:ali,pages:url=>{
    if(url.pathname!=='/article/new')return
    if(url.searchParams.has('edit'))return draftView(receipt)
    return '<main>编辑器</main><script>window.GLOBAL_CONFIG={csrf_key:"key",csrf_val:"local"}</script>'
  },
    api:({url,body,method})=>{
      if(url.pathname==='/developer/api/my/user/getUser'){
        if(!failed&&uploads.length===count){failed=true;return {status:502}}
        return ok({uccId:'author-one'})
      }
      if(url.pathname==='/developer/api/image/getImageUploadUrl'){
        const index=next++
        return ok({uploadUrl:ali+'/put/'+index,imageUrl:ali+'/image-'+index+'.png',
          header:{'content-type':'image/png','x-oss-meta-author':'test'}})
      }
      if(method==='PUT'){
        assert.equal(url.pathname,'/put/'+number(body))
        uploads.push(number(body))
        return {status:200}
      }
      assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
      const saved=JSON.parse(body)
      writes.push(saved)
      receipt={...saved,aid:'9007199254740993',content:conflict?saved.content.slice(0,12):saved.content}
      return ok(receipt)
    }}
}
function volcWriter(uploads,writes,stall,repeat){
  const ok=data=>({json:{err_no:0,data}})
  const author='7400219387058210401',draft='7718063042159003217'
  let grant=0,home=false
  return {origin:volc,apiHosts:[imageService,storeHost],
    pages:url=>url.pathname==='/articles/draft/'+draft?draftView(writes[0]):
      ['/articles/draft','/'].includes(url.pathname)?'<main>开发者社区</main>':undefined,
    api:({url,method,headers,body})=>{
      if(process.env.LINKGO_TRACE)console.log('volc',Date.now(),method,url.hostname,url.pathname,headers.referer||'worker')
      if(url.hostname===imageService){
        const action=url.searchParams.get('Action')
        if(action==='ApplyImageUpload'){
          // A stale grant on the second photo must never overwrite the
          // first. A fresh allocation then succeeds without a new task.
          const stale=grant===1&&repeat
          if(stale)repeat=false
          const key=String(stale?grant:++grant)
          return {json:{Result:{UploadAddress:{SessionKey:key,StoreInfos:[{Auth:'local',StoreUri:object(key)}],UploadHosts:[storeHost]}}}}
        }
        assert.equal(action,'CommitImageUpload')
        return {json:{Result:{Results:[{Uri:object(url.searchParams.get('SessionKey')),UriStatus:2000}]}}}
      }
      if(url.hostname===storeHost){
        assert.equal(method,'PUT')
        assert.equal(url.pathname,'/'+object(number(body)+1))
        uploads.push(number(body))
        return {status:200}
      }
      if(url.pathname==='/api/fe/v1/user'){
        if(stall&&headers.referer===volc+'/'){
          stall=false
          return {stall:true}
        }
        if(headers.referer===volc+'/')home=true
        return ok({user_id:home?author:0})
      }
      if(url.pathname==='/api/fe/v1/image/get-token')
        return ok({access_key_id:'local',secret_access_key:'local',session_token:'local'})
      if(url.pathname==='/api/fe/v1/image/get-url')
        return ok({main_url:'https://p3-volc-community-sign.byteimg.com/'+url.searchParams.get('uri')+'~tplv-image.image?sign=local'})
      if(url.pathname==='/proxy_tech_api/v1/draft/publish'){
        writes.push(JSON.parse(body).article_info)
        return ok({article_info:{draft_id:draft}})
      }
      assert.equal(url.pathname,'/proxy_tech_api/v1/draft/get')
      assert.equal(JSON.parse(body).draft_id,draft)
      return ok({...writes[0],draft_id:draft,user_id:author})
    }}
}

for(const platform of ['juejin','volcengine'])test(platform+' / ImageX checks picture positions before the first upload',async t=>{
  const log=logger()
  const app=await browserWriter(t,platform==='juejin'?juejinWriter(log):volcWriter(log.uploads,log.writes,false,false))
  const post=technicalPost(app,platform)
  const [a,b,c]=post.images
  for(const patch of [
    {attempt:'missing',images:[a,b]},
    {attempt:'order',html:post.html.replace(a.marker,b.marker)},
    {attempt:'extra',images:[a,b,c,{...a,marker:'unused'}]},
    {attempt:'duplicate',images:[a,b,c,a]}
  ]){
    const result=await app.deliver({...post,...patch})
    assert.match(result.error||'',/图片|配图/,JSON.stringify(result))
    assert.deepEqual(log.uploads,[])
    assert.deepEqual(log.writes,[])
  }
  const intro='正文 '+a.marker+' [链接]('+b.marker+')\n\n'
  const result=await app.deliver({...post,attempt:'fixed',markdown:intro+post.markdown})
  app.assertHealthy()
  assert.ok(result.url,JSON.stringify(result))
  assert.deepEqual(log.uploads,[0,1,2])
  assert.equal(log.writes.length,1)
  const body=log.writes[0].mark_content??log.writes[0].content
  assert.ok(body.startsWith(intro))
  const pictures=[...body.matchAll(/!\[\]\((https:[^)]+)\)/g)].map(m=>m[1])
  assert.equal(pictures.length,4)
  assert.equal(new Set(pictures).size,3)
  assert.equal(pictures[1],pictures[3])
})

for(const scenario of ['and after reload','with a partial Aliyun reply','with a stalled Volcengine profile'])
test('Workbench / four community drafts in one task '+scenario,async t=>{
  const conflict=scenario.includes('Aliyun'),stall=scenario.includes('Volcengine')
  const count=conflict||stall?2:7
  const indices=Array.from({length:count},(_,i)=>i)
  const aliUploads=[],aliSaves=[],volcUploads=[],volcSaves=[]
  const {page:initial,pictures,events,visits,assertHealthy,restart}=await browserWriter(t,{
    origin:'https://cloud.tencent.com',options:{bundled:true,interrupt:'remount'},fixture:'./tencentFixture.js',
    pages:url=>url.pathname==='/developer/article/write-new'?
      '<header><a href="/developer/user/42">作者</a></header><input id="title" placeholder="标题"><textarea placeholder="文章简介"></textarea>'+
      '<div class="toolbar"><input type="file" accept="image/*" hidden></div><main></main><button class="publish">发布</button>'+
      '<div class="header-btn"><button class="save" disabled>存草稿</button></div><script src="/writer.js"></script>':undefined,
    otherSites:[aliWriter(aliUploads,aliSaves,conflict,count),volcWriter(volcUploads,volcSaves,stall,count===7),{
      origin:'https://developer.huawei.com',options:{authDelay:1400},fixture:'./allianceFixture.js',
      imageHosts:['communityfile-drcn.op.hicloud.com'],pages:url=>{
        if(url.pathname==='/consumer/cn/blog/edit')return '<input id="title" placeholder="标题"><pre></pre><script>'+
          'const item=JSON.parse(localStorage.saved);document.querySelector("#title").value=item.title;'+
          'document.querySelector("pre").textContent=item.mdContent</script>'
        if(url.pathname==='/consumer/cn/blog/create')return '<nav ng-version="18"></nav><main id="writer" ng-version="18"></main><script src="/writer.js"></script>'
      }
    }]
  })
  let page=initial
  page.setDefaultTimeout(12000)
  if(process.env.LINKGO_TRACE){
    for(const event of ['request','response','requestfailed','requestfinished']){
      page.context().on(event,item=>{
        const url=new URL(item.url())
        if(url.origin===volc)console.log(event,Date.now(),url.pathname,item.status?.()||item.failure?.()?.errorText||'')
      })
    }
  }
  let statuses=page.locator('.delivery-status')
  async function checkTask(){
    try{
      await statuses.filter({hasText:/^(已建稿|保存待确认|需要处理|需登录|平台拒绝|编辑器未就绪|简介待核对)$/}).nth(3).waitFor({timeout:45000})
    }catch(error){
      assertHealthy()
      t.diagnostic(JSON.stringify({visits,volcUploads,aliUploads,volcSaves:volcSaves.length,aliSaves:aliSaves.length,statuses:await statuses.allTextContents()}))
      t.diagnostic((await page.locator('body').innerText()).slice(0,900))
      throw error
    }
    assertHealthy()
    const expected=communities.map((_,i)=>conflict&&i===1?'保存待确认':'已建稿')
    assert.deepEqual(await statuses.allTextContents(),expected,(await page.locator('.delivery-list').innerText()).slice(0,700))
    if(conflict){
      const review=page.getByText('打开原稿核对',{exact:true})
      assert.equal(await review.getAttribute('href'),ali+'/article/new?edit=9007199254740993')
      assert.equal(await page.getByText(/已确认无草稿/).count(),0)
    }
  }
  await typeArticle(page,pictures.slice(0,count))
  if(stall){
    const status=statuses.nth(3)
    await status.filter({hasText:'需要处理'}).waitFor({timeout:25000})
    assertHealthy()
    assert.deepEqual(await statuses.allTextContents(),['已建稿','已建稿','已建稿','需要处理'])
    assert.equal(volcUploads.length,0)
    assert.equal(volcSaves.length,0)
    assert.equal(await page.getByText('登录后继续',{exact:true}).count(),0)
    await page.getByRole('button',{name:'重试此平台',exact:true}).click()
    await status.filter({hasText:'已建稿'}).waitFor({timeout:25000})
  }
  await checkTask()
  const task=page.url()
  assert.match(task,/#task\//)
  await page.reload()
  await checkTask()
  if(conflict){
    page=await restart()
    page.setDefaultTimeout(12000)
    statuses=page.locator('.delivery-status')
    assert.equal(page.url(),task)
    await checkTask()
  }
  await page.locator('a[href="#history"]').first().click()
  const row=page.locator('.history-row').filter({hasText:title})
  await row.click()
  assert.equal(page.url(),task)
  await checkTask()
  const addresses=['https://cloud.tencent.com/developer/article/write-new?draftId=first_7',
    ali+'/article/new?edit=9007199254740993','https://developer.huawei.com/consumer/cn/blog/edit?did=0123456789198765432&editorType=2',
    volc+'/articles/draft/7718063042159003217']
  const tencent=events.filter(e=>e.saved?.markdown)
  const alliance=events.filter(e=>e.saved?.mdContent)
  const drafts=[tencent[0].saved.markdown,aliSaves[0].content,alliance[0].saved.mdContent,volcSaves[0].content]
  for(const [i,address] of addresses.entries()){
    const result=page.locator('.delivery-row').filter({hasText:communities[i]})
    const link=result.getByText(conflict&&i===1?'打开原稿核对':'打开草稿编辑页',{exact:true})
    const [editor]=await Promise.all([page.context().waitForEvent('page',{timeout:12000}),link.click()])
    await editor.waitForURL(address,{timeout:12000})
    assert.equal(await editor.locator('#title').inputValue(),title)
    const content=i===0?await editor.locator('.cm-content').innerText():await editor.locator('pre').textContent()
    const expected=i===1&&conflict?drafts[i].slice(0,12):drafts[i]
    assert.equal(content.replace(/\n+/g,'\n').trim(),expected.replace(/\n+/g,'\n').trim())
    await link.waitFor()
    await editor.close()
  }
  await checkTask()
  assert.deepEqual([events.filter(e=>e.saved?.markdown).length,aliSaves.length,events.filter(e=>e.saved?.mdContent).length,volcSaves.length],[1,1,1,1])
  for(const uploaded of [aliUploads,volcUploads])assert.deepEqual(uploaded,indices)
  assert.equal(tencent[0].saved.excerpt,excerpt)
  assert.equal(aliSaves[0].abstractContent,excerpt)
  assert.equal(alliance[0].saved.summary,excerpt)
  assert.equal(volcSaves[0].summary,excerpt)
  for(const saved of [tencent[0].saved,aliSaves[0],alliance[0].saved,volcSaves[0]]){
    assert.equal(saved.title,title)
    const source=saved.mdContent||saved.markdown||saved.content
    assert.match(source,/第一节.*导语与样例。.*const n = 1.*最后一段。/s)
    assert.doesNotMatch(source,/_linkgo\/files|linkgoasset|blob:/)
  }
  for(const body of [tencent[0].saved.markdown,aliSaves[0].content])
    assert.deepEqual(Array.from(body.matchAll(/image-(\d+)\.png/g),m=>Number(m[1])),indices)
  assert.deepEqual(Array.from(alliance[0].saved.mdContent.matchAll(/cid:pic_(\d+)/g),m=>Number(m[1])-1),indices)
  assert.deepEqual(Array.from(volcSaves[0].content.matchAll(/tlddhu82om\/(\d+)/g),m=>Number(m[1])-1),indices)
})
