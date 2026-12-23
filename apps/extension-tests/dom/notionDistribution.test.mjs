import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {notionDraft,notionStatus,notionFolders,batches} from '../../extension/notionDraft.js'
import {parentId,saveConnection,disconnect} from '../../extension/notionApi.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {checkedDocumentLink} from '../../extension/documentLinks.mjs'

const hooks=registerHooks({resolve(name,ctx,next){
  if(ctx.parentURL?.includes('/studio/src/')&&/^\.\/\w+$/.test(name))return next(name+'.ts',ctx)
  return next(name,ctx)
}})
const {notionBlocks}=await import('../../studio/src/notionPageBlocks.ts')
hooks.deregister()
const blocks=html=>notionBlocks(JSDOM.fragment(html))
const id='12345678-1234-4123-a123-123456789012'
const compact=id.replaceAll('-','')
const url='https://www.notion.so/'+compact
const origin='http://127.0.0.1:5176'
const privateTarget={account:compact+':',id:'private',label:'个人 / 私人页面'}
const message={taskId:'notion-case',platform:'notion',title:'校对',images:[],destination:privateTarget,blocks:blocks('<p>正文</p>')}
function setup(t,respond){
  function storage(){
    const data={}
    return {get:async key=>({[key]:data[key]}),set:async row=>Object.assign(data,row),remove:async key=>{delete data[key]},data}
  }
  globalThis.chrome={storage:{session:storage(),local:storage()}}
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const native=fetch
  const calls=[]
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(input.startsWith('data:'))return native(input)
    const address=new URL(input)
    assert.equal(address.origin,'https://api.notion.com')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Authorization,'Bearer private-test-token')
    const path=address.pathname.slice(4)
    calls.push([options.method,path])
    if(path==='users/me')return Response.json({name:'个人',id})
    const body=options.body instanceof FormData?options.body:JSON.parse(options.body||'null')
    const value=await respond(path,body,address.searchParams,options)
    return value instanceof Response?value:Response.json(value)
  })
  return calls
}

test('Notion extension connection form accepts a private destination and clears credentials on disconnect',async t=>{
  setup(t,()=>assert.fail('unexpected request'))
  const dom=new JSDOM(readFileSync(new URL('../../extension/notionConnect.html',import.meta.url),'utf8'))
  globalThis.document=dom.window.document
  t.after(()=>{dom.window.close();delete globalThis.document})
  await import('../../extension/notionConnect.js')
  const token=document.querySelector('#token')
  assert.equal(token.type,'password')
  token.value='private-test-token'
  document.querySelector('form').requestSubmit()
  await t.waitFor(()=>assert.match(document.querySelector('#status').textContent,/已连接/))
  assert.equal(token.value,'')
  assert.ok(!document.body.textContent.includes('private-test-token'))
  document.querySelector('#disconnect').click()
  await t.waitFor(()=>assert.match(document.querySelector('#status').textContent,/已断开/))
  assert.equal(await notionStatus(),'out')
})

test('Notion pages preserve editable inline styles, equations, lists, headings, code and table images',()=>{
  const out=blocks('<h2>标题</h2><p>算 <strong><a href="https://example.org/">速度</a></strong> $v$</p><p>$$a=b$$</p>'+
    '<ol><li>起点</li></ol><pre><code class="language-js">$code$\n  下一行</code></pre>'+
    '<table><tr><th>表头</th></tr><tr><td>值<img src="marker" alt="测试"></td></tr></table><h6>末尾</h6>')
  assert.deepEqual(out.map(b=>b.type),['heading_2','paragraph','equation','numbered_list_item','code','table','image','paragraph'])
  const runs=out[1].paragraph.rich_text
  assert.equal(runs[1].annotations.bold,true)
  assert.equal(runs[1].text.link.url,'https://example.org/')
  assert.equal(runs.at(-1).equation.expression,'v')
  assert.equal(out[2].equation.expression,'a=b')
  assert.equal(out[4].code.language,'javascript')
  assert.equal(out[4].code.rich_text[0].text.content,'$code$\n  下一行')
  assert.equal(out[5].table.children[1].table_row.cells[0][1].text.content,'〔图 1〕')
  assert.equal(out[6].image.marker,'marker')
  assert.equal(out[7].paragraph.rich_text[0].annotations.bold,true)
  const long='中'.repeat(1999)+'🌿'
  assert.deepEqual(blocks('<p>'+long+'</p>')[0].paragraph.rich_text.map(r=>r.text.content.length),[1999,2])
  assert.throws(()=>blocks('<p>$$'+'x'.repeat(1001)+'$$</p>'),/公式/)
  assert.throws(()=>batches([{type:'code',code:{value:'中'.repeat(150000)}}]),/过大/)
})

test('Notion checks the chosen location before upload, forgets the session and rejects mismatched editor links',async t=>{
  const calls=setup(t,path=>{
    assert.equal(path,'pages/'+compact)
    return {id,properties:{title:{type:'title',title:[{plain_text:'笔记'}]}}}
  })
  assert.equal(await notionStatus(),'out')
  assert.throws(()=>parentId('https://notion.so.example.org/'+compact))
  assert.throws(()=>checkedDocumentLink('notion',url+'?next=other'))
  assert.throws(()=>checkedDocumentLink('notion','https://example.org/'+compact))
  const link='https://www.notion.so/team/Page-'+compact+'?source=copy_link'
  const dest=await saveConnection('private-test-token',link)
  assert.equal(dest.label,'个人 / 笔记')
  const folders=await notionFolders()
  assert.equal(folders.folders[0].id,compact)
  assert.ok(!JSON.stringify(folders).includes('private-test-token'))
  await assert.rejects(notionDraft(message,()=>{},()=>{}),/保存位置已更改/)
  assert.ok(calls.every(([method])=>method==='GET'))
  await disconnect()
  assert.equal(await notionStatus(),'out')
  assert.deepEqual(chrome.storage.session.data,{})
})

test('Notion uploads one shared file, saves a private page in batches and reads all pages before confirming',async t=>{
  const file={type:'file',file:{url:'https://example.org/test.png'}}
  const draft={...message,cover:'pic',images:[{source:'data:image/png;base64,iVBORw0KGgo=',marker:'pic'}],
    blocks:blocks('<p><img src="pic" alt="配图"></p>'+'<p>正文</p>'.repeat(100))}
  const received=[]
  const calls=setup(t,(path,data,query,options)=>{
    if(path==='file_uploads')return {id}
    if(path==='file_uploads/'+compact+'/send'){
      assert.ok(data.get('file').size)
      assert.ok(!options.headers['Content-Type'])
      return {id,status:'uploaded'}
    }
    if(path==='pages'){
      assert.equal(data.parent,undefined)
      assert.equal(data.properties.title.title[0].text.content,'校对')
      assert.equal(data.cover.file_upload.id,id)
      assert.equal(data.children[0].image.file_upload.id,id)
      assert.equal(data.children.length,100)
      Object.assign(data.children[0].image,file)
      received.push(...data.children)
      return {id}
    }
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},cover:file,properties:{title:{title:[{plain_text:'校对'}]}}}
    assert.equal(path,'blocks/'+compact+'/children')
    if(data){received.push(...data.children);return {}}
    if(query.has('start_cursor'))return {results:received.slice(100)}
    return {results:received.slice(0,100),has_more:true,next_cursor:'next'}
  })
  await saveConnection('private-test-token','')
  await startDelivery(draft,origin,notionDraft,{waitForResult:true})
  assert.deepEqual((await deliveryStatus(draft,origin)).result,{url})
  assert.equal(received.length,101)
  assert.equal(calls.filter(([m])=>m==='PATCH').length,1)
  assert.ok(!JSON.stringify(chrome.storage.local.data).includes('private-test-token'))
  await startDelivery(draft,origin,notionDraft,{waitForResult:true})
  assert.equal(calls.filter(([m,p])=>m==='POST'&&p==='pages').length,1)
})

test('Notion resumes only fresh image references after upload failure and clears them after a page receipt',async t=>{
  const draft={...message,blocks:blocks('<p><img src="a"><img src="b"></p>'),
    images:[{marker:'a',source:'data:image/png;base64,QUJD'},{marker:'b',source:'data:image/png;base64,REVG'}]}
  const stored={type:'file',file:{url:'https://example.org/img'}}
  let attempts=0
  const calls=setup(t,(path,data)=>{
    if(path==='file_uploads')return {id}
    if(path==='file_uploads/'+compact+'/send'){
      if(++attempts===2)return new Response(null,{status:504})
      return {id,status:'uploaded',expiry_time:new Date(Date.now()+3600000).toISOString()}
    }
    if(path==='pages')return {id}
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:draft.blocks.map(b=>({type:'image',image:{...stored,caption:b.image.caption}}))}
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  await startDelivery(draft,origin,notionDraft,{waitForResult:true})
  assert.match((await deliveryStatus(draft,origin)).result.error,/第 2\/2 张图片上传失败/)
  assert.ok(!calls.some(([,p])=>p==='pages'))
  assert.doesNotMatch(JSON.stringify(chrome.storage.local.data),/QUJD|REVG|private-test-token/)
  const progress=[]
  await startDelivery(draft,origin,(article,_,checkpoint)=>notionDraft(article,(_p,s)=>progress.push(s),checkpoint),{waitForResult:true})
  assert.deepEqual((await deliveryStatus(draft,origin)).result,{url})
  assert.ok(progress.includes('复用第 1/2 张图片'))
  assert.equal(attempts,3)
  assert.ok(!Object.keys(chrome.storage.local.data).some(k=>k.startsWith('linkgo:uploads:')))
})

test('Notion lost append response verifies a complete prefix before continuing without replay',async t=>{
  const draft={...message,blocks:blocks('<p>正文</p>'.repeat(201))}
  const written=[]
  const calls=setup(t,(path,data)=>{
    if(path==='pages'){written.push(...data.children);return {id}}
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children'){
      if(!data)return {results:written}
      written.push(...data.children)
      if(written.length===200)throw TypeError('network timeout')
      return {}
    }
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  await startDelivery(draft,origin,notionDraft,{waitForResult:true})
  assert.deepEqual((await deliveryStatus(draft,origin)).result,{url})
  assert.equal(written.length,201)
  assert.equal(calls.filter(([m])=>m==='PATCH').length,2)
  assert.equal(calls.filter(([,p])=>p==='pages').length,1)
})

test('Notion equivalent plain text cannot conceal lost links and inline math, while split text runs are equivalent',async t=>{
  const draft={...message,blocks:blocks('<p>前言<a href="https://example.org">链接</a> $x$</p>'),verifyOnly:true,receiptId:id}
  const actual=structuredClone(draft.blocks)
  const runs=actual[0].paragraph.rich_text
  const saved=runs.splice(1)
  runs[0]={plain_text:'前言链接 x'}
  const calls=setup(t,path=>{
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:actual}
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  await assert.rejects(notionDraft(draft,()=>{},()=>{}),/第 1 个内容块行内格式、链接或公式不符/)
  runs.splice(0,1,{plain_text:'前',annotations:{bold:false,color:'default'}},{plain_text:'言'},...saved)
  assert.deepEqual(await notionDraft(draft,()=>{},()=>{}),{url})
  assert.ok(calls.every(([m])=>m==='GET'))
})

test('Notion readback failures retain the exact page ID and recover without a second write',async t=>{
  let failed=true
  const calls=setup(t,path=>{
    if(path==='pages')return {id}
    if(path==='pages/'+compact)return failed?new Response(null,{status:404}):
      {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:message.blocks}
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  await startDelivery(message,origin,notionDraft,{waitForResult:true})
  const first=(await deliveryStatus(message,origin)).result
  assert.equal(first.hasDraftId,true)
  assert.match(first.error,/未确认保存/)
  failed=false
  await startDelivery({...message,verifyOnly:true},origin,notionDraft,{waitForResult:true})
  assert.deepEqual((await deliveryStatus(message,origin)).result,{url})
  assert.equal(calls.filter(([m])=>m!=='GET').length,1)
})
