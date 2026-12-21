// Run in a dedicated Node process. Exercise both real adapters against
// in-memory transports. No accounts, network or local manuscripts required.
import assert from 'node:assert/strict'
import {crc32,deflateSync} from 'node:zlib'
import {setTimeout as sleep} from 'node:timers/promises'
import {distributeJuejin} from '../extension/juejinUpload.js'
import {communityDraft,markdownForm} from '../extension/communityDraft.js'

// Specify a duration in seconds for a spaced soak or --rounds=N for a
// repeatable burst. Timings cover local processing, not real site latency.
const requested=process.argv[2]??'0'
const burst=requested.startsWith('--rounds=')?Number(requested.slice(9)):undefined
if(burst!==undefined)assert.ok(Number.isInteger(burst)&&burst>0&&burst<=1000)
const seconds=burst?0:Number(requested)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)
function uint(value){
  const b=Buffer.alloc(4)
  b.writeUInt32BE(value)
  return b
}
function chunk(name,data){
  const content=Buffer.concat([Buffer.from(name),data])
  return Buffer.concat([uint(data.length),content,uint(crc32(content))])
}
// Ten distinct 512 x 512 RGBA PNG files, ~1 MiB each. Uncompressed
// DEFLATE makes the memory load deterministic even for flat test colors.
function photo(i){
  const pixels=Buffer.alloc(512*(1+512*4),i*20+55)
  for(let y=0;y<512;y++)pixels[y*2049]=0
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([uint(512),uint(512),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(pixels,{level:0})),chunk('IEND',Buffer.alloc(0))])
}
const photos=Array.from({length:10},(_,i)=>photo(i))
const sources=photos.map(p=>'data:image/png;base64,'+p.toString('base64'))
const excerpt='降水前后，十个站点的骑行量变化 🌿'
const title='骑行流量的变化'
const section='周六清晨，从河堤沿着小路向东，逐站记录双向流量。'.repeat(45)
const body=Array.from({length:11},(_,i)=>[
  '#'.repeat(1+i%6)+' 站点 '+(i+1),section,'![实测](asset-'+i+'-end)',
  ['~~~python\n# a < b\nif a:\n    print("$x$")\n~~~','|时段|数量|\n|---|---:|\n|上午|42|',
   '> 记录 $x_i$ 的变化','1. 出发\n   - 复测\n2. 返回','$$\nx = \\frac{a}{b}\n$$'][i%5]
].join('\n\n')).join('\n\n')+'\n\n核对结束'
const images=Array.from({length:11},(_,i)=>({marker:'asset-'+i+'-end',source:sources[i%10]}))
const entry='https://cloud.tencent.com/developer/article/write-new'
const jj='https://p0-xt.juejin.cn/tos-cn-i-73owjymdk6/'
const cdn='https://example.org/tc/'
const expected=root=>body.replace(/asset-(\d+)-end/g,(_,n)=>root+(Number(n)%10))
globalThis.FileReader=class {
  async readAsDataURL(blob){
    this.result='data:image/png;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload()
  }
}
async function run(round){
  const taskId='media-'+round
  const article={title,excerpt,taskId,markdown:body,images,cover:images[0].marker,coverFirst:true}
  const failed=(round+2)%10
  const storage={},tabs=new Map(),tcUploads=[],puts=[],writes=[],checks=[]
  let tabId=0,grant=-1,saved=false,interrupted=false
  const success=data=>Response.json({err_no:0,data})
  globalThis.fetch=async(input,options={})=>{
    if(input.startsWith('data:image/png;base64,'))return new Response(Buffer.from(input.slice(22),'base64'),{headers:{'Content-Type':'image/png'}})
    const url=new URL(input)
    if(url.pathname.endsWith('/user/get'))return success({user_id:'123'})
    if(url.pathname.endsWith('/gen_token'))return success({token:{AccessKeyId:'mock',SecretAccessKey:'mock',SessionToken:'mock'}})
    if(url.searchParams.get('Action')==='ApplyImageUpload'){
      const StoreUri='tos-cn-i-73owjymdk6/'+(++grant)
      return Response.json({Result:{UploadAddress:{StoreInfos:[{StoreUri,Auth:'mock'}],SessionKey:'mock',UploadHosts:['a.bytedtos.com']}}})
    }
    if(options.method==='PUT'){
      assert.ok(photos[grant]?.equals(options.body))
      puts.push(grant)
      return new Response()
    }
    if(url.searchParams.get('Action')==='CommitImageUpload')
      return Response.json({Result:{Results:[{Uri:'tos-cn-i-73owjymdk6/'+grant,UriStatus:2000}]}})
    if(url.pathname.endsWith('/get_img_url')){
      const id=Number(url.searchParams.get('uri').split('/').at(-1))
      return success({main_url:jj+id+(id===failed?'?x-expires=1':''),backup_url:jj+id})
    }
    if(url.pathname.endsWith('/article_draft/create')){
      const payload=JSON.parse(options.body)
      assert.equal(payload.mark_content,expected(jj))
      assert.equal(payload.brief_content,excerpt)
      assert.equal(payload.cover_image,jj+'0')
      writes.push('juejin')
      return success({id:'987'})
    }
    throw Error('Unexpected transport '+url.pathname)
  }
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(storage),set:async data=>Object.assign(storage,structuredClone(data))}},
    tabs:{
      create:async({url,active})=>{assert.equal(active,false);tabs.set(++tabId,url);return {id:tabId}},
      get:async id=>({id,url:tabs.get(id),status:'complete'}),
      remove:async id=>tabs.delete(id)
    },
    scripting:{executeScript:async({target,func,args})=>{
      const id=target.tabId
      if(func.name==='watchExcerpt'){
        if(args[3]==='verify'){assert.equal(args[2],excerpt);checks.push(tabs.get(id))}
        return [{result:{matches:true}}]
      }
      if(tabs.get(id).startsWith('https://juejin.cn/editor/drafts/'))return [{result:expected(jj)}]
      assert.equal(func,markdownForm)
      const [,mode,,markdown,src]=args
      if(mode==='image'){
        const i=sources.indexOf(src)
        assert.ok(i>=0)
        tcUploads.push(i)
        if(i===failed&&!interrupted){interrupted=true;return []}
        return [{result:{url:cdn+i}}]
      }
      if(mode==='write'||mode==='verify'){
        assert.equal(markdown,expected(cdn))
        if(mode==='write'){writes.push('tencent');saved=true;tabs.set(id,entry+'?draftId=456')}
        else assert.ok(saved)
      }
      return [{result:{account:'654',verified:true}}]
    }}
  }
  const report=()=>{}
  const send=verifyOnly=>Promise.all([
    distributeJuejin({...article,verifyOnly},report,undefined,undefined,()=>assert.fail('summary changed')),
    communityDraft({...article,platform:'tencent',verifyOnly},report)
  ])
  const started=performance.now()
  const received=await send(false)
  const savedAt=performance.now()
  assert.deepEqual(received,await send(true))
  const verifiedAt=performance.now()
  assert.deepEqual(writes.sort(),['juejin','tencent'])
  assert.deepEqual(puts,photos.map((_,i)=>i))
  assert.deepEqual(tcUploads,puts.flatMap(i=>i===failed?[i,i]:[i]))
  assert.equal(checks.length,4)
  assert.equal(tabs.size,0)
  assert.doesNotMatch(JSON.stringify(storage),/data:image|核对结束/)
  return {send:savedAt-started,check:verifiedAt-savedAt}
}
const start=performance.now()
const timings=[]
let rounds=0
console.log({bytes:photos.reduce((sum,p)=>sum+p.length,0),chars:body.length})
do{
  timings.push(await run(++rounds))
  const remaining=seconds*1000-(performance.now()-start)
  if(rounds===1||rounds%10===0)console.log({rounds,submissions:2*rounds,checks:4*rounds})
  if(burst?rounds>=burst:remaining<=0)break
  if(!burst)await sleep(Math.min(remaining,30000))
}while(true)
if(rounds>=20){
  const stats=key=>{
    const sorted=timings.map(item=>item[key]).sort((a,b)=>a-b)
    const percentile=p=>Math.round(sorted[Math.ceil(p*rounds)-1])
    return {p50:percentile(.5),p95:percentile(.95)}
  }
  console.log('Mock transport only (ms)',{send:stats('send'),check:stats('check')})
}
console.log('OK',{rounds,submissions:2*rounds,checks:4*rounds,interruptions:rounds})
