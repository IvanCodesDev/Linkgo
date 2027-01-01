import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {chooseTargets,pasteMarkdown as paste} from './articleFlow.mjs'
import {csdnWriter,wechatWriter,juejinWriter,logger} from './articleTargets.mjs'

const cos='https://photos-1250000000.cos.ap-shanghai.myqcloud.com'
const signed='?q-sign-time=10;90&q-signature=test%2Fkey%3D&x-cos-security-token=A+B%2BC'
const images=Array.from({length:8},(_,i)=>i)
const storageSites=[
  ['https://album.oss-cn-hangzhou.aliyuncs.com','x-oss-process=image/resize,w_800&OSSAccessKeyId=demo&Signature=D%2FQ+%2B%3D'],
  ['https://photo.oss-accelerate.aliyuncs.com','x-oss-credential=demo%2F2026&x-oss-signature=secret'],
  ['https://photo.img-cn-beijing.aliyuncs.com','x-oss-process=image/quality,q_90'],
  ['https://blog.obs.cn-north-4.myhuaweicloud.com','AccessKeyId=demo&Expires=25&Signature=secret%2F%2B'],
  ['https://files.obs.cn-east-3.myhuaweicloud.com','x-image-process=image/resize,w_640&x-obs-security-token=secret'],
  ['https://files.tos-cn-shanghai.volces.com','X-Tos-Credential=demo&X-Tos-Signature=secret'],
  ['https://imgs.bj.bcebos.com','authorization=bce-auth-v1%2Fsecret'],
  [cos,signed.slice(1)]
]

test('COS Markdown in the archive uploads eight non-CORS images to three writers without leaking signatures',async t=>{
  const logs={csdn:logger(),wechat:logger(),juejin:logger()}
  // The loopback fixture serves /image-N.png with no CORS header. Only the
  // actual extension download's host permissions can make the bytes readable.
  const app=await browserWriter(t,{origin:cos,options:{bundled:true},pages:()=>'',
    otherSites:[csdnWriter(logs.csdn),wechatWriter(logs.wechat),juejinWriter(logs.juejin)]})
  const {page}=app
  const reads=[]
  page.on('request',req=>{
    if(req.resourceType()==='fetch'&&req.url().startsWith(cos+'/'))reads.push(req.url())
  })
  const urls=images.map(i=>cos+'/image-'+i+'.png'+signed)
  await paste(page,['正文',...urls.map((src,i)=>'![图'+i+']('+src.replaceAll('&','&amp;')+')'),'末段核对'].join('\n\n'))
  await chooseTargets(page,Object.keys(logs))
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).nth(2).waitFor({timeout:35000}).catch(error=>{
    app.assertHealthy()
    throw error
  })
  assert.deepEqual(reads.sort(),urls)
  for(const log of Object.values(logs)){
    assert.deepEqual(log.uploads,images)
    assert.equal(log.writes.length,1)
    assert.doesNotMatch(JSON.stringify(log.writes),/myqcloud|q-signature|x-cos-security-token/)
  }
  app.assertHealthy()
})

test('mixed cloud storage Markdown with no CORS headers uploads each object once using the archive permissions',async t=>{
  const log=logger(),reads=[]
  const sites=storageSites.map(([origin])=>({origin,pages:()=>''}))
  const app=await browserWriter(t,{...sites[0],options:{bundled:true},otherSites:[...sites.slice(1),csdnWriter(log)]})
  const {page}=app
  const urls=storageSites.map(([origin,query],i)=>origin+'/image-'+i+'.png?'+query)
  page.on('request',req=>{
    if(req.resourceType()==='fetch'&&sites.some(site=>req.url().startsWith(site.origin+'/')))reads.push(req.url())
  })
  await paste(page,['开头',...urls.map((src,i)=>'![配图'+i+']('+src.replaceAll('&','&amp;')+' "图注")'),'末段核对'].join('\n\n'))
  const source=await page.locator('.md-source .cm-content').innerText()
  assert.doesNotMatch(source,/https:|未导入|secret|Signature/i)
  assert.match(source,/图注/)
  await chooseTargets(page,['csdn'])
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).waitFor({timeout:25000})
  assert.deepEqual(reads.sort(),urls.sort())
  assert.deepEqual(log.uploads,images)
  assert.equal(log.writes.length,1)
  assert.doesNotMatch(JSON.stringify(log.writes),/aliyuncs|myhuaweicloud|bcebos|volces|myqcloud|secret/i)
  app.assertHealthy()
})

for(const privateLink of [true,false])test('COS denial explains how to fix a '+(privateLink?'signed':'public')+' link without exposing it',async t=>{
  const log=logger(),reads=[]
  const app=await browserWriter(t,{origin:cos,options:{bundled:true},pages:()=>'',otherSites:[csdnWriter(log)],
    api:({url,headers})=>{
      reads.push(url.href)
      assert.equal(headers.cookie,undefined)
      assert.equal(headers.referer,undefined)
      return {status:403,type:'application/xml',text:'<Error>private-error</Error>'}
    }})
  const {page}=app
  const src=cos+'/expired.png'+(privateLink?signed:'')
  await paste(page,'正文\n\n![图]('+src+')\n\n末段核对')
  await page.getByText(/腾讯云 COS 拒绝读取.*补选原图/).first().waitFor()
  const editor=await page.locator('.md-source .cm-content').innerText()
  assert.doesNotMatch(editor,/q-signature|private-error|test%2Fkey/)
  if(privateLink)assert.match(editor,/图片未导入/)
  else assert.ok(editor.includes(src))
  await page.locator('aside label.platform').getByText('CSDN',{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  const text=await review.innerText()
  if(privateLink)assert.match(text,/粘贴的图片未导入/)
  else assert.match(text,/第 1 张图片.*腾讯云 COS.*拒绝.*签名/)
  assert.doesNotMatch(text,/myqcloud|1250000000|private-error|q-signature|expired\.png/)
  assert.equal(await review.getByRole('button',{name:'处理正文图片'}).count(),1)
  assert.deepEqual(reads,privateLink?[src]:[src,src])
  assert.deepEqual(log.uploads,[])
  assert.deepEqual(log.writes,[])
  app.assertHealthy()
})

const host='https://cdn.author.test'
const photo=host+'/%E5%9B%BE(1).png?width=800&size=A+B%2BC'
async function ownSite(t,extraHosts=[]){
  const log=logger(),reads=[]
  const allowed=new Set()
  function api({url,headers}){
    reads.push(url.href)
    assert.equal(headers.cookie,undefined)
    assert.equal(headers.referer,undefined)
    // Only the optional permission prompt is simulated. The first read
    // really is blocked by CORS. A successful prompt unlocks fixture bytes.
    const cors=allowed.has(url.origin+'/*')||url.pathname==='/public'?{'Access-Control-Allow-Origin':'*'}:{}
    const bytes=Buffer.from(app.pictures[url.pathname==='/public'?0:1].source.split(',')[1],'base64')
    return {type:'application/octet-stream',text:bytes,headers:cors}
  }
  const app=await browserWriter(t,{origin:host,options:{bundled:true},pages:()=>'',api,
    otherSites:[csdnWriter(log),...extraHosts.map(origin=>({origin,pages:()=>'',api}))]})
  const {page}=app
  await page.exposeFunction('allowFixture',origins=>origins.forEach(origin=>allowed.add(origin)))
  await page.evaluate(()=>{
    window.requested=[]
    chrome.permissions.request=async request=>{
      window.requested.push(request)
      await window.allowFixture(request.origins)
      return true
    }
  })
  assert.deepEqual(await page.evaluate(()=>chrome.runtime.getManifest().optional_host_permissions),['https://*/*'])
  assert.equal(await page.evaluate(site=>chrome.permissions.contains({origins:[site+'/*']}),host),false)
  const requested=()=>page.evaluate(()=>window.requested)
  return {app,log,reads,requested}
}

test('a private custom host is requested once on click and only blocked pictures retry',async t=>{
  const {app,log,reads,requested}=await ownSite(t)
  const {page}=app
  const address=photo+'&token=do-not-display'
  const md=['正文','![甲]('+host+'/public)','![乙]('+address.replaceAll('&','&amp;')+')','末段核对'].join('\n\n')
  await paste(page,md,async()=>{
    const dialog=page.getByRole('dialog',{name:'图床原图未能读取'})
    const text=await dialog.innerText()
    assert.match(text,/cdn\.author\.test/)
    assert.doesNotMatch(text,/token|do-not-display|width=|\.png/)
    assert.deepEqual(await requested(),[])
    await dialog.getByRole('button',{name:'允许读取图床'}).click()
  })
  assert.deepEqual(await requested(),[{origins:[host+'/*']}])
  assert.doesNotMatch(await page.locator('.md-source .cm-content').innerText(),/author\.test|token|未导入/)
  await chooseTargets(page,['csdn'])
  await page.locator('.delivery-status').filter({hasText:'已建稿'}).waitFor({timeout:25000})
  assert.deepEqual(reads.filter(src=>src!==address),[host+'/public'])
  assert.equal(reads.filter(src=>src===address).length,3)
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,1)
  assert.doesNotMatch(JSON.stringify(log.writes),/do-not-display|author\.test/)
  app.assertHealthy()
})

test('mixed third-party and self-hosted cloud links allow only selected hosts and keep the rest out of the retry',async t=>{
  const other='https://media.external.test'
  const {app,reads,requested}=await ownSite(t,[other])
  const {page}=app
  const first=photo+'&X-Amz-Credential=private&X-Amz-Signature=secret'
  const second=other+'/photo?X-Tos-Signature=secret'
  await paste(page,['正文','![已读]('+host+'/public)','![甲]('+first+')','![乙]('+second+')','末段核对'].join('\n\n'),async()=>{
    const dialog=page.getByRole('dialog',{name:'图床原图未能读取'})
    assert.doesNotMatch(await dialog.innerText(),/Signature|secret|private|width=|\.png/)
    await dialog.getByRole('checkbox',{name:'media.external.test'}).uncheck()
    await dialog.getByRole('checkbox',{name:'cdn.author.test'}).uncheck()
    const grant=dialog.getByRole('button',{name:'允许读取图床'})
    assert.ok(await grant.isDisabled())
    await dialog.getByRole('checkbox',{name:'cdn.author.test'}).check()
    await grant.click()
  })
  assert.deepEqual(await requested(),[{origins:[host+'/*']}])
  const text=await page.locator('.md-source .cm-content').innerText()
  assert.doesNotMatch(text,/https:|secret|Credential|Signature/)
  assert.equal(text.match(/图片未导入/g)?.length,1)
  assert.equal(reads.filter(src=>src===host+'/public').length,1)
  assert.equal(reads.filter(src=>src===first).length,3)
  assert.equal(reads.filter(src=>src===second).length,2)
  app.assertHealthy()
})

test('skipping a custom host keeps the public URL and granting access in review never sends by itself',async t=>{
  const {app,log,reads,requested}=await ownSite(t)
  const {page}=app
  await paste(page,'正文\n\n![图]('+photo+' "原说明")\n\n末段核对',async()=>{
    await page.getByRole('button',{name:'跳过并继续粘贴'}).click()
  })
  assert.deepEqual(await requested(),[])
  assert.match(await page.locator('.md-source .cm-content').innerText(),/原说明/)
  await page.locator('aside label.platform').getByText('CSDN',{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  const review=page.locator('dialog.review[open]')
  await review.getByRole('button',{name:'允许读取图床'}).click()
  await review.getByRole('button',{name:/^(分发到 1 个平台|确认转换并分发)$/}).waitFor()
  assert.deepEqual(await requested(),[{origins:[host+'/*']}])
  assert.deepEqual([...new Set(reads)],[photo])
  assert.deepEqual(log.uploads,[])
  assert.deepEqual(log.writes,[])
  app.assertHealthy()
})

test('file management rechecks the failed host without double-decoding entities or rereading valid files',async t=>{
  const {app,log,reads,requested}=await ownSite(t)
  const {page}=app
  page.setDefaultTimeout(12000)
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('.md-source .cm-content').click()
  const raw=host+'/图(1).png?width=800&amp;amp;size=A+B%2BC'
  const address=photo.replace('&size','&amp;size')
  await page.keyboard.insertText('![甲]('+host+'/public)\n\n![乙]('+raw+' "原图注")')
  await page.getByRole('button',{name:'媒体与附件'}).click()
  await page.getByRole('button',{name:'管理文件'}).click()
  const dialog=page.locator('dialog.resources[open]')
  await dialog.getByRole('button',{name:'检查正文图片'}).click()
  await dialog.getByText('1 处需处理').waitFor()
  assert.deepEqual(await requested(),[])
  await dialog.getByRole('button',{name:'允许读取图床'}).click()
  await dialog.getByText('图片均可读取').waitFor()
  await dialog.getByRole('button',{name:/将全部 2 张外链图片存到本机/}).click()
  await page.getByText(/已将 2 张图片存到本机/).first().waitFor()
  const editor=await page.locator('.md-source .cm-content').innerText()
  assert.match(editor,/原图注/)
  assert.doesNotMatch(editor,/author\.test|图片未导入/)
  assert.deepEqual(reads.filter(src=>src!==address),[host+'/public'])
  assert.equal(reads.filter(src=>src===address).length,3)
  assert.deepEqual(log.writes,[])
  app.assertHealthy()
})

test('declining the browser permission keeps signed addresses out of the editor without dropping body paragraphs',async t=>{
  const {app,log,reads}=await ownSite(t)
  const {page}=app
  await page.evaluate(()=>{chrome.permissions.request=async()=>false})
  const privateLink=photo+'&token=sample-secret'
  await paste(page,'保留开头\n\n![配图]('+privateLink+')\n\n末段核对',async()=>{
    await page.getByRole('button',{name:'允许读取图床'}).click()
  })
  const text=await page.locator('.md-source .cm-content').innerText()
  assert.match(text,/保留开头.*图片未导入.*末段核对/s)
  assert.doesNotMatch(text,/author\.test|sample-secret|token/)
  assert.deepEqual(reads,[privateLink,privateLink])
  assert.deepEqual(log.writes,[])
  app.assertHealthy()
})
