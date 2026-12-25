// Opt-in single pass with real ZIP bytes. Never opens an account or a real cache.
// npm run test:media -- 255
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {createHash} from 'node:crypto'
import {JSDOM} from 'jsdom'

const mib=Number(process.argv[2]??80)
assert.ok(Number.isInteger(mib)&&mib>0&&mib<=255)
const dom=new JSDOM('',{url:'http://localhost:5176'})
for(const name of ['window','document','Node','NodeFilter','HTMLElement','Element','location'])globalThis[name]=dom.window[name]
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const {digest,assetKey}=await import('../../studio/src/articleFiles.ts')
const {archive}=await import('../../studio/src/markdownExport.ts')
const {inspectArchive}=await import('../../studio/src/markdownArchive.ts')
const {importMarkdown}=await import('../../studio/src/markdownImport.ts')
const {backupLibrary,inspectLibrary,repairFromBackup}=await import('../../studio/src/libraryBackup.ts')
const {signal}=new AbortController()
const noop=()=>{}
globalThis.fetch=()=>assert.fail('unexpected network request')
const data=Buffer.alloc(1024*1024,0xbe)
const expected=createHash('sha256')
const chunk=new Blob([data])
const pieces=[]
for(let i=0;i<mib;i++){pieces.push(chunk);expected.update(data)}
pieces.push('end')
const hash=expected.update('end').digest('hex')
const type='video/mp4'
const clip=new Blob(pieces,{type})
const path='/_linkgo/files/video/'+await assetKey(type,'',hash,signal)
const markdown='第一段\n\n[录屏]('+path+')\n\n末段'
let maxRead=0,reads=0
function guard(archive){
  const slice=archive.slice.bind(archive)
  archive.arrayBuffer=()=>assert.fail('whole archive read')
  archive.slice=(...args)=>{
    const part=slice(...args)
    const bytes=part.arrayBuffer.bind(part)
    part.arrayBuffer=()=>{
      reads++
      maxRead=Math.max(maxRead,part.size)
      assert.ok(part.size<=2*1024*1024)
      return bytes()
    }
    return part
  }
  return archive
}
async function single(){
  const zip=archive(signal)
  await zip.add('assets/file-1.mp4',clip)
  await zip.add('录屏.md',new Blob(['# 录屏\n\n'+markdown.replace(path,'assets/file-1.mp4')]))
  const input=guard(new File([zip.finish()],'录屏.zip'))
  const progress=[]
  const plan=await inspectArchive(input,signal,value=>progress.push(value))
  assert.equal(progress.at(-1),100)
  assert.ok(progress.length>1&&progress.every((value,i)=>!i||value>progress[i-1]))
  const copy=await importMarkdown(plan,signal,noop,undefined,async file=>{
    assert.equal(file.type,type)
    assert.equal(await digest(file),hash)
    return path
  })
  assert.equal(copy.markdown,markdown)
  assert.equal(copy.title,'录屏')
}
async function library(){
  let writes=0
  Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin+'/article-files.js'}}})
  globalThis.caches={has:async()=>true,open:async()=>({
    match:async url=>{
      assert.equal(url,path)
      return {ok:true,status:200,headers:new Headers({'Content-Length':String(clip.size)}),blob:async()=>clip}
    },
    put:async(url,response)=>{
      assert.equal(url,path)
      const sink=createHash('sha256')
      for await(const bytes of response.body)sink.update(bytes)
      assert.equal(sink.digest('hex'),hash)
      writes++
    }
  })}
  const article={id:'demo',title:'录屏',body:'',markdown,targets:[]}
  const {blob}=await backupLibrary([article,{...article,id:'other'}],signal,noop)
  const input=guard(blob)
  const cancelled=new AbortController()
  await assert.rejects(inspectLibrary(input,cancelled.signal,()=>cancelled.abort()),{name:'AbortError'})
  assert.equal(writes,0)
  assert.deepEqual(await repairFromBackup(input,[path,path],signal,noop),[path])
  assert.equal(writes,1)
}
try{
  for(const run of [single,library]){
    const start=performance.now()
    await run()
    console.log({test:run.name,mib,ms:Math.round(performance.now()-start),reads,maxRead})
    reads=maxRead=0
  }
}finally{hooks.deregister();dom.window.close()}
