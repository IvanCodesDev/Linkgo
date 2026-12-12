import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {communityDraft,markdownForm} from '../extension/communityDraft.js'

function editor({picker=true,insert='',delay=0,previews=[]}={}){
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
  const input={dispatchEvent:e=>upload('paste',e.clipboardData.files)}
  const state={body:'',events,field}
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
      ClipboardEvent:class extends Event{constructor(type,opt){super(type,opt);this.clipboardData=opt.clipboardData}}},
    querySelectorAll(selector){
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
  state.run=(mode,title='',body='',file='data:image/png;base64,AA==',preferPaste=false)=>run('tencent',mode,title,body,file,preferPaste)
  return state
}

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
    images:['assetA','assetB'].map(marker=>({marker,source:'data:image/png;base64,AA=='}))}
  assert.equal((await communityDraft(message,()=>{})).url,address)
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

test('Tencent resumes separate failures at 4 and 7 without restarting or creating twice',async t=>{
  let image=0,opens=0,writes=0
  const attempts=[],pages=[],storage={}
  const entry='https://cloud.tencent.com/developer/article/write-new'
  const url=entry+'?draftId=123'
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload()}}
  const images=Array.from({length:11},(_,i)=>({marker:'asset'+i+'end',source:'data:image/png;base64,AA=='}))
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
      return [{result:{ok:true}}]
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
