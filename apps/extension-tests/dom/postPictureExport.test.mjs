import assert from 'node:assert/strict'
import test,{after} from 'node:test'
import {JSDOM} from 'jsdom'
import {hooks,studio} from './studioHooks.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/'})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser'])globalThis[key]=dom.window[key]
Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{controller:{scriptURL:location.origin+'/article-files.js'}}})
const {unzipSync,strFromU8}=studio('fflate')
const {postPictureZip}=await import('../../studio/src/postPictureExport.ts')
const {imagePath}=await import('../../studio/src/articleFiles.ts')
const {deliveryCorrection}=await import('../../studio/src/correctionHints.ts')
const correction=record=>deliveryCorrection(record,record.article.targets[0])
const picture=(text,type='image/png')=>new Response(text,{headers:{'content-type':type}})
const task=(body,picturePlan,changes={},id='reddit')=>({
  id:'internal',created:1,article:{title:'private',body,targets:[id],...changes},
  [id]:{state:'created',url:'private',integrity:{version:1,platform:id,images:'links',picturePlan}}
})
function setup(t){
  const cache=new Map()
  const reads=[],requests=[],closed=[]
  globalThis.caches={open:async()=>({match:async key=>{reads.push(key);return cache.get(key)?.clone()}})}
  globalThis.createImageBitmap=async blob=>{
    const data=await blob.text()
    if(data==='broken')throw Error('decode failure with private url')
    return {close(){closed.push(data)}}
  }
  t.mock.method(globalThis,'fetch',async(url,opts)=>{requests.push({url:String(url),opts});return picture('remote','image/jpeg')})
  return {cache,reads,requests,closed}
}
async function unpack(result){
  return Object.fromEntries(Object.entries(unzipSync(new Uint8Array(await result.file.blob.arrayBuffer()))).map(([k,v])=>[k,strFromU8(v)]))
}
const pack=(record,signal=new AbortController().signal)=>postPictureZip(record,record.article.targets[0],signal,()=>{})

test('manual forum download keeps effective cover and repeated numbers, without touching public links or code samples',async t=>{
  const {cache,reads,requests,closed}=setup(t)
  const path=await imagePath(new Blob(['same']))
  cache.set(path,picture('same'))
  const cover='/_linkgo/files/image/team'
  cache.set(cover,picture('forum cover','image/webp'))
  const article=task('','plpp',{
    cover:'/_linkgo/files/image/default',
    variants:{reddit:{cover}},
    markdown:'`![code](https://secret.invalid/do-not-open)`\n\n![public](https://img.example.com/safe)\n\n![one]('+path+'#a)\n\n![two]('+path+'#b)'
  })
  const before=structuredClone(article)
  const pending=correction(article)
  assert.equal(pending.missingPictures,true)
  assert.deepEqual(reads,[])
  const result=await pack(article)
  assert.equal(result.file.filename,'Reddit-待补配图.zip')
  assert.deepEqual(await unpack(result),{'配图 1.webp':'forum cover','配图 3.png':'same','配图 4.png':'same'})
  assert.deepEqual(reads,[cover,path])
  assert.deepEqual(requests,[])
  assert.deepEqual(closed,['forum cover','same'])
  assert.doesNotMatch(result.message+JSON.stringify(pending),/secret|private|default|\/_linkgo/)
  assert.deepEqual(article,before)
})

test('a reused cover has no extra number, text-only public image is retrievable without copying its address',async t=>{
  const {cache,requests}=setup(t)
  const cover='/_linkgo/files/image/same'
  cache.set(cover,picture('cover','image/gif'))
  const source='https://files.example.org/photo?signature=private'
  const record=task('<p><img src="'+cover+'"></p><p><a href="https://other.example.com">name<img src="'+source+'"></a></p>','pt',{cover},'stackoverflow')
  const result=await pack(record)
  assert.equal(result.file.filename,'Stack Overflow-待补配图.zip')
  assert.deepEqual(await unpack(result),{'配图 1.gif':'cover','配图 2.jpg':'remote'})
  assert.equal(requests.length,1)
  assert.equal(requests[0].url,source)
  const {credentials,referrerPolicy,redirect}=requests[0].opts
  assert.deepEqual([credentials,referrerPolicy,redirect],['omit','no-referrer','error'])
  assert.doesNotMatch(result.message+JSON.stringify(correction(record)),/signature|photo|private/)
})

test('partial recovery identifies exact gaps without reading unsafe sources or renumbering valid files',async t=>{
  const {cache,reads,requests}=setup(t)
  const path=await imagePath(new Blob(['correct bytes']))
  cache.set(path,picture('wrong bytes'))
  const last='/_linkgo/files/image/last'
  cache.set(last,picture('last'))
  cache.set('/_linkgo/files/image/wrong',picture('broken'))
  const values=[path+'#crop','https://localhost/1','https://127.0.0.1/2','https://user:password@bad.example/x','/_linkgo/files/image/wrong',last]
  const record=task(values.map(value=>'<img src="'+value+'">').join(''),'p'.repeat(values.length))
  const result=await pack(record)
  assert.match(result.message,/1、2、3、4、5 未打包/)
  assert.doesNotMatch(result.message,/password|localhost|private|broken/)
  assert.deepEqual(await unpack(result),{'配图 6.png':'last'})
  assert.deepEqual(reads,[path,'/_linkgo/files/image/wrong',last])
  assert.deepEqual(requests,[])
})

test('stale, malformed, dismissed and uncertain receipts cannot trigger any read, cancellation cannot produce a file',async t=>{
  const {cache,reads,requests}=setup(t)
  const body='<img src="/_linkgo/files/image/test">'
  cache.set('/_linkgo/files/image/test',picture('test'))
  for(const change of [{verificationWarning:'unknown'},{state:'error'},{contentReviewed:true},{state:'waitingEditor'}]){
    const record=task(body,'p')
    Object.assign(record.reddit,change)
    assert.equal((await pack(record)).file,undefined)
    assert.equal(correction(record)?.missingPictures,undefined)
  }
  for(const plan of ['pp','l','ppsecret',undefined]){
    const record=task(body,plan)
    assert.equal((await pack(record)).file,undefined)
    assert.equal(correction(record)?.missingPictures,undefined)
  }
  assert.deepEqual(reads,[])
  assert.deepEqual(requests,[])
  const controller=new AbortController()
  globalThis.createImageBitmap=async()=>{controller.abort();return {close(){}}}
  await assert.rejects(pack(task(body,'p'),controller.signal),{name:'AbortError'})
})

test('download can be stopped and restarting or switching tasks never saves old bytes',async t=>{
  const {createElement}=studio('react')
  const {createRoot}=studio('react-dom/client')
  const {DeliveryCorrection}=await import('../../studio/src/DeliveryCorrection.tsx')
  const container=document.createElement('div')
  document.body.append(container)
  const root=createRoot(container)
  t.after(()=>{root.unmount();container.remove()})
  const render=record=>root.render(createElement(DeliveryCorrection,{task:record,id:'reddit',busy:false,onReview:()=>assert.fail('download is not a manual review')}))
  const action=text=>Array.from(container.querySelectorAll('button')).find(el=>el.textContent===text)
  const download=()=>action('下载待补配图')
  const requests=[],downloads=[]
  const nativeTimeout=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(...args)=>{
    const timer=nativeTimeout(...args)
    if(args[1]===30000)timer.unref()
    return timer
  })
  t.mock.method(dom.window.HTMLAnchorElement.prototype,'click',function(){downloads.push(this.download)})
  t.mock.method(globalThis,'fetch',(url,opts)=>new Promise(resolve=>requests.push({url,signal:opts.signal,finish:()=>resolve(picture('mock image'))})))
  globalThis.createImageBitmap=async()=>({close(){}})
  const record=task('<img src="https://img.example.org/frozen?secret=1">','p')
  const before=structuredClone(record)
  render(record)
  await t.waitFor(()=>assert.ok(download()))
  assert.equal(requests.length,0)
  const begin=async n=>{
    download().click()
    await t.waitFor(()=>assert.equal(requests.length,n))
    assert.ok(action('取消下载'))
    return requests.at(-1)
  }
  const cancelled=await begin(1)
  action('取消下载').click()
  await t.waitFor(()=>assert.ok(download()))
  assert.ok(cancelled.signal.aborted)
  cancelled.finish()
  const old=await begin(2)
  render({...record,id:'next'})
  await t.waitFor(()=>assert.ok(old.signal.aborted))
  old.finish()
  const changed=await begin(3)
  render({...task('<img src="https://img.example.org/second?secret=2">','t'),id:'next'})
  await t.waitFor(()=>assert.ok(changed.signal.aborted))
  changed.finish()
  const current=await begin(4)
  assert.match(String(current.url),/second/)
  assert.deepEqual(downloads,[])
  current.finish()
  await t.waitFor(()=>assert.match(container.textContent,/已打包 1 张/))
  assert.deepEqual(downloads,['Reddit-待补配图.zip'])
  assert.doesNotMatch(container.textContent,/secret|https:|private/)
  assert.deepEqual(record,before)
})
