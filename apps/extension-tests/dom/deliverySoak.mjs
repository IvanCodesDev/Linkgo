// Workbench -> mock extension. Run once by default, or npm run test:delivery -- 3600.
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {IDBFactory} from 'fake-indexeddb'
import {JSDOM} from 'jsdom'
import {mockReceipts} from './mockReceipts.mjs'

const seconds=Number(process.argv[2]??0)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)
const dom=new JSDOM('',{url:'http://127.0.0.1:5176',pretendToBeVisual:true})
for(const key of ['window','document','location','CustomEvent','NodeFilter','Node','HTMLElement','Element','DOMParser'])globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const originalFetch=fetch
globalThis.fetch=(url,...args)=>{
  assert.match(String(url),/^data:image\//)
  return originalFetch(url,...args)
}
globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}})
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const {taskBodies,taskImages,deliver,unsentTargets}=await import('../../studio/src/sendDraft.ts')
const {saveTask,readTasks}=await import('../../studio/src/tasks.ts')
const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
// Ask the actual local worker only for its feature flags. The mock browser
// exposes no tab creation, network or editor methods.
let receive,capabilities
const noop={addListener(){}}
const manifest=JSON.parse(readFileSync(new URL('../../extension/manifest.json',import.meta.url),'utf8'))
globalThis.chrome={tabs:{onRemoved:noop,onUpdated:noop},windows:{onRemoved:noop},runtime:{
  getManifest:()=>manifest,onConnectExternal:noop,onMessageExternal:{addListener(fn){receive=fn}}
}}
await import('../../extension/worker.js')
receive({type:'capabilities'},{origin:location.origin,frameId:0},reply=>{capabilities=reply})
assert.deepEqual([...capabilities.platforms].sort(),Object.keys(mockReceipts('check')).sort())
const start=performance.now()
let rounds=0,posted=0,dropped=0
async function run(){
  const id='batch-'+(++rounds),receipts=mockReceipts(id)
  const targets=Object.keys(receipts)
  if(rounds%2===0)targets.reverse()
  const code='~~~python\n# $t$ 样本\nprint("a < b & c")\n~~~'
  const chapters=Array.from({length:12},(_,i)=>[
    '#'.repeat(1+i%6)+' 站点 '+(i+1),
    '第 $i$ 站，变化量 $\\Delta x$。**峰值**与[样本](https://example.org/data?q=3&n=2)对比。',
    '!['+i+'](/_linkgo/files/image/'+(1000+i%11)+')',
    [code,'> 雨后采样\n> 第二行','| 时段 | 计数 |\n| --- | ---: |\n| 上午 | 12 |','1. 第一项\n   - 嵌套项\n2. 第二项'][i%4]
  ].join('\n\n'))
  const markdown=[...chapters,'$$\n\\bar{x}=\\frac{1}{n}\\sum_{i=1}^n x_i\n$$','核对结束 '+id].join('\n\n')
  const article={id,title:'模拟骑行观测 '+id,targets,markdown,body:renderMarkdown(markdown,new Map()),
    cover:'/_linkgo/files/image/2000',destinations:{feishu:{id:'personal-drive',account:'local'},yuque:{id:'1',account:'local'}}}
  const task={id,created:Date.now(),article}
  const jobs=[],reads=[]
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply(structuredClone(capabilities))
    if(['deliveryStatus','wechatStatus'].includes(message.type)){
      const platform=message.platform??'wechat'
      reads.push(platform)
      return reply({result:receipts[platform],attempt:message.attempt})
    }
    jobs.push(structuredClone(message))
    // Lose each platform's start acknowledgement once every three rounds.
    // Only a status read may recover the result, never a duplicate handoff.
    if((rounds+capabilities.platforms.indexOf(message.platform))%3===0){
      dropped++
      return reply()
    }
    reply({accepted:true})
  }}}
  await saveTask(task)
  const image=taskImages(async()=>photo),body=taskBodies(article)
  await Promise.all(targets.map(p=>deliver(task,p,{},image,body)))
  const [stored]=await readTasks(id)
  assert.ok(stored)
  for(const p of targets)assert.equal(stored[p]?.state,'created',p+' '+JSON.stringify(stored[p]))
  assert.deepEqual(unsentTargets(stored),[])
  assert.equal(stored.article.markdown,markdown)
  assert.equal(jobs.length,targets.length)
  assert.deepEqual(reads.sort(),[...targets].sort())
  for(const p of targets){
    const m=jobs.find(j=>j.platform===p)
    assert.equal(m?.taskId,id,p)
    assert.equal(m.type,p==='wechat'?'wechatStart':'deliveryStart')
    assert.ok(m.html.includes('核对结束 '+id))
    assert.doesNotMatch(m.html,/\/_linkgo\/files|data:image/)
    assert.equal(m.html.match(/<pre\b/g)?.length,3)
    assert.equal(m.html.match(/<table\b/g)?.length,3)
    assert.equal(m.html.match(/站点 /g)?.length,12)
    assert.equal(!!m.cover,p!=='baijiahao')
    const first=['csdn','tencent','51cto','infoq','zhihu','aliyun','volcengine','oschina','xiaohongshu','bilibili','yuque','feishu'].includes(p)
    assert.equal(stored[p].coverPlacement,p==='baijiahao'?undefined:first?'firstImage':'native',p)
    const formulas=p==='wechat'?25:Number(['oschina','feishu','weibo','bilibili','primebot','toutiao','baijiahao','infoq','xiaohongshu','douyin','x'].includes(p))
    assert.equal(m.html.match(/<img\b/g)?.length,12+Number(first)+formulas,p)
    if(p==='feishu'){
      assert.equal(m.images.length,0)
      assert.ok(Buffer.from(m.word,'base64').subarray(0,2).equals(Buffer.from('PK')))
    }else{
      assert.equal(new Set(m.images.map(i=>i.marker)).size,m.images.length)
      assert.equal(m.images.filter(i=>!i.formula).length,p==='baijiahao'?11:12,p)
      for(const i of m.images)assert.ok(m.html.includes(i.marker)||i.marker===m.cover)
    }
    if(p==='oschina'){
      assert.match(m.markdown,/变化量 Δx/)
      assert.doesNotMatch(m.markdown,/\\frac/)
      assert.ok(m.markdown.includes(code))
    }
  }
  posted+=jobs.length
  if(rounds===1||rounds%10===0)console.log({rounds,posted,seconds:Math.round((performance.now()-start)/1000)})
}
try{
  do{
    await run()
    const left=seconds*1000-(performance.now()-start)
    if(left<=0)break
    await sleep(Math.min(left,30000))
  }while(true)
  console.log('OK',{rounds,posted,dropped,seconds:Math.round((performance.now()-start)/1000)})
}finally{
  hooks.deregister()
  dom.window.close()
}
