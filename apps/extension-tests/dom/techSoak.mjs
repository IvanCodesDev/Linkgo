// npm run test:tech -- 3600. All three platforms use the real Studio,
// worker and serializers with in-memory tabs, uploads and receipts.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as pause} from 'node:timers/promises'
import {photo} from '../fixturePng.mjs'

// Install before the harness imports any extension module. A source-only
// run is still available when editing a platform before rebuilding.
const packed=process.argv.includes('--packed')?await import('../packedExtension.mjs'):undefined
const {doc,simulate,platforms,urls,addresses,tags,readRoute,ids}=await import('./techHarness.mjs')

const {deliver,taskBodies,taskImages,retryableTargets}=await import('../../studio/src/sendDraft.ts')
const {readTasks,saveTask,uncertainSave}=await import('../../studio/src/tasks.ts')
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const seconds=Number(process.argv.slice(2).find(arg=>arg!=='--packed')??0)
assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=86400)

// Multiple references, including the same image in a table and as cover.
// Use distinct, valid PNGs to make incorrect deduplication observable.
const interruptions=[4,7,11,1,6,10]
const coverage=new Map(platforms.map(name=>[name,{positions:new Set(),checks:new Set()}]))
const photos=new Map(Array.from({length:11},(_,i)=>['/_linkgo/files/image/'+(501+i),
  'data:image/png;base64,'+photo(i,40).toString('base64')]))
const pics=[...photos.keys()]
function article(round){
  const task=doc('cnblogs')
  const markdown=[
    '## 分组对照 '+round,'首段说明，有中文、English 与 🍃，请核对 $x_i$。',
    '<figure><a href="https://example.org/图表"><img src="'+pics[0]+'" alt="首图"></a><figcaption>第一组</figcaption></figure>'+
      '<figure><img src="'+pics[1]+'"><figcaption>第二组</figcaption></figure>',
    '| 指标 | 值 | 图 | 校对 |\n| --- | ---: | --- | --- |\n| $P(A|B)$ | \x60a|b\x60 | '+
      (round%2?'[![第三组|图例][图|号]][图|号]':'![第三组]('+pics[2]+')')+' | 表尾数据 |',
    '~~~python\ndef score(x):\n    return x < 5 and x > 0\n~~~',
    '$$\n\\mathbb{E}_{D,\\epsilon}\\!\\left[(y-\\hat f_D(x))^2\\mid x\\right]\n$$',
    ...pics.slice(3).map((src,i)=>'### 第 '+(i+4)+' 组\n\n原始数据，0 和 1，含 **重点**。\n\n![记录]('+src+')'),
    '![复查]('+pics[2]+')','末段保留 0，END。',...(round%2?['[图|号]: '+pics[2]]:[])
  ].join('\n\n')
  const variants=Object.fromEntries(platforms.map(name=>[name,{title:name+' 图文校对 '+round,excerpt:name+' 独立简介'}]))
  Object.assign(task.article,{targets:platforms,variants,markdown,body:renderMarkdown(markdown,new Map()),cover:pics[2]})
  return task
}

async function run(t,round){
  const {byPlatform,storage,tabs,sent}=simulate(t,platforms)
  const task=article(round)
  const original=structuredClone(task.article)
  const upload=platforms[round%3],recover=platforms[(round+1)%3],slow=platforms[(round+2)%3]
  const failed=byPlatform[upload],pending=byPlatform[recover]
  // Advance per complete rotation: stepping by four through six
  // positions used to exercise only half of them on each target.
  const cycle=Math.floor(round/platforms.length)
  failed.failImage=interruptions[(cycle+round%platforms.length)%interruptions.length]
  const scenario=(cycle+Math.floor(cycle/interruptions.length))%6
  if(scenario===0)pending.saveResponse={status:202,headers:{'Retry-After':'30'}}
  if(scenario===1)pending.wrongBody=true
  if(scenario===2)pending.stale=true
  if(scenario===3)pending.wire=(data,{pathname})=>{
    if(pathname===readRoute[recover]+ids[recover]){
      const post=recover==='cnblogs'?data:recover==='modelscope'?data.Data.Articles[0]:data.result
      post[recover==='modelscope'?'IsPublished':'isPublished']='1'
    }
    return JSON.stringify(data)
  }
  if(scenario===4)pending.otherId=true
  if(scenario===5)pending.onRead=content=>content.replace(/site-([12])\.png/g,(_,n)=>'site-'+(3-Number(n))+'.png')
  byPlatform[slow].delay=1
  const formulas=new Map()
  const labels=new Map([...photos.values()].map((src,i)=>[src,'site-'+(i+1)]))
  for(const name of platforms){
    const state=byPlatform[name]
    state.images=[]
    state.onImage=data=>{
      assert.ok(labels.has(data))
      state.images.push(new URL(labels.get(data)+'.png',urls[name]).href)
    }
  }
  const reads=[]
  const prepare=taskBodies(task.article)
  const read=taskImages(async src=>{
    if(src.startsWith('data:image/svg+xml')){
      const id=formulas.size+1
      const bitmap='data:image/png;base64,'+photo(10+id,40).toString('base64')
      assert.ok(!formulas.has(src))
      formulas.set(src,bitmap)
      labels.set(bitmap,'formula-'+id)
      return bitmap
    }
    assert.ok(photos.has(src),src)
    reads.push(src)
    return photos.get(src)
  })
  await saveTask(task)
  await Promise.all(platforms.map(name=>deliver(task,name,{},read,prepare)))
  const [partial]=await readTasks(task.id)
  assert.equal(partial[slow].state,'created',JSON.stringify(partial[slow]))
  assert.equal(byPlatform[slow].reads,2)
  assert.equal(failed.saves,0)
  assert.equal(failed.uploads,failed.failImage)
  assert.deepEqual(retryableTargets(partial),[upload],JSON.stringify(partial[recover]))
  assert.ok(uncertainSave(recover,partial[recover]),JSON.stringify(partial[recover]))
  assert.equal(pending.saves,1)
  assert.equal(pending.reads,scenario===0?0:scenario===3?1:3)
  const before=pending.requests.length
  const complete=byPlatform[slow].requests.length
  pending.wrongBody=pending.stale=pending.otherId=false
  delete pending.wire
  delete pending.onRead
  const untouched=()=>assert.fail('verification must not read source files or render content')
  await Promise.all([
    deliver(partial,upload,{},read,prepare),
    deliver(partial,recover,{mode:'verify'},untouched,untouched),
    deliver(partial,slow,{},untouched,untouched)
  ])
  const [saved]=await readTasks(task.id)
  assert.deepEqual(saved.article,original)
  assert.deepEqual(reads.sort(),[...pics].sort())
  assert.ok(pending.requests.slice(before).every(req=>req.method==='GET'))
  assert.equal(byPlatform[slow].requests.length,complete)
  assert.equal(sent.length,5)
  assert.equal(tabs.size,1)
  coverage.get(upload).positions.add(failed.failImage)
  coverage.get(recover).checks.add(scenario)
  for(const name of platforms){
    const {saves,uploads,requests,unexpected,form}=byPlatform[name]
    const result=saved[name]
    assert.equal(result.state,'created',JSON.stringify(result))
    assert.equal(result.url,addresses[name])
    assert.ok(!result.excerptMismatch)
    assert.equal(unexpected,undefined)
    assert.ok(!requests.some(req=>/publish/i.test(req.pathname)))
    assert.equal(saves,1)
    assert.equal(uploads,pics.length+Number(name===upload)+(name==='modelscope'?formulas.size:0))
    assert.equal(form.title??form.Title,original.variants[name].title)
    if(name!=='aistudio')assert.equal(form.description??form.Description,original.variants[name].excerpt)
    const content=form.postBody??form.content??form.ContentDraft
    assert.match(content,/第一组.*第二组.*第三组.*表尾数据.*末段保留 0，END。/s)
    assert.doesNotMatch(JSON.stringify(form),/linkgoasset|_linkgo|data:image|signature=|never-persist/)
    if(name==='modelscope'){
      assert.ok(formulas.size>0)
      assert.equal(content.match(/formula-\d+\.png/g)?.length,formulas.size)
      const root=JSON.parse(content)
      assert.equal(tags(root,'tc').length,8)
      assert.match(JSON.stringify(tags(root,'tc').at(-1)),/表尾数据/)
      assert.match(tags(root,'code')[0][1].code,/def score\(x\):\n    return/)
    }
    const expected=pics.map((_,i)=>new URL('site-'+(i+1)+'.png',urls[name]).href)
    const cover=expected[2]
    expected.push(cover)
    if(name==='cnblogs')expected.unshift(cover)
    else assert.equal(form.ImageUrl??form.coverUrl,cover)
    assert.deepEqual(content.match(/https:\/\/[^" ()]+\/site-\d+\.png/g),expected)
  }
  assert.doesNotMatch(JSON.stringify(storage),/data:image|linkgoasset|signature=|never-persist|首段说明|独立简介|local-only/)
  assert.ok(!Object.keys(storage).some(k=>k.startsWith('linkgo:uploads:')))
}

test('multi-image delivery, interrupted uploads and read-only recovery',async t=>{
  const start=performance.now()
  let rounds=0
  do{
    let passed=false
    await t.test('round '+(rounds+1),async sub=>{
      await run(sub,rounds)
      passed=true
    })
    if(!passed)return
    rounds++
    const remaining=seconds*1000-(performance.now()-start)
    if(rounds>=platforms.length*interruptions.length&&remaining<=0)break
    if(remaining>0)await pause(Math.min(remaining,20000))
  }while(true)
  for(const [name,{positions,checks}] of coverage){
    assert.deepEqual(positions,new Set(interruptions),name+' upload interruption coverage')
    assert.equal(checks.size,6,name+' read-only verification coverage')
  }
  if(packed){
    for(const name of ['deliveryJobs.js','techDraft.js','techRequest.js','techAccount.js','modelscopeContent.js','imageData.js','uploadCache.js']){
      assert.ok(packed.loaded.has(name),'Expected a packaged module: '+name)
    }
    console.log('Extension ZIP',packed.sha256,packed.loaded.size,'modules')
  }
  console.log('OK',{rounds,saves:rounds*3,interruptions:rounds,verified:rounds,seconds:Math.round((performance.now()-start)/1000)})
})
