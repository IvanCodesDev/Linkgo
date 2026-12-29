import assert from 'node:assert/strict'
import test from 'node:test'
import {aliyunDraft,aliyunEditorRequest,waitForEditor} from '../extension/aliyunDraft.js'

test('Aliyun catches pending sign-in, probes hidden destinations and preserves genuine timeouts',async t=>{
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  let page={status:'loading',pendingUrl:'https://account.aliyun.com/login/login.htm'}
  globalThis.chrome={tabs:{get:async()=>page}}
  t.after(()=>{delete globalThis.chrome})
  let code=40001,reads=0
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://developer.aliyun.com/developer/api/my/user/getUser')
    reads++
    return Response.json({code})
  })
  await assert.rejects(waitForEditor(7),/请登录/)
  assert.equal(reads,0)
  page={status:'loading'}
  await assert.rejects(waitForEditor(7),/请登录/)
  page={pendingUrl:'https://account.aliyun.com.invalid/login/login.htm'}
  code=500
  await assert.rejects(waitForEditor(7),/写作页未就绪/)
  assert.equal(reads,2)
})

function editor(t,fetcher) {
  t.mock.method(globalThis,'fetch',fetcher)
  globalThis.location=new URL('https://developer.aliyun.com/article/new')
  globalThis.window={GLOBAL_CONFIG:{csrf_key:'csrf',csrf_val:'test'}}
  t.after(()=>{delete globalThis.window;delete globalThis.location})
}

test('only an explicit session error requests login',async t=>{
  editor(t,async()=>Response.json({success:false,code:'40001'}))
  assert.match((await aliyunEditorRequest('session')).error,/请登录/)
})

test('save preserves Markdown, requests a new draft and requires a positive ID',async t=>{
  const payload={title:'验收',excerpt:'摘要',markdown:'## 小节\n\n```js\nconst ok=true\n```'}
  let aid=123
  editor(t,async(url,options)=>{
    assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
    assert.equal(url.searchParams.get('csrf'),'test')
    const body=JSON.parse(options.body)
    assert.equal(body.content,payload.markdown)
    assert.equal(body.abstractContent,payload.excerpt)
    assert.equal(body.aid,null)
    assert.equal(body.format,null)
    return Response.json({success:true,data:{aid}})
  })
  assert.deepEqual(await aliyunEditorRequest('save',payload),{id:'123'})
  aid=0
  assert.match((await aliyunEditorRequest('save',payload)).error,/核对平台草稿箱/)
})

test('an Aliyun save keeps its ID when the returned abstract differs and ignores generated defaults',async t=>{
  editor(t,async()=>Response.json({success:true,data:{aid:456,abstractContent:'第一行\n 第二行'}}))
  const save=excerpt=>aliyunEditorRequest('save',{title:'标题',markdown:'正文',excerpt})
  assert.deepEqual(await save('第一行 第二行'),{id:'456'})
  assert.deepEqual(await save(''),{id:'456'})
  assert.deepEqual(await save('原文简介'),{id:'456',excerptMismatch:true})
})

test('an interrupted draft save is marked uncertain',async t=>{
  editor(t,async()=>{throw new TypeError('network')})
  assert.match((await aliyunEditorRequest('save',{title:'测试',markdown:'正文'})).error,/核对平台草稿箱/)
})

test('Aliyun waits for late writer configuration and refuses an existing edit page',async t=>{
  let writes=0
  editor(t,async()=>{writes++;return Response.json({success:true,data:{aid:5}})})
  const config=window.GLOBAL_CONFIG
  window.GLOBAL_CONFIG=undefined
  t.mock.method(globalThis,'setTimeout',fn=>{window.GLOBAL_CONFIG=config;queueMicrotask(fn)})
  const save=()=>aliyunEditorRequest('save',{title:'标题',markdown:'正文'})
  assert.deepEqual(await save(),{id:'5'})
  location.searchParams.set('edit','77')
  assert.match((await save()).error,/写作页未就绪/)
  assert.equal(writes,1)
})

for(const fault of ['navigation','missing reply','changed account','persistently disconnected','lost save']){
  test('Aliyun reconnects only before save and resumes the same account: '+fault,async t=>{
    const entry='https://developer.aliyun.com/article/new'
    const uploads=[],saves=[],closed=[]
    let opened=0
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    globalThis.FileReader=class{async readAsDataURL(blob){this.result='data:image/png;base64,'+btoa(await blob.text());this.onload()}}
    globalThis.chrome={
      tabs:{create:async()=>({id:++opened}),get:async()=>({url:entry,status:'complete'}),remove:async id=>closed.push(id)},
      scripting:{executeScript:async({target,args:[op,data]})=>{
        const id=target.tabId,documentId='doc-'+id
        if(op==='session')return [{documentId,result:{account:fault==='changed account'&&id>1?'b':'a'}}]
        assert.deepEqual(target.documentIds,[documentId])
        if(op==='image'){
          uploads.push(data.marker)
          if(data.marker==='second'&&fault!=='lost save'&&(id===1||fault==='persistently disconnected')){
            if(fault==='missing reply')return []
            throw Error('Frame removed')
          }
          return [{documentId,result:{image:'https://example.com/'+data.marker+'.png'}}]
        }
        assert.equal(op,'save')
        saves.push(data.markdown)
        if(fault==='lost save')throw Error('Frame removed')
        return [{result:{id:'21'}}]
      }}
    }
    t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
    const images=['first','second'].map(marker=>({marker,source:'data:image/png;base64,'+btoa(marker)}))
    const run=aliyunDraft({title:'双图',markdown:'![](first)\n![](second)',images},()=>{})
    if(fault==='changed account'||fault==='persistently disconnected'){
      await assert.rejects(run,fault==='changed account'?/账号已切换/:/连接已中断/)
      assert.deepEqual(uploads,fault==='changed account'?['first','second']:['first','second','second','second'])
      assert.deepEqual(saves,[])
    }else{
      if(fault==='lost save')await assert.rejects(run,/核对平台草稿箱/)
      else assert.deepEqual(await run,{url:entry+'?edit=21'})
      assert.deepEqual(uploads,fault==='lost save'?['first','second']:['first','second','second'])
      assert.deepEqual(saves,['![](https://example.com/first.png)\n![](https://example.com/second.png)'])
    }
    assert.deepEqual(closed,Array.from({length:opened},(_,i)=>i+1))
  })
}

test('Aliyun preserves both repeated picture links in an aligned table without modifying code examples',async t=>{
  const entry='https://developer.aliyun.com/article/new'
  const image='https://example.org/set(a|b)/1.png?width=2&copy;=3'
  const embedded='https://example.org/set%28a%7Cb%29/1.png?width=2&amp;copy;=3'
  const table='| 地点 | 图片 | 数值 |\n| --- | --- | ---: |\n| 甲 | ![图](PHOTO) | 0 |\n| 乙 | ![图](PHOTO) | 1 |'
  const source='data:image/png;base64,AA=='
  const code='\n\n~~~text\n原始地址 '+image+'\n~~~'
  let uploaded=0,saved
  globalThis.FileReader=class{readAsDataURL(){this.result=source;this.onload()}}
  globalThis.chrome={
    tabs:{create:async()=>({id:1}),get:async()=>({url:entry,status:'complete'}),remove:async()=>{}},
    scripting:{executeScript:async({args:[op,payload]})=>{
      if(op==='session')return [{documentId:'doc',result:{account:'a'}}]
      if(op==='image'){uploaded++;return [{documentId:'doc',result:{image}}]}
      assert.equal(op,'save')
      saved=payload.markdown
      return [{documentId:'doc',result:{id:'24'}}]
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const job={title:'表格',markdown:table+code,images:[{marker:'PHOTO',source}]}
  assert.deepEqual(await aliyunDraft(job,()=>{}),{url:entry+'?edit=24'})
  assert.equal(uploaded,1)
  assert.equal(saved,table.replaceAll('PHOTO',embedded)+code)
})
