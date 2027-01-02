import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {communityDraft,markdownForm,openTencentCard} from '../extension/communityDraft.js'
import {imageDigest} from '../extension/uploadCache.js'

test('Tencent only accepts the pinned editor and author, even when a redirect shows the same text',async t=>{
  const key='community:tencent:pin'
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=123'
  const owner=await imageDigest('tencent:42')
  const store={[key]:{owner,urls:[]}}
  const job={platform:'tencent',taskId:'pin',title:'原稿',markdown:'正文',images:[],verifyOnly:true,receiptId:'123'}
  let account='42',address=url,verified=true
  const opened=[]
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async d=>Object.assign(store,d)}},
    tabs:{create:async tab=>{opened.push(tab.url);return {id:1}},get:async()=>({url:address}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{
      assert.equal(args[1],'verify')
      return [{result:{verified,account}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  const run=()=>communityDraft(job,()=>{})
  assert.equal((await run()).url,url)
  assert.equal(store[key].owner,owner)
  account='43'
  await assert.rejects(run(),/账号已切换/)
  account='42'
  address=url+'4'
  await assert.rejects(run(),/编号不一致/)
  address=url
  verified=false
  await assert.rejects(run(),/核对/)
  assert.deepEqual(opened,[url,url,url,url])
  store[key].url=url+'4'
  await assert.rejects(run(),/编号不一致/)
  assert.equal(opened.length,4)
})

test('Tencent never binds an older same-title card until the complete article matches',async t=>{
  const key='community:tencent:card'
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=789'
  const store={},ids=[]
  let writes=0
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async d=>Object.assign(store,d)}},
    tabs:{create:async({url})=>({id:url===entry?1:2}),get:async id=>({url:id===1?entry:url}),remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>{
      if(func!==markdownForm)return [{result:{url}}]
      if(args[1]==='verify')return [{result:{error:'正文内容不符，请核对草稿箱'}}]
      if(args[1]==='write')writes++
      return [{result:{ready:true,account:'42'}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  const job={platform:'tencent',taskId:'card',title:'同名',markdown:'正文',images:[]}
  await assert.rejects(communityDraft(job,()=>{},undefined,id=>ids.push(id)),/正文内容不符/)
  assert.deepEqual(ids,[])
  assert.equal(writes,1)
  assert.equal(store[key].url,undefined)
  await assert.rejects(communityDraft({...job,verifyOnly:true,requireDraftId:true},()=>{}),/缺少腾讯云原草稿编号/)
})

test('old editor records with missing or shifted image mappings never fall through to a new submission',async t=>{
  const key='community:tencent:stale'
  let receipt
  let opened=0
  globalThis.chrome={storage:{local:{get:async()=>({[key]:receipt})}},tabs:{create:async()=>{opened++;throw Error('unexpected tab')}}}
  t.after(()=>{delete globalThis.chrome})
  const message={platform:'tencent',taskId:'stale',title:'原稿',markdown:'![配图](asset)',images:[{marker:'asset'}]}
  const url='https://cloud.tencent.com/developer/article/write-new?draftId=17'
  for(const urls of [undefined,[],['a','b'],[null],'a']){
    receipt={url,urls}
    await assert.rejects(communityDraft(message,()=>{}),/配图记录不完整/)
  }
  receipt={url:'https://cloud.tencent.com/developer/article/17',urls:['a']}
  await assert.rejects(communityDraft(message,()=>{}),/原草稿地址无效/)
  assert.equal(opened,0)
})

function editor({picker=true,insert='',delay=0,previews=[],profileAt=Infinity}={}){
  let now=0,readyAt=Infinity
  const events=[]
  const visible={getClientRects:()=>[{}]}
  const title={...visible,value:'',blur(){},dispatchEvent(){}}
  const field=Object.create({set value(s){this.text=s},get value(){return this.text}})
  Object.assign(field,title)
  const upload=(type,files)=>{
    events.push(type)
    assert.equal(files[0].type,'image/png')
    state.file=files[0]
    readyAt=now+delay
  }
  const control={accept:'image/*',closest:()=>null,dispatchEvent(e){
    if(e.type==='change')upload('change',this.files)
  }}
  const input={getBoundingClientRect:()=>({left:0,top:0,width:300,height:200}),dispatchEvent(e){
    if(e.type==='paste')upload('paste',e.clipboardData.files)
    if(e.type==='drop')upload('drop',e.dataTransfer.files)
  }}
  const state={body:'',events,field,input}
  const cm={
    getInputField:()=>input,focus(){},firstLine:()=>0,lastLine:()=>0,
    getValue(){
      if(now>=readyAt){
        const next=Array.isArray(insert)?insert.shift():insert
        state.body=typeof next==='function'?next(state.file):next
        readyAt=Infinity
      }
      return state.body
    },
    replaceRange(s){state.body=s}
  }
  const save={...visible,textContent:'存草稿',closest:()=>null,querySelector:()=>null,click:()=>events.push('save')}
  const document=input.ownerDocument={
    images:previews,
    defaultView:{File,Event,DataTransfer:class{files=[];items={add:f=>this.files.push(f)}},
      DragEvent:class extends Event{constructor(type,opt){super(type,opt);this.dataTransfer=opt.dataTransfer}},
      ClipboardEvent:class extends Event{constructor(type,opt){super(type,opt);this.clipboardData=opt.clipboardData}}},
    querySelectorAll(selector){
      if(selector.startsWith('header a')&&now>=profileAt)return [{...visible,getAttribute:()=>'/developer/user/123'}]
      if(selector.includes('标题'))return [field]
      if(selector==='.CodeMirror')return [{...visible,CodeMirror:cm}]
      if(selector==='input[type=file]')return [{accept:'.md',closest:()=>null},{accept:'image/*',closest:()=>({})},...(picker?[control]:[])]
      if(selector.startsWith('button,'))return [save]
      return []
    }
  }
  // Like executeScript, the function has no access to module globals.
  const run=runInNewContext('('+markdownForm.toString()+')',{
    document,URL,Event,atob,getComputedStyle:()=>({pointerEvents:'auto'}),
    Date:{now:()=>now},setTimeout(fn,ms){now+=ms;queueMicrotask(fn)}
  })
  state.run=(mode,title='',body='',file='data:image/png;base64,AA==',preferPaste=false,requireAuthor=false,id)=>run('tencent',mode,title,body,file,preferPaste,requireAuthor,id)
  return state
}

test('Tencent waits for a late profile on a bound draft and rejects a missing author',async()=>{
  for(const profileAt of [2000,Infinity]){
    const e=editor({profileAt})
    e.field.value='原稿'
    e.body='正文'
    const result=await e.run('verify','原稿','正文','',false,true)
    if(profileAt===Infinity)assert.match(result.error,/核对腾讯云原账号/)
    else assert.equal(result.account,'123')
    assert.deepEqual(e.events,[])
  }
})

test('slow Tencent picker uploads once, then writes and checks headings, code and hosted image',async()=>{
  const e=editor({delay:9200,insert:'\n![image.png](<//example.com/a(b).png?x=1&y=2> "image.png")\n'})
  const {url}=await e.run('image')
  assert.equal(url,'https://example.com/a%28b%29.png?x=1&y=2')
  assert.equal(e.body,'')
  const body='## 测试\n\n![图]('+url+')\n\n### 代码\n\n~~~js\nconst n=1\n~~~'
  assert.ok((await e.run('write','测试稿',body)).submitted)
  assert.equal(e.body,body)
  assert.deepEqual(e.events,['change','save'])
  e.body+='\n'
  assert.ok((await e.run('verify','测试稿',body)).verified)
  e.body=e.body.replace('### ','')
  assert.match((await e.run('verify','测试稿',body)).error,/第 5 行与原稿不一致/)
})

for(const scenario of ['normal','interrupted','blank readback'])test('Tencent preserves image order and saves once, '+scenario,async t=>{
  const interrupted=scenario==='interrupted'
  const blankRead=scenario==='blank readback'
  const first='![](https://example.com/1.png)',second='![](https://example.com/2.png)'
  const stalled=editor({insert:[first,'![](blob:preview)']})
  const writer=editor({insert:interrupted?[second]:[first,second]})
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const address=entry+'?draftId=test_1'
  const pages=new Map(),store={}
  let count=0
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}},
    tabs:{
      create:async({url,active})=>{
        assert.equal(active,false)
        const saved=writer.events.includes('save')
        assert.equal(url,saved?address:entry)
        const page=saved?editor():interrupted&&!count?stalled:writer
        if(saved&&!(blankRead&&count===1)){page.field.value=writer.field.value;page.body=writer.body}
        pages.set(++count,page)
        return {id:count}
      },
      get:async()=>({url:writer.events.includes('save')?address:entry}),
      remove:async id=>pages.delete(id)
    },
    scripting:{executeScript:async({target,func,args})=>{
      assert.equal(func,markdownForm)
      const [platform,...rest]=args
      assert.equal(platform,'tencent')
      return [{result:await pages.get(target.tabId).run(...rest)}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const message={platform:'tencent',taskId:'test',title:'图文验收',
    markdown:'## 图片\n\n![1](assetA)\n\n### 第二张\n\n![2](assetB)',
    images:['assetA','assetB'].map(marker=>({marker,source:'data:image/png;base64,'+btoa(marker)}))}
  const ids=[]
  assert.equal((await communityDraft(message,()=>{},undefined,async id=>{
    assert.equal(count,interrupted?2:1)
    ids.push(id)
  })).url,address)
  assert.deepEqual(ids,['test_1'])
  assert.equal(writer.body,message.markdown.replace('assetA','https://example.com/1.png').replace('assetB','https://example.com/2.png'))
  assert.equal(count,interrupted||blankRead?3:2)
  const images=message.images.map(({marker})=>({marker,source:''}))
  assert.equal((await communityDraft({...message,verifyOnly:true,images},()=>{})).url,address)
  assert.deepEqual(stalled.events,interrupted?['change','change']:[])
  assert.deepEqual(writer.events,interrupted?['paste','save']:['change','change','save'])
  assert.equal(count,interrupted||blankRead?4:3)
  assert.equal(pages.size,0)
})

test('Tencent accepts a refreshed COS signature, never a different path, transformation or unrelated URL',async()=>{
  const e=editor()
  e.field.value='测试稿'
  const expected='![图](https://developer-private-123.cos.ap-guangzhou.myqcloud.com/column/article/7/p.png?x-cos-security-token=old&q-signature=a&size=1)'
  e.body=expected.replace('old','new').replace('signature=a','signature=b')
  assert.ok((await e.run('verify','测试稿',expected)).verified)
  assert.ok((await e.run('verify','测试稿',expected.replace('p.png','q.png'))).error)
  assert.ok((await e.run('verify','测试稿',expected.replace('size=1','size=2'))).error)
  assert.ok((await e.run('verify','测试稿',expected.replace('myqcloud.com','example.org'))).error)
})

test('Tencent uses paste only without a matching picker, and leaves restored drafts intact',async()=>{
  const e=editor({picker:false,insert:'![](https://example.com/photo.png)'})
  assert.equal((await e.run('image')).url,'https://example.com/photo.png')
  e.body='已恢复的正文'
  assert.match((await e.run('image')).error,/停止写入/)
  assert.equal(e.body,'已恢复的正文')
  assert.deepEqual(e.events,['paste'])
})

test('Tencent reads only the current file after an editor remount',async()=>{
  const fresh=editor({insert:file=>'!['+file.name+'](https://example.com/latest.png)'})
  fresh.input.isConnected=false
  assert.equal((await fresh.run('image')).url,'https://example.com/latest.png')
  const other=editor({insert:'![](https://example.com/other.png)'})
  other.input.isConnected=false
  assert.ok((await other.run('image')).error)
  assert.equal(other.body,'![](https://example.com/other.png)')
})

test('Tencent switches to a fresh editor for a missing second image, then keeps the working path',async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=asset_7'
  const images=Array.from({length:7},(_,i)=>({marker:'pic'+i,source:'data:image/png;base64,'+btoa(String(i))}))
  const inserted=images.map((_,i)=>'![](https://example.com/'+i+'.png)')
  const first=editor({insert:[inserted[0],'']}),second=editor({insert:''}),third=editor({insert:inserted.slice(1)})
  const pages=[first,second,third,third],store={}
  let opened=0
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  globalThis.FileReader=class{async readAsDataURL(blob){this.result='data:image/png;base64,'+btoa(await blob.text());this.onload()}}
  globalThis.chrome={
    tabs:{create:async()=>({id:opened++}),get:async()=>({url:third.events.includes('save')?url:entry}),remove:async()=>{}},
    storage:{local:{get:async()=>store,set:async data=>Object.assign(store,structuredClone(data))}},
    scripting:{executeScript:async({target,args})=>[{result:await pages[target.tabId].run(...args.slice(1))}]}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  assert.deepEqual(await communityDraft({platform:'tencent',title:'七张图',taskId:'test',images,
    markdown:images.map(i=>'![]('+i.marker+')').join('\n')},()=>{}),{url})
  assert.deepEqual(first.events,['change','change'])
  assert.deepEqual(second.events,['paste'])
  assert.deepEqual(third.events,[...Array(6).fill('drop'),'save'])
  assert.equal(third.body,inserted.join('\n'))
})

test('Tencent rejects long titles before preparing any files',async()=>{
  const e=editor()
  e.field.maxLength=2
  assert.match((await e.run('ready','标题很长')).error,/标题超过/)
  assert.equal((await e.run('ready','标题')).ready,true)
  assert.deepEqual(e.events,[])
})

test('Tencent drawer distinguishes a genuinely missing draft from a partial list or loading error',async()=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const element=(textContent,extra)=>({textContent,getClientRects:()=>[1],children:[],...extra})
  async function run(count,rows){
    let opened=false
    const button=element('草稿箱（'+count+'）',{click(){opened=true}})
    const fn=runInNewContext('('+openTencentCard.toString()+')',{
      URL,setTimeout:fn=>queueMicrotask(fn),
      document:{querySelectorAll:()=>opened?[button,...rows]:[button]}
    })
    return fn('同名')
  }
  function link(name,id){
    const el=element(name,{tagName:'A',href:entry+'?draftId='+id,closest:()=>el})
    return el
  }
  assert.match((await run(0,[element('加载失败')])).error,/尚未完整加载/)
  assert.equal((await run(0,[element('暂无草稿')])).missing,true)
  assert.match((await run(2,[link('其他',1),link('其他',1)])).error,/尚未完整加载/)
  assert.equal((await run(2,[link('其他',1),link('其他',2)])).missing,true)
  assert.match((await run(2,[link('同名',1),link('同名',2)])).error,/多篇同名/)
  const nested=link('同名',3)
  nested.children=[element('同'),element('名')]
  assert.equal((await run(2,[nested])).url,nested.href)
})

test('Tencent checks the current form after debounce, before saving',async()=>{
  const e=editor()
  e.field.blur=()=>{e.body='刚恢复的另一篇文章'}
  const result=await e.run('write','原稿','原文')
  assert.match(result.error,/稿件已变化/)
  assert.equal(e.body,'刚恢复的另一篇文章')
  assert.deepEqual(e.events,[])
})

for(const interruption of ['navigation','empty response','closed writer'])
test('Tencent verifies a lost write reply before binding that draft: '+interruption,async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=demo_42'
  const key='community:tencent:lost-write',store={},ids=[]
  let current=entry,match=false,writes=0
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}},
    tabs:{create:async tab=>{current=tab.url;return {id:1}},get:async()=>{
      if(!current)throw Error('Tab closed')
      return {url:current}
    },remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>{
      if(func!==markdownForm)return [{result:{url}}]
      if(args[1]==='write'){
        writes++
        current=interruption==='closed writer'?null:url
        if(interruption==='empty response')return [{}]
        throw Error('Frame removed')
      }
      if(args[1]==='verify'){
        assert.equal(args[3],'正文')
        return [{result:{verified:match,account:'42'}}]
      }
      return [{result:{ready:true,account:'42'}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  const job={platform:'tencent',taskId:'lost-write',title:'原稿',markdown:'正文',images:[]}
  const run=options=>communityDraft({...job,...options},()=>{},undefined,id=>ids.push(id))
  await assert.rejects(run(),/核对.*草稿箱/)
  assert.deepEqual(ids,[])
  assert.equal(store[key].writing,true)
  assert.equal(store[key].url,undefined)
  await assert.rejects(run({confirmedNoDraft:true}),/核对.*草稿箱/)
  match=true
  assert.deepEqual(await run({confirmedNoDraft:true}),{url})
  assert.deepEqual(ids,['demo_42'])
  assert.equal(writes,1)
  assert.equal(store[key].url,url)
  assert.equal(store[key].writing,undefined)
})

test('Tencent refuses previews, ambiguous inserts and non-image text without clearing the editor',async()=>{
  for(const insert of ['![](blob:temporary)','正文\n![](https://example.com/image.png)','![](https://a.com/1)![](https://a.com/2)']){
    const e=editor({insert})
    assert.ok((await e.run('image')).error)
    assert.equal(e.body,insert)
    assert.deepEqual(e.events,['change'])
  }
})

const cos='https://developer-private-123.cos.ap-guangzhou.myqcloud.com/column/article/7/photo.png?x-cos-security-token='
test('Tencent coalesces duplicate echoes only for the same image, including on upload seven',async()=>{
  let src,echo
  const duplicate=file=>{
    const label='!['+file.name+']('
    src=cos.padEnd(592-label.length-1,'a')
    echo=label+src+')'
    assert.equal((echo+echo).length,1184)
    return echo+echo
  }
  const e=editor({insert:[...Array.from({length:6},(_,i)=>'![](https://example.org/'+i+'.png)'),duplicate]})
  for(let i=0;i<6;i++)assert.equal((await e.run('image')).url,'https://example.org/'+i+'.png')
  assert.equal((await e.run('image')).url,src)
  assert.equal(e.body,'')
  assert.equal(e.events.length,7)
  const other=editor({insert:file=>duplicate(file).replace('photo.png','other.png')})
  const mismatch=editor({insert:echo})
  assert.ok((await mismatch.run('image')).error)
  assert.equal(mismatch.body,echo)
  assert.ok((await other.run('image')).error)
  assert.ok(other.body)
})

test('Tencent checks preview filename, hosted URL and successful load for decorated inserts',async()=>{
  const src=cos+'abc&q-signature=123'
  const insert='![linkgo-0.png]('+src+' "width=640" "height=480")'
  const preview={alt:'linkgo-0.png',src,naturalWidth:640}
  assert.equal((await editor({insert,previews:[preview]}).run('image')).url,src)
  for(const overrides of [{alt:'other.png'},{naturalWidth:0},{src:cos+'other'}]){
    const e=editor({insert,previews:[{...preview,...overrides}]})
    assert.ok((await e.run('image')).error)
    assert.equal(e.body,insert)
  }
  const e=editor({insert:insert+'\n原稿',previews:[preview]})
  assert.ok((await e.run('image')).error)
  assert.ok(e.body.endsWith('原稿'))
})

test('Tencent accepts two signed URLs in one destination only for an identical COS object',async()=>{
  const url=cos+'aaa&q-signature=123',renewed=cos+'bbb&q-signature=456'
  const same=editor({insert:'![img]('+url+renewed+')'})
  assert.equal((await same.run('image')).url,renewed)
  for(const other of [renewed.replace('photo','other'),'https://example.com/other']){
    const e=editor({insert:'![img]('+url+other+')'})
    assert.ok((await e.run('image')).error)
    assert.ok(e.body)
  }
})

test('Tencent reuses identical photo bytes within the article but renews expired or corrupt checkpoints',async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=398'
  const source='data:image/png;base64,AA=='
  const digest=await imageDigest(source)
  const owner=await imageDigest('tencent:123')
  const store={}
  const cdn='https://example.org/upload.png'
  let uploads=0,saved=false,expected
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.FileReader=class{readAsDataURL(){this.result=source;this.onload()}}
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}},
    tabs:{create:async()=>({id:1}),get:async()=>({url:saved?url:entry}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{
      if(args[1]==='image'){
        uploads++
        return [{result:{url:cdn}}]
      }
      if(args[1]==='write'||args[1]==='verify')assert.equal(args[3],expected)
      if(args[1]==='write')saved=true
      return [{result:{account:'123',verified:true}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const images=['coverA','pictureB'].map(marker=>({marker,source}))
  const markdown='![封面](coverA)\n\n## 章节\n\n![示例](pictureB)'
  for(const [index,prior] of ['invalid',cdn+'?q-sign-time=1%3B2',cdn+'?q-key-time=bad',cdn+'?q-sign-time=123%3B9999999999'].entries()){
    const taskId='duplicate'+index,key='community:tencent:'+taskId
    const reusable=index===3
    const link=reusable?prior:cdn
    expected=markdown.replace('coverA',link).replace('pictureB',link)
    store[key]={owner,pendingUrls:[prior],digests:[digest],startedAt:Date.now()}
    uploads=0
    saved=false
    assert.deepEqual(await communityDraft({platform:'tencent',taskId,title:'复用',images,markdown},()=>{}),{url})
    assert.equal(uploads,reusable?0:1)
    assert.deepEqual(store[key].urls,[link,link])
  }
})

for(const fault of ['expired','before save','unloaded','missing','rejected','always stale'])test('Tencent checks link validity and editor transport before writing: '+fault,async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=48'
  const records={},uploads=[],writes=[]
  let now=1800000000000
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  const images=['assetA','assetB','assetC'].map((marker,i)=>({marker,source:'data:image/png;base64,'+btoa(String(i%2))}))
  const article={platform:'tencent',title:'有效期',taskId:'slow',images,markdown:images.map(i=>'![]('+i.marker+')').join('\n')}
  const first='https://example.com/1',second='https://example.com/2'
  const current='![]('+first+')\n![]('+second+')\n![]('+first+')'
  globalThis.FileReader=class{async readAsDataURL(blob){this.result='data:image/png;base64,'+btoa(await blob.text());this.onload()}}
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(records),set:async data=>Object.assign(records,structuredClone(data))}},
    tabs:{create:async()=>({id:1}),get:async()=>({url:writes.length?url:entry}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{
      const [,mode,,body,data]=args
      if(mode==='image'){
        const index=atob(data.split(',')[1])
        uploads.push(index)
        if(fault==='always stale')return [{result:{url:first+'?q-key-time=123%3B456'}}]
        if(['expired','before save'].includes(fault)&&uploads.length===1)return [{result:{url:first+'?q-sign-time=123%3B1800000090'}}]
        if(uploads.length===2){
          if(fault==='expired')now+=90000
          if(fault==='unloaded')throw Error('Frame with ID 0 was removed.')
          if(fault==='missing')return []
          if(fault==='rejected')return [{result:{error:'图片过大'}}]
        }
        return [{result:{url:index==='0'?first:second}}]
      }
      if(mode==='ready'&&fault==='before save'&&uploads.length===2)now+=90000
      if(mode==='write')writes.push(body)
      if(mode==='verify')assert.equal(body,current)
      return [{result:{account:'123',verified:true}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  if(fault==='always stale'||fault==='rejected'){
    await assert.rejects(communityDraft(article,()=>{}),fault==='always stale'?/有效的图片链接/:/图片过大/)
    assert.equal(writes.length,0)
    assert.equal(uploads.length,2)
    return
  }
  assert.deepEqual(await communityDraft(article,()=>{}),{url})
  assert.deepEqual(uploads,['expired','before save'].includes(fault)?['0','1','0']:['0','1','1'])
  assert.deepEqual(writes,[current])
})

test('Tencent resumes separate failures at 4 and 7 without restarting or creating twice',async t=>{
  let image=0,opens=0,writes=0
  const attempts=[],pages=[],storage={}
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=123'
  globalThis.FileReader=class{async readAsDataURL(blob){this.result='data:image/png;base64,'+btoa(await blob.text());this.onload()}}
  const images=Array.from({length:11},(_,i)=>({marker:'asset'+i+'end',source:'data:image/png;base64,'+btoa(String(i))}))
  const expected=images.map((_,i)=>'![](https://example.com/'+(i+1)+')').join('\n')
  globalThis.chrome={
    tabs:{create:async tab=>{pages.push(tab);return {id:++opens}},get:async()=>({url:writes?url:entry}),remove:async()=>{}},
    storage:{local:{get:async()=>storage,set:async d=>Object.assign(storage,structuredClone(d))}},
    scripting:{executeScript:async({args})=>{
      const [,mode,,body]=args
      if(mode==='image'){
        const i=image+1
        attempts.push(i)
        if((i===4||i===7)&&attempts.at(-2)!==i)return [{result:{error:'timeout',retryImage:true}}]
        image++
        return [{result:{url:'https://example.com/'+i}}]
      }
      if(mode==='write'||mode==='verify')assert.equal(body,expected)
      if(mode==='write')writes++
      return [{result:mode==='verify'?{verified:true}:{ok:true}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const result=await communityDraft({platform:'tencent',title:'多图',taskId:'test',images,
    markdown:images.map(i=>'![]('+i.marker+')').join('\n')},()=>{})
  assert.equal(result.url,url)
  assert.deepEqual(attempts,[1,2,3,4,4,5,6,7,7,8,9,10,11])
  assert.equal(writes,1)
  assert.equal(opens,4)
})

test('Tencent stalled upload probe is read-only and binds the exact file and profile',async()=>{
  const e=editor({profileAt:0})
  const inspect=(account='123')=>e.run('imageReceipt','','','data:image/png;base64,',false,account,'57')
  const placeholder='![linkgo-57.png](blob:placeholder)'
  const insertion='![linkgo-57.png](https://images.example/5.png)'
  for(const body of ['',placeholder]){
    e.body=body
    assert.ok((await inspect()).pending)
    assert.equal(e.body,body)
  }
  for(const body of [placeholder+'\n旧稿',insertion.replace('57.png','47.png'),insertion+'\n旧稿']){
    e.body=body
    assert.ok((await inspect()).error)
    assert.equal(e.body,body)
  }
  e.body=insertion
  assert.match((await inspect('456')).error,/账号/)
  assert.equal((await inspect()).url,'https://images.example/5.png')
  assert.equal(e.body,insertion)
  assert.deepEqual(e.events,[])
})

for(const fault of ['frozen','late','account','permanent','changed','close','lost','unstable'])test('Tencent worker deadline at 5/7: '+fault,async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new',url=entry+'?draftId=retained'
  const images=Array.from({length:7},(_,i)=>({marker:'picture'+i,source:'data:image/png;base64,'+btoa(String(i+1))}))
  const article={platform:'tencent',taskId:'deadline',title:'多图续传',images,markdown:images.map(i=>'![]('+i.marker+')').join('\n')}
  const storage={},uploads=[],writes=[],checks=[],removed=[],late=Promise.withResolvers()
  const key='community:tencent:deadline'
  const host=i=>'https://files.example/'+i+'.png'
  let page=0,uploadId,probes=0,closeAttempts=0
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  t.mock.method(AbortSignal,'timeout',ms=>{
    const timer=new AbortController()
    if(ms===95000||ms===4500)setImmediate(()=>timer.abort())
    return timer.signal
  })
  globalThis.FileReader=class{async readAsDataURL(blob){this.result='data:image/png;base64,'+btoa(await blob.text());this.onload()}}
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone(storage),set:async record=>Object.assign(storage,structuredClone(record))}},
    tabs:{
      create:async({active})=>{
        assert.equal(active,false)
        if(page&&!writes.length)assert.ok(removed.includes(page))
        return {id:++page}
      },
      get:async()=>({url:writes.length?url:entry}),
      remove:async id=>{
        closeAttempts++
        if(fault==='close')throw Error('Cannot close')
        if(fault==='lost')delete storage[key]
        removed.push(id)
        // Reply from the discarded page must not become the next image.
        late.resolve([{result:{url:'https://files.example/stale.png'}}])
      }
    },
    scripting:{executeScript:async({args,target})=>{
      const [,mode,,body,data,,,id]=args
      const account=fault==='account'&&page>1?'456':'123'
      assert.equal(target.tabId,page)
      if(mode==='image'){
        const i=Number(atob(data.split(',')[1]))
        uploads.push(i)
        if(i===5&&(page===1||fault==='permanent'&&page===2)){
          uploadId=id
          return page===1?late.promise:new Promise(()=>{})
        }
        return [{result:{url:host(i)}}]
      }
      if(mode==='imageReceipt'){
        assert.ok(uploadId)
        assert.equal(id,uploadId)
        assert.equal(data,'data:image/png;base64,')
        probes++
        if(fault==='frozen')return new Promise(()=>{})
        if(fault==='unstable')return probes===1?[{result:{url:host(5)}}]:new Promise(()=>{})
        if(fault==='changed'||fault==='late')return [{result:{url:host(fault==='changed'&&probes===2?9:5)}}]
        return [{result:{pending:true}}]
      }
      if(mode==='write')writes.push(body)
      if(mode==='verify')checks.push(body)
      return [{result:{ready:true,verified:true,account}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const send=communityDraft(article,()=>{})
  if(fault==='late'||fault==='frozen'){
    assert.equal((await send).url,url)
    assert.deepEqual(uploads,fault==='late'?[1,2,3,4,5,6,7]:[1,2,3,4,5,5,6,7])
    assert.deepEqual(writes,[images.map((_,i)=>'![]('+host(i+1)+')').join('\n')])
    assert.deepEqual(checks,writes)
    assert.deepEqual(removed.sort(),[1,2,3])
  }else{
    await assert.rejects(send,{account:/账号已切换/,permanent:/第 5\/7.*写作页未响应/,changed:/回执已变化/,
      close:/关闭原写作页/,lost:/续传记录已变化/,unstable:/第 5\/7.*未响应/}[fault])
    assert.deepEqual(uploads,fault==='permanent'?[1,2,3,4,5,5]:[1,2,3,4,5])
    assert.deepEqual(writes,[])
    assert.equal(closeAttempts,page)
    if(fault==='lost')return
    assert.deepEqual(storage[key].pendingUrls,[1,2,3,4].map(host))
    assert.equal(storage[key].writing,undefined)
    if(fault==='permanent'){
      // A later manual retry of the old task must refresh even still-valid
      // URLs once the batch's reuse window has closed.
      storage[key].startedAt-=30*60*1000
      assert.equal((await communityDraft(article,()=>{})).url,url)
      assert.deepEqual(uploads.slice(6),[1,2,3,4,5,6,7])
      assert.equal(writes.length,1)
      assert.deepEqual(checks,writes)
    }
  }
})

test('Tencent protects table syntax on new writes and restores both current and historical image mappings',async t=>{
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=399'
  const link='https://example.org/sample.png?a=1&copy;=2&sizes=3|4'
  const dest='https://example.org/sample.png?a=1&amp;copy;=2&sizes=3%7C4'
  const store={},calls=[]
  const key='community:tencent:punctuation'
  const markdown='说明 PIC [参考](PIC)\n\n| 记录 | 值 |\n|---|---|\n| ![图](PIC) | 0 |'
  const job={platform:'tencent',taskId:'punctuation',title:'表格',markdown,images:[{marker:'PIC',source:'data:image/png;base64,AA=='}]}
  let expected=markdown.replace('![图](PIC)','![图]('+dest+')')
  t.mock.method(globalThis,'setTimeout',cb=>queueMicrotask(cb))
  globalThis.FileReader=class{readAsDataURL(){this.result=job.images[0].source;this.onload()}}
  globalThis.chrome={
    storage:{local:{get:async()=>store,set:async data=>Object.assign(store,data)}},
    tabs:{create:async()=>({id:1}),get:async()=>({url:calls.includes('write')?url:entry}),remove:async()=>{}},
    scripting:{executeScript:async({args})=>{
      const mode=args[1]
      calls.push(mode)
      if(mode==='image')return [{result:{url:link}}]
      if(mode==='write'||mode==='verify')assert.equal(args[3],expected)
      return [{result:{account:'123',verified:true}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  assert.deepEqual(await communityDraft(job,()=>{}),{url})
  assert.deepEqual(await communityDraft({...job,verifyOnly:true},()=>{}),{url})
  store[key]={url,urls:[link]}
  expected=markdown.replace('![图](PIC)','![图]('+link+')')
  assert.deepEqual(await communityDraft({...job,verifyOnly:true},()=>{}),{url})
  assert.equal(calls.filter(c=>c==='write').length,1)
  assert.equal(calls.filter(c=>c==='image').length,1)
})
