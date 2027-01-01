import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'
import {photo} from '../fixturePng.mjs'
import {ImageDenied,isClipboardCdn,storageProvider} from '../../studio/scripts/clipboardCdn.mjs'
import providers from '../../studio/scripts/objectStorage.json' with {type:'json'}
import sourceImages from '../../studio/scripts/sourceImages.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176'})
for(const k of ['window','document','NodeFilter','Node','HTMLElement','Element','DOMParser'])globalThis[k]=dom.window[k]
after(()=>{hooks.deregister();dom.window.close()})
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const {inspectBody,checkDistributionPictures}=await import('../../studio/src/preflight.ts')
const {articleResources,saveLinkedPictures}=await import('../../studio/src/editorResources.ts')
const {prepareOriginals}=await import('../../studio/src/distributionImages.ts')
const {fetchSourceImage,needsSourceReader}=await import('../../studio/src/sourceArticle.ts')
const {taskImages}=await import('../../studio/src/sendDraft.ts')
const {exportMarkdown}=await import('../../studio/src/markdownExport.ts')
const {platformPaste}=await import('../../studio/src/platformClipboard.ts')
const {extensionId}=await import('../../studio/src/extensionClient.ts')
const {ImageHostNeeded,requestImageAccess,publicPicture,privateImageUrl}=await import('../../studio/src/imageAccess.ts')
const origin='https://pictures-1250000000.cos.ap-guangzhou.myqcloud.com'
const query='?imageMogr2/thumbnail/640x&q-sign-time=100;200&q-signature=private%2Ftest%3D&x-cos-security-token=A+B%2BC'
const pic=origin+'/%E5%9B%BE(1)%20copy.png'+query
const binary={'content-type':'application/octet-stream'}
const files=Array.from({length:8},(_,i)=>photo(i,8))
const signal=new AbortController().signal
const platformIds=['csdn','wechat','tencent','51cto','infoq','juejin','zhihu','huawei','huaweidev','aliyun','volcengine','bilibili','toutiao']
const plan=pictures=>({pictures,allowed:platformIds,blocked:[],changes:[]})
const storageImages=[
  'https://blog.oss-cn-shanghai.aliyuncs.com/图(1).png?x-oss-process=image/resize,m_lfit,w_600&x-oss-signature=A+B%2B%2F',
  'https://blog.obs.cn-south-1.myhuaweicloud.com/资源%20图.png?AccessKeyId=demo&Signature=A%2FB%3D&Expires=100',
  'https://blog.tos-cn-beijing.volces.cn/photos/1?X-Tos-Credential=demo%2F2026&X-Tos-Signature=test',
  'https://blog.gz.bcebos.com/photo?authorization=bce-auth-v1%2Ftest',
  'https://bucket.s3.eu-west-1.amazonaws.com/1?X-Amz-Credential=demo%2F1&X-Amz-Signature=test',
  'https://custom.author.test/file/v1?X-Obs-Security-Token=secret&x-image-process=image/resize,w_640',
  'https://cdn.author.test/file%2Fv1?imageView2/2/w/640&e=92&token=secret%2B%3D',
  'https://account.blob.core.windows.net/img/name?sv=1&se=2&sig=a%2Bb'
].map(value=>new URL(value).href)

function packaged(t){
  globalThis.location=new URL('chrome-extension://sample/index.html')
  globalThis.createImageBitmap=async blob=>{
    assert.equal(blob.type,'image/png')
    const bytes=Buffer.from(await blob.arrayBuffer())
    assert.ok(files.some(data=>data.equals(bytes)))
    return {close(){}}
  }
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>{delete globalThis.location;delete globalThis.createImageBitmap;delete globalThis.FileReader})
}

test('COS permissions cover public object endpoints only, including the acceleration endpoint',()=>{
  const {host_permissions}=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url)))
  const grants=host_permissions.filter(p=>p.includes('myqcloud.com'))
  for(const region of ['ap-guangzhou','ap-shanghai','ap-beijing-1','ap-chengdu','ap-hongkong','na-siliconvalley','eu-frankfurt','accelerate']){
    assert.ok(grants.includes('https://*.cos.'+region+'.myqcloud.com/*'),region)
  }
  for(const grant of grants){
    assert.match(grant,/^https:\/\/\*\.cos\.[a-z0-9-]+\.myqcloud\.com\/\*$/)
    const url=new URL(grant.replace('*','example-1250000000').replace('/*','/assets/1'))
    assert.ok(isClipboardCdn(url))
    assert.ok(needsSourceReader(url))
  }
  assert.ok(isClipboardCdn(new URL('https://cos.ap-beijing.myqcloud.com/pics-1250000000/image.png')))
  for(const url of [origin,origin+'/',origin+'.bad.example/p.png',origin+':9000/p.png',
    pic.replace('https:','http:'),pic.replace('https://','https://user@'),pic.replace('pictures-','a.b-'),
    pic.replace('ap-guangzhou','not-a-region'),pic.replace('.cos.','.cos-internal.'),
    'https://myqcloud.com/image.jpg','https://console.myqcloud.com/image.png',
    'https://cos.ap-beijing.myqcloud.com/myfile','https://127.0.0.1/image.png']){
    assert.equal(isClipboardCdn(new URL(url)),false,url)
  }
})

test('eight COS originals including a repeated signed image are read once across 13 destinations',async t=>{
  packaged(t)
  const urls=[pic,...files.slice(1).map((_,i)=>origin+'/figure-'+i+'.png'+query)]
  const source=['第一段','![首图]('+pic+' "保留图注")',...urls.slice(1).map(url=>'![图]('+url+')'),
    '![再次出现][copy]','[copy]: <'+pic+'>','最后一段'].join('\n\n')
  const {pictures}=inspectBody(renderMarkdown(source,new Map()))
  assert.deepEqual(pictures,[...urls,pic])
  const originals=new Map(),calls=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.redirect,'error')
    calls.push(url.href)
    return new Response(files[urls.indexOf(url.href)],{headers:binary})
  })
  const report=await prepareOriginals(plan(pictures),pic,originals,signal,()=>{})
  assert.deepEqual(report.allowed,platformIds)
  assert.equal(originals.size,8)
  assert.deepEqual((await checkDistributionPictures(report,pic,false,signal,undefined,originals)).failed,[])
  const read=taskImages(undefined,originals)
  for(const id of platformIds){
    assert.deepEqual(await Promise.all(pictures.map(url=>read(url,id,false))),
      [...files,files[0]].map(bytes=>'data:image/png;base64,'+bytes.toString('base64')))
  }
  assert.deepEqual(calls.sort(),urls.sort())
})

test('regional object reader accepts exact public endpoints without trusting service roots, internal hosts or aliases',()=>{
  for(const [provider,sites] of Object.entries(providers))for(const host of sites){
    const url=new URL('https://project-01.'+host+'/images/filename')
    assert.equal(storageProvider(url),provider)
    assert.ok(isClipboardCdn(url))
    assert.ok(needsSourceReader(url))
    for(const src of ['https://'+host+'/list','https://bucket.'+host+'/?list-type=2',
      'https://bucket.'+host+'.bad.test/image','https://extra.bucket.'+host+'/image',
      'https://user@bucket.'+host+'/img','http://bucket.'+host+'/img','https://bucket.'+host+':8443/img']){
      assert.equal(isClipboardCdn(new URL(src)),false,src)
    }
  }
  for(const host of ['console.aliyuncs.com','img.oss-cn-hangzhou-internal.aliyuncs.com',
    'bucket.obs.internal.myhuaweicloud.com','test.tos-cn-beijing-internal.volces.com','img.unknown.bcebos.com',
    'static.author.test','bucket.s3.eu-west-1.amazonaws.com','my.photo.r2.dev']){
    assert.equal(isClipboardCdn(new URL('https://'+host+'/1.png')),false,host)
  }
})

test('mixed public storage and custom HTTPS links retain exact query bytes and do not leak into uploaders',async t=>{
  packaged(t)
  const calls=[]
  const source=storageImages.map((src,i)=>'![图'+i+']('+src.replaceAll('&','&amp;')+' "图注")').join('\n\n')
  const {pictures}=inspectBody(renderMarkdown(source,new Map()))
  assert.deepEqual(pictures,storageImages)
  for(const src of storageImages)assert.ok(needsSourceReader(new URL(src)))
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const index=storageImages.indexOf(url.href)
    assert.ok(index>=0,url.href)
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.redirect,'error')
    calls.push(url.href)
    return new Response(files[index],{headers:binary})
  })
  const originals=new Map()
  const report=await prepareOriginals(plan([...pictures,pictures[2]]),pictures[1],originals,signal,()=>{})
  assert.deepEqual(report.allowed,platformIds)
  const read=taskImages(undefined,originals)
  for(const id of platformIds){
    assert.deepEqual(await Promise.all(pictures.map(src=>read(src,id,false))),
      files.map(bytes=>'data:image/png;base64,'+bytes.toString('base64')))
  }
  assert.deepEqual(calls.sort(),[...storageImages].sort())
})

test('expired cloud links on a custom domain leave a gap while ordinary resize queries and captions survive',async()=>{
  const keys=['X-Tos-Signature','x-obs-security-token','x-oss-credential','%58-OSS-Signature','X-Bce-Security-Token',
    'AccessKeyId','OSSAccessKeyId','authorization','GoogleAccessId','X-Goog-Credential','X-Amz-Credential',
    'token','sig','_upt','auth_key','security-token','q-key-time']
  const signed=keys.map((key,i)=>'https://assets.author.test/'+i+'?width=640&'+key+'=secret%2F'+i)
  const publicUrls=['x-oss-process=image/resize,w_720','x-image-process=image/resize,w_700','imageMogr2/thumbnail/500x',
    'imageView2/2/w/600','format=webp&width=600','x-tos-process=image/resize,w_320'].map(q=>'https://assets.author.test/image?'+q)
  for(const url of signed)assert.equal(privateImageUrl(new URL(url)),true,url)
  for(const url of publicUrls)assert.equal(privateImageUrl(new URL(url)),false,url)
  const markdown=['正文',...signed.map(url=>'[![配图]('+url+')]('+url+')'),
    ...publicUrls.map(url=>'![公开图]('+url+' "保留图注")'),'末段'].join('\n\n')
  const result=await platformPaste(document.createElement('template'),markdown,[])(signal,()=>{},undefined,async()=>{throw new ImageDenied()})
  assert.equal(result.missing,signed.length)
  assert.equal(result.linked,publicUrls.length)
  assert.equal(result.deniedCount,publicUrls.length+signed.length)
  assert.doesNotMatch(result.source,/secret|credential|signature/i)
  assert.match(result.source,/正文.*保留图注.*末段/s)
  assert.deepEqual(inspectBody(renderMarkdown(result.source,new Map())).pictures,publicUrls)
})

test('cloud refusals name the service without the bucket, object path or temporary query',async t=>{
  packaged(t)
  t.mock.method(globalThis,'fetch',async()=>new Response('private details',{status:403}))
  for(const [index,provider] of ['阿里云 OSS','华为云 OBS','火山引擎 TOS','百度云 BOS'].entries()){
    const failed=await prepareOriginals(plan([storageImages[index]]),undefined,new Map(),signal,()=>{})
    assert.deepEqual(failed.allowed,[])
    assert.ok(failed.remoteIssue.includes(provider))
    assert.doesNotMatch(failed.remoteIssue,/private|demo|blog|https|\.png|[?&=]/i)
    assert.equal(failed.imageHosts,undefined)
  }
})

test('DingTalk no-access PNGs are never saved as article images when OSS is enabled',async t=>{
  const placeholder='https://alidocs.oss-cn-zhangjiakou.aliyuncs.com/noAuth.png?cache=1'
  assert.equal(publicPicture(new URL(placeholder)),false)
  assert.ok(publicPicture(new URL(placeholder.replace('alidocs.','album.'))))
  const request=t.mock.method(globalThis,'fetch',async()=>new Response(files[0],{headers:binary}))
  await assert.rejects(fetchSourceImage(placeholder,signal),{name:'Error'})
  assert.equal(request.mock.callCount(),0)
})

test('retained COS links in old tasks use the local reader on localhost and preserve the exact signature',async t=>{
  packaged(t)
  globalThis.location=window.location
  const calls=[]
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    assert.equal(path,'/_linkgo/article-image')
    calls.push(JSON.parse(options.body).address)
    return new Response(files[0],{headers:{'content-type':'image/png'}})
  })
  const read=taskImages()
  const results=await Promise.all(platformIds.map(id=>read(pic,id,false)))
  assert.deepEqual(calls,[pic])
  assert.ok(results.every(src=>src==='data:image/png;base64,'+files[0].toString('base64')))
})

test('a denied COS original pauses uploaders, hides signature and permits one explicit retry',async t=>{
  packaged(t)
  const originals=new Map(),calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url.href)
    return calls.length===1?new Response('<Error>Denied</Error>',{status:403}):new Response(files[0],{headers:binary})
  })
  const check=()=>prepareOriginals(plan([pic]),undefined,originals,signal,()=>{})
  const failed=await check()
  assert.deepEqual(failed.allowed,[])
  assert.match(failed.remoteIssue,/第 1 张图片.*COS.*拒绝.*签名/)
  assert.doesNotMatch(failed.remoteIssue,/1250000000|figure|q-sign|private|token|\.png/)
  assert.equal(calls.length,1)
  assert.equal(originals.size,0)
  assert.deepEqual((await check()).allowed,platformIds)
  assert.equal(calls.length,2)
})

test('COS Markdown entity separators resolve once in preview, file management and offline ZIP',async t=>{
  packaged(t)
  const raw=pic.replaceAll('&','&amp;')
  const source='![图]('+raw+')\n\n![图二][ref]\n\n[ref]: <'+raw+'>\n\n正文'
  const resources=articleResources(source)
  assert.deepEqual(inspectBody(renderMarkdown(source,new Map())).pictures,[pic,pic])
  assert.deepEqual(resources.map(r=>r.url),[pic,pic])
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url.href)
    return new Response(files[0],{headers:binary})
  })
  const saved=await saveLinkedPictures(resources,signal,()=>{},undefined,async()=> '/_linkgo/files/image/abcdef')
  assert.equal(saved.changes.length,2)
  const {blob}=await exportMarkdown({source,title:'模拟稿',images:new Map(),offline:true},signal,()=>{})
  const archive=studio('fflate').unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const md=new TextDecoder().decode(archive['模拟稿.md'])
  assert.doesNotMatch(md,/myqcloud|private/)
  assert.equal(Object.keys(archive).filter(path=>path.endsWith('.png')).length,1)
  assert.deepEqual(calls,[pic,pic])
})

test('local reader accepts COS object bytes but never proxies a custom origin, redirects, error documents or partial images',async t=>{
  const routes={}
  sourceImages.configureServer({middlewares:{use:(name,handler)=>{routes[name]=handler}}})
  const read=async(address,origin='http://127.0.0.1:5176')=>{
    const req={headers:{'content-type':'application/json',host:'127.0.0.1:5176',origin},method:'POST',
      async *[Symbol.asyncIterator](){yield JSON.stringify({address})}}
    const res={statusCode:200,headers:new Headers(),setHeader(k,v){this.headers.set(k,v)},end(bytes){this.bytes=bytes}}
    await routes['/_linkgo/article-image'](req,res)
    return res
  }
  const calls=[]
  const responses=[
    new Response(files[0],{headers:binary}),
    new Response(null,{status:403}),
    new Response(null,{status:403,headers:{'Retry-After':'10'}}),
    new Response('<Error>Private</Error>',{headers:binary}),
    new Response(files[0],{status:206,headers:binary}),
    Response.redirect('https://mmbiz.qpic.cn/no-replay')
  ]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(url.href)
    assert.equal(options.redirect,'manual')
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    return responses.shift()
  })
  assert.equal((await read('https://cdn.author.test/photo.png')).statusCode,400)
  assert.equal((await read(pic,'https://untrusted.test')).statusCode,403)
  assert.equal(calls.length,0)
  const first=await read(pic)
  assert.equal(first.headers.get('content-type'),'image/png')
  assert.deepEqual(first.bytes,files[0])
  for(const status of [403,429,404,502,404]){
    const result=await read(pic)
    assert.equal(result.statusCode,status)
    assert.equal(result.bytes,undefined)
  }
  assert.deepEqual(calls,Array(6).fill(pic))
})

function permissionFixture(t){
  packaged(t)
  const requested=[]
  globalThis.location={protocol:'chrome-extension:',origin:'chrome-extension://'+extensionId,pathname:'/index.html'}
  window.chrome={permissions:{
    async contains({origins}){return origins.includes('https://already.author.test/*')},
    async request({origins}){requested.push(origins);return true}
  }}
  t.after(()=>{delete window.chrome})
  return requested
}

test('only the bundled editor can request an exact, publicly named HTTPS image host',async t=>{
  const requests=permissionFixture(t)
  for(const bad of ['*','*.example.org','localhost','127.0.0.1','intranet','a.local','a.internal','admin.localhost',
    'a.home.arpa','img.example.org:8443','@img.example.org','img.test/a','img.test?secret','img.test#token',
    'img.example.org.','[::1]','cdn.author.test/*','img..test','-example.test','example.test\n']){
    assert.equal(await requestImageAccess([bad]),false,bad)
  }
  assert.equal(await requestImageAccess([]),false)
  for(const src of ['http://img.test/a','https://user:pw@cdn.test/a','https://img.test:666/a','https://2130706433/a']){
    assert.equal(publicPicture(new URL(src)),false)
  }
  assert.deepEqual(requests,[])
  assert.equal(await requestImageAccess(['cdn.author.test','img.author.test','cdn.author.test']),true)
  assert.deepEqual(requests,[['https://cdn.author.test/*','https://img.author.test/*']])
  globalThis.location=window.location
  assert.equal(await requestImageAccess(['cdn.author.test']),false)
  assert.equal(requests.length,1)
})

test('only unavailable hosts with missing access are offered during review, never 403s, broken bytes or timeouts',async t=>{
  const requested=permissionFixture(t)
  const failed='https://img.author.test/private.png?token=private'
  const urls=[failed,'https://already.author.test/failed','https://cdn.author.test/refused',
    'https://cdn.author.test/broken','https://cdn.author.test/timeout','https://cdn.author.test/success']
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname==='/refused')return new Response(null,{status:403})
    if(url.pathname==='/broken')return new Response('login',{headers:binary})
    if(url.pathname==='/timeout')throw new DOMException('timeout','TimeoutError')
    if(url.pathname==='/success')return new Response(files[0],{headers:binary})
    throw new TypeError('Failed to fetch')
  })
  const originals=new Map()
  const result=await prepareOriginals(plan(urls),undefined,originals,signal,()=>{})
  assert.deepEqual(result.imageHosts,['img.author.test'])
  assert.doesNotMatch(result.remoteIssue,/private|token|Failed to fetch/)
  assert.deepEqual([...originals.keys()],[urls.at(-1)])
  assert.deepEqual(requested,[])
})

test('custom host refusal or cancellation keeps the paste safe and never retries without a click',async()=>{
  const host='img.author.test'
  const url='https://'+host+'/pic(1)?a=A+B%2BC&b=2'
  const source='![图]('+url+' "说明")\n\n![图二]('+url+'&token=secret)\n\n末段'
  const paste=()=>platformPaste(document.createElement('template'),source,[])
  const calls=[]
  const fail=async src=>{calls.push(src);throw new ImageHostNeeded(host)}
  const denied=await paste()(signal,()=>{},undefined,fail,async hosts=>{
    assert.deepEqual(hosts,[host])
    return []
  })
  assert.equal(denied.linked,1)
  assert.equal(denied.missing,1)
  assert.doesNotMatch(denied.source,/secret/)
  assert.deepEqual(inspectBody(renderMarkdown(denied.source,new Map())).pictures,[url])
  assert.equal(calls.length,2)
  const controller=new AbortController()
  await assert.rejects(paste()(controller.signal,()=>{},undefined,fail,async()=>{controller.abort();return [host]}),{name:'AbortError'})
  assert.equal(calls.length,4)
})
