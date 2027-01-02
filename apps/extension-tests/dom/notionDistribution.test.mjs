import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {notionDraft,notionStatus,notionFolders,batches} from '../../extension/notionDraft.js'
import {parentId,saveConnection,disconnect,notionApi} from '../../extension/notionApi.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {imageDigest} from '../../extension/uploadCache.js'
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

for(const mode of ['normal','identity failure','partial profile','content range','success false','invalid status','rate limit','Retry-After','server hint','error object','stale page','missing JSON']){
  test('Notion API response / '+mode,async t=>{
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    let hits=0
    const identity=mode==='identity failure'||mode==='partial profile'
    const value={id:'1'.repeat(32),object:identity?'user':'page'}
    const request=()=>notionApi('isolated-test-token')(identity?'users/me':'pages',identity?undefined:{})
    t.mock.method(globalThis,'fetch',async()=>{
      hits++
      if(mode==='identity failure')return Response.json({...value,code:'unauthorized'})
      if(mode==='partial profile'||mode==='content range')return Response.json(value,{headers:{'Content-Range':'bytes 0-8/70'}})
      if(mode==='success false')return Response.json({...value,success:false})
      if(mode==='invalid status')return Response.json({...value,statusCode:500})
      if(mode==='rate limit')return Response.json(value,{status:429,headers:{'Retry-After':'1'}})
      if(mode==='Retry-After')return Response.json(value,{headers:{'Retry-After':'1'}})
      if(mode==='server hint')return Response.json(value,{status:503,headers:{'Retry-After':'1'}})
      if(mode==='error object')return Response.json({...value,object:'error'})
      if(mode==='stale page')return Response.json({...value,error:'invalid page'})
      if(mode==='missing JSON')return Response.json(null)
      return Response.json(value)
    })
    if(mode==='normal')assert.deepEqual(await request(),value)
    else await assert.rejects(request(),/Notion/)
    assert.equal(hits,1)
  })
}

test('Notion retries a throttled read only within its bounded delay and never replays an append',async t=>{
  const delays=[]
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{delays.push(ms);queueMicrotask(fn)})
  let hits=0,after='3'
  t.mock.method(globalThis,'fetch',async()=>{
    hits++
    if(hits===2)return Response.json({results:[]})
    return Response.json({object:'error'},{status:429,headers:{'Retry-After':after}})
  })
  const read=()=>notionApi('test')('blocks/test/children')
  assert.deepEqual(await read(),{results:[]})
  assert.ok(delays.includes(3000))
  assert.equal(hits,2)
  await assert.rejects(notionApi('test')('blocks/test/children',{children:[]},'PATCH'),/过于频繁/)
  assert.equal(hits,3)
  for(after of ['90','-2','invalid'])await assert.rejects(read(),/过于频繁/)
  assert.equal(hits,6)
})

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
  let attempts=0,started=0
  const calls=setup(t,(path,data)=>{
    const next='d'.repeat(32)
    if(path==='file_uploads')return {id:started++?next:id}
    if(path==='file_uploads/'+compact+'/send'||path==='file_uploads/'+next+'/send'){
      if(++attempts===2)return new Response(null,{status:504})
      return {id:attempts===1?id:next,status:'uploaded',expiry_time:new Date(Date.now()+3600000).toISOString()}
    }
    if(path==='pages')return {id}
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:draft.blocks.map((b,i)=>({type:'image',image:{
      type:'file',file:{url:'https://example.org/img-'+i},caption:b.image.caption}}))}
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

test('Notion refuses ambiguous destinations before looking up a parent',()=>{
  for(const link of ['https://user@www.notion.so/'+compact,'https://notion.so:8443/'+compact,
    url+'?p='+compact+'&p='+'a'.repeat(32)])assert.throws(()=>parentId(link),/Notion/)
  assert.equal(parentId(url+'?p='+'a'.repeat(32)),'a'.repeat(32))
})

for(const problem of ['parent as child','wrong parent','partial receipt','trashed page','other page title','missing page after creation']){
  test('Notion never appends a second batch after a bad create receipt: '+problem,async t=>{
    const child='c'.repeat(32)
    const calls=setup(t,(path,data)=>{
      if(path==='pages/'+compact)return {id,properties:{}}
      if(path==='pages/'+child&&problem==='missing page after creation')return new Response(null,{status:404})
      if(path==='pages'){
        if(problem==='missing page after creation')return {id:child}
        const response={id:child,parent:{type:'page_id',page_id:id},properties:data.properties}
        if(problem==='parent as child')response.id=id
        if(problem==='wrong parent')response.parent.page_id='a'.repeat(32)
        if(problem==='trashed page')response.in_trash=true
        if(problem==='other page title')response.properties.title.title[0].text.content='原有笔记'
        return Response.json(response,{status:problem==='partial receipt'?206:200})
      }
      throw Error('unexpected request')
    })
    const destination=await saveConnection('private-test-token',url)
    const draft={...message,destination,blocks:blocks('<p>正文</p>'.repeat(101))}
    const receipts=[]
    await assert.rejects(notionDraft(draft,()=>{},async page=>receipts.push(page)),/未确认保存/)
    assert.equal(calls.filter(([method])=>method==='PATCH').length,0)
    assert.deepEqual(receipts,[])
    if(problem==='missing page after creation')assert.ok(calls.some(([m,p])=>m==='GET'&&p==='pages/'+child))
    assert.equal(calls.filter(([m,p])=>m==='POST'&&p==='pages').length,1)
  })
}

const twoPictures=()=>({...message,blocks:blocks('<p><img src="a"><img src="b"></p>'),
  images:[{marker:'a',source:'data:image/png;base64,QUJD'},{marker:'b',source:'data:image/png;base64,REVG'}]})

test('Notion checks source order against actual nested image slots before creating uploads',async t=>{
  const calls=setup(t,()=>assert.fail('must stop before upload'))
  await saveConnection('private-test-token','')
  const html='<ul><li>正文<img src="a"><img src="b"></li></ul>'
  const article={...twoPictures(),html,markdown:'- 正文![](a)![](b)',blocks:blocks(html)}
  const run=changes=>notionDraft({...article,...changes},()=>{},()=>{})
  await assert.rejects(run({markdown:'- 正文![](b)![](a)'}),/顺序/)
  await assert.rejects(run({html:html.replace('src="a"','src="b"')}),/顺序/)
  await assert.rejects(run({blocks:blocks('<img src="b"><img src="a">')}),/图片.*顺序/)
  await assert.rejects(run({blocks:blocks(html+'<img src="a">')}),/图片.*数量/)
  assert.ok(calls.every(([method,path])=>method==='GET'&&path==='users/me'))
})

for(const mode of ['valid','archived','in trash','bad parent','wrong object','duplicate block','invalid image URL',
  'bad caption','same URL','expired link','expired cover','different cover','bad cursor','broken parent','loop']){
  test('Notion checks page contents on read-only recovery / '+mode,async t=>{
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    const file=n=>({type:'file',file:{url:'https://example.org/'+n+'.png?signature=original'}})
    const input=twoPictures()
    for(const b of input.blocks)b.image.caption=[{type:'text',text:{content:'配图'},annotations:{bold:true}}]
    const items=input.blocks.map((b,i)=>({object:'block',id:String(i+2).repeat(32),type:'image',
      parent:{type:'page_id',page_id:id},image:{...file(i+1),caption:structuredClone(b.image.caption)}}))
    const meta={object:'page',id,parent:{type:'workspace',workspace:true},cover:file(1),properties:{title:{title:[{plain_text:'校对'}]}}}
    meta.cover.file.url='https://example.org/1.png?signature=renewed'
    if(mode==='archived')items[0].archived=true
    if(mode==='in trash')items[0].in_trash=true
    if(mode==='bad parent')items[0].parent.page_id='b'.repeat(32)
    if(mode==='broken parent')items[0].parent={type:'block_id',block_id:id}
    if(mode==='wrong object')items[0].object='page'
    if(mode==='duplicate block')items[1].id=items[0].id
    if(mode==='loop')items[0].id=compact
    if(mode==='invalid image URL')items[0].image.file.url='https://example.org/loading%ZZ.png'
    if(mode==='bad caption')items[0].image.caption[0].annotations.bold=false
    if(mode==='same URL')items[1].image.file.url='https://example.org/1.png?signature=new'
    if(mode==='expired link')items[1].image.file.expiry_time='2020-01-01T00:00:00Z'
    if(mode==='expired cover')meta.cover.file.expiry_time='2020-01-01T00:00:00Z'
    if(mode==='different cover')meta.cover=file(2)
    const calls=setup(t,path=>{
      if(path==='pages/'+compact)return meta
      if(path==='blocks/'+compact+'/children')return {results:items,has_more:mode==='bad cursor'?null:false}
      assert.fail(path)
    })
    await saveConnection('private-test-token','')
    const mediaDigest=await imageDigest(JSON.stringify([compact,true,[0,0,1]]))
    const check=()=>notionDraft({...input,verifyOnly:true,cover:'a',images:[],receiptId:id,mediaDigest},()=>{},()=>{})
    if(mode==='valid')assert.equal((await check()).url,url)
    else await assert.rejects(check(),error=>/Notion/.test(error.message)&&!/signature|example.org/.test(error.message))
    assert.ok(calls.every(([method])=>method==='GET'))
  })
}

test('Notion rejects a deleted table row and a row belonging to another block',async t=>{
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const grid=blocks('<table><tr><td>校对</td></tr></table>')[0],table='c'.repeat(32)
  const row={...grid.table.children[0],id:'d'.repeat(32),parent:{type:'block_id',block_id:table}}
  setup(t,path=>{
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:[{...grid,id:table,has_children:true}]}
    if(path==='blocks/'+table+'/children')return {results:[row]}
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  const check=()=>notionDraft({...message,verifyOnly:true,receiptId:id,blocks:[grid]},()=>{},()=>{})
  assert.equal((await check()).url,url)
  row.archived=true
  await assert.rejects(check(),/Notion/)
  row.archived=false
  row.parent.block_id='e'.repeat(32)
  await assert.rejects(check(),/Notion/)
})

for(const resume of [false,true]){
  test('Notion reserves upload destinations before sending a different image, resumed: '+resume,async t=>{
    const draft=twoPictures()
    let issued=0
    const calls=setup(t,path=>{
      if(path==='file_uploads'){
        if(++issued===2&&resume)return new Response(null,{status:502})
        return {id:issued===1?id:compact.toUpperCase()}
      }
      if(path==='file_uploads/'+compact+'/send')return {id,status:'uploaded',expiry_time:new Date(Date.now()+3600000).toISOString()}
      throw Error('unexpected write')
    })
    await saveConnection('private-test-token','')
    const run=()=>notionDraft(draft,()=>{},async()=>{})
    if(resume){
      await assert.rejects(run(),/第 2\/2 张图片上传失败/)
      draft.images.reverse()
    }
    await assert.rejects(run(),/图片.*编号重复/)
    assert.equal(calls.filter(([,path])=>path.endsWith('/send')).length,1)
    assert.ok(!calls.some(([,path])=>path==='pages'))
  })
}

for(const mode of ['valid','start expired','start type','start object','send object','send length','send type','send expired']){
  test('Notion checks attachment metadata before creating the page / '+mode,async t=>{
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    const stale='2000-01-01T00:00:00Z'
    const ok=new Date(Date.now()+3600000).toISOString()
    const info={object:'file_upload',id,content_type:'image/png',expiry_time:ok}
    const article={...message,blocks:blocks('<p><img src="p"></p>'),images:[{marker:'p',source:'data:image/png;base64,QUJD'}]}
    const calls=setup(t,(path,p)=>{
      if(path==='file_uploads')return {...info,status:'pending',content_length:null,
        object:mode==='start object'?'page':info.object,content_type:mode==='start type'?'text/html':info.content_type,
        expiry_time:mode==='start expired'?stale:ok}
      if(path.endsWith('/send'))return {...info,status:'uploaded',object:mode==='send object'?'user':info.object,
        content_type:mode==='send type'?'image/gif':info.content_type,content_length:p.get('file').size+(mode==='send length'?1:0),
        expiry_time:mode==='send expired'?stale:ok}
      if(path==='pages')return {id}
      if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
      if(path==='blocks/'+compact+'/children')return {results:[{type:'image',image:{type:'file',file:{url:'https://example.org/p.png'},caption:[]}}]}
      assert.fail(path)
    })
    await saveConnection('private-test-token','')
    const run=()=>notionDraft(article,()=>{},()=>{})
    if(mode==='valid')assert.equal((await run()).url,url)
    else await assert.rejects(run(),/图片/)
    assert.equal(calls.filter(([,p])=>p.endsWith('/send')).length,mode.startsWith('start')?0:1)
    assert.equal(calls.filter(([,p])=>p==='pages').length,Number(mode==='valid'))
  })
}

test('Notion shares repeated image bytes within one task even when a reference has no cache lifetime',async t=>{
  const draft=twoPictures()
  draft.html='<p><img src="a"><img src="b"></p>'
  draft.markdown=''
  draft.images[1].source=draft.images[0].source
  const calls=setup(t,(path,data)=>{
    if(path==='file_uploads')return {id}
    if(path.endsWith('/send'))return {id,status:'uploaded'}
    if(path==='pages'){
      assert.deepEqual(data.children.map(b=>b.image.file_upload.id),[id,id])
      return {id}
    }
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},properties:{title:{title:[{plain_text:'校对'}]}}}
    return {results:draft.blocks.map(b=>({type:'image',image:{type:'file',file:{url:'https://example.org/img'},caption:b.image.caption}}))}
  })
  await saveConnection('private-test-token','')
  let proof
  assert.deepEqual(await notionDraft(draft,()=>{},async(_id,_,digest)=>{proof=digest}),{url})
  assert.match(proof,/^[a-f0-9]{64}$/)
  assert.deepEqual(await notionDraft({...draft,images:[],receiptId:id,verifyOnly:true,mediaDigest:proof},()=>{},()=>{}),{url})
  assert.equal(calls.filter(([,path])=>path.endsWith('/send')).length,1)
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

const blockText=b=>b[b.type].rich_text.map(r=>r.text?.content??r.equation.expression).join('')

test('Notion keeps quoted paragraphs, non-one numbering, nested checklists, code and follow-up paragraphs in their parent',()=>{
  const html='<blockquote>\n<p>甲</p>\n<p>乙</p>\n</blockquote>\n'+
    '<ol start="3"><li><p>导航 <strong>粗体</strong></p>\n<ul><li><span class="md-check">☑</span> 完成</li>'+
    '<li>复习 $x_i$<ol start="7"><li>下一层</li></ol></li></ul><p>补充说明</p></li>'+
    '<li>末项</li></ol><ol><li>例题<pre>print(1)</pre></li><li>练习</li></ol>'
  const result=blocks(html)
  assert.deepEqual(result.map(b=>b.type),['quote','quote','paragraph','paragraph','numbered_list_item','numbered_list_item'])
  assert.deepEqual(result.map(blockText),['甲','乙','3. 导航 粗体','4. 末项','例题','练习'])
  assert.equal(result[2].paragraph.rich_text.at(-1).annotations.bold,true)
  const children=result[2].paragraph.children
  assert.deepEqual(children.map(b=>b.type),['to_do','bulleted_list_item','paragraph','paragraph'])
  assert.equal(children[0].to_do.checked,true)
  assert.equal(blockText(children[0]).trim(),'完成')
  assert.equal(children[1].bulleted_list_item.rich_text.at(-1).equation.expression,'x_i')
  assert.equal(blockText(children[2]),'　7. 下一层')
  assert.equal(blockText(children[3]),'补充说明')
  assert.equal(result[4].numbered_list_item.children[0].type,'code')
  const legacy=notionBlocks(JSDOM.fragment(html),false)
  assert.equal(legacy[1].type,'paragraph')
  assert.ok(!legacy.some(b=>b[b.type].children))
  assert.equal(legacy[2].type,'numbered_list_item')
})

test('Notion preserves numbering around resets and bounds long sublists without dropping an item',()=>{
  const numbered=blocks('<ol start="0"><li>零</li><li value="9">九</li><li>十</li></ol>')
  assert.deepEqual(numbered.map(blockText),['0. 零','9. 九','10. 十'])
  const many=blocks('<ul><li>外层<ul>'+Array.from({length:110},(_,i)=>'<li>步骤 '+i+'</li>').join('')+'</ul></li></ul>')
  assert.deepEqual(many.map(blockText).slice(0,3),['外层','　• 步骤 0','　• 步骤 1'])
  assert.equal(blockText(many.at(-1)),'　• 步骤 109')
  assert.equal(many.length,111)
  const compound=blocks('<ul><li>父<ul>'+'<li>内容</li>'.repeat(100)+'</ul></li></ul>')[0]
  assert.equal(compound.bulleted_list_item.children.length,100)
  assert.deepEqual(batches(Array(10).fill(compound)).map(g=>g.length),[9,1])
})

test('Notion writes a nested image once and checks children, edits and extra blocks on read-only retries',async t=>{
  const child='a'.repeat(32)
  const stored={type:'file',file:{url:'https://example.org/test.png'}}
  const draft={...message,cover:'pic',images:[{source:'data:image/png;base64,iVBORw0KGgo=',marker:'pic'}],
    blocks:blocks('<ul><li>阶段一<ul><li>子标题</li></ul><img src="pic" alt="配图"></li><li>阶段二</li></ul>')}
  let parent,parts
  const calls=setup(t,(path,data)=>{
    if(path==='file_uploads')return {id}
    if(path==='file_uploads/'+compact+'/send')return {id,status:'uploaded'}
    if(path==='pages'){
      parent=data.children
      assert.equal(parent.length,2)
      parts=parent[0].bulleted_list_item.children
      delete parent[0].bulleted_list_item.children
      assert.equal(parts[1].image.file_upload.id,id)
      Object.assign(parts[1].image,stored)
      Object.assign(parent[0],{has_children:true,id:child})
      return {id}
    }
    if(path==='pages/'+compact)return {id,parent:{type:'workspace'},cover:stored,properties:{title:{title:[{plain_text:'校对'}]}}}
    if(path==='blocks/'+compact+'/children')return {results:parent}
    if(path==='blocks/'+child+'/children')return {results:parts}
    assert.fail(path)
  })
  await saveConnection('private-test-token','')
  const receipt=await notionDraft(draft,()=>{},async got=>assert.equal(got,compact))
  assert.deepEqual(receipt,{url})
  assert.equal(draft.blocks[0].bulleted_list_item.children[1].image.marker,'pic')
  const check=()=>notionDraft({...draft,verifyOnly:true,receiptId:compact,images:[]},()=>{},()=>{})
  assert.deepEqual(await check(),{url})
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  parts[0].bulleted_list_item.rich_text[0].text.content='变化'
  await assert.rejects(check(),/第 1 个内容块.*子项.*文字不符/)
  parts[0].bulleted_list_item.rich_text[0].text.content='子标题'
  parent[1].has_children=true
  await assert.rejects(check(),/第 2 个内容块.*子项/)
  assert.equal(calls.filter(([m,p])=>m==='POST'&&p==='pages').length,1)
  assert.equal(calls.filter(([m,p])=>m==='POST'&&p==='file_uploads').length,1)
  assert.equal(calls.filter(([m])=>m==='PATCH').length,0)
})

test('Notion sizes long Unicode code, paragraphs and quotes by encoded bytes without changing the original',()=>{
  const code=('  print("路径 ── 测试🌿")\n').repeat(15500)
  const long='中文测试🌿'.repeat(29000)
  const out=blocks('<pre><code class="language-py">'+code+'</code></pre><p>'+long+'</p><blockquote>'+long+'</blockquote>')
  const groups=batches(out)
  assert.ok(out.length>=6)
  assert.ok(groups.length>1)
  for(const group of groups)assert.ok(Buffer.byteLength(JSON.stringify({children:group}))<=440100)
  for(const [kind,value] of [['code',code],['paragraph',long],['quote',long]]){
    const parts=out.filter(b=>b.type===kind)
    assert.ok(parts.length>=2,kind)
    assert.equal(parts.map(blockText).join('')===value,true)
    for(const part of parts){
      assert.ok(part[kind].rich_text.length<=100)
      assert.ok(part[kind].rich_text.every(r=>r.text.content.length<=2000&&!/[\uD800-\uDBFF]$/.test(r.text.content)))
      if(kind==='code'){
        assert.equal(part.code.language,'python')
        assert.ok(blockText(part).endsWith('\n'))
      }
    }
  }
})

test('Notion splits oversized tables between rows, keeps the header once and validates every nested block',()=>{
  const data=Array.from({length:80},(_,i)=>i+'甲'.repeat(2200))
  const table='<table><thead><tr><th>序号</th></tr></thead><tbody>'+data.map(label=>'<tr><td>'+label+'</td></tr>').join('')+'</tbody></table>'
  const out=blocks(table)
  assert.ok(out.length>1)
  assert.deepEqual(out.map(b=>b.table.has_column_header),[true,false])
  assert.deepEqual(out.flatMap(b=>b.table.children.map(row=>row.table_row.cells[0].map(r=>r.text.content).join(''))),['序号',...data])
  assert.ok(batches(out).length>=2)
  const list=blocks('<ol start="4"><li>正文<pre>'+data.join('\n')+'</pre></li><li>末项</li></ol>')
  assert.doesNotThrow(()=>batches(list))
  assert.equal(blockText(list[0]),'4. 正文')
  assert.equal(blockText(list.at(-1)),'5. 末项')
  assert.equal(list.filter(b=>b.type==='code').map(blockText).join('')===data.join('\n'),true)
})

test('Notion checks indivisible rows before upload and identifies the offending row',()=>{
  const row='<td>'+'例'.repeat(80000)+'</td>'
  assert.throws(()=>blocks('<table><tr><th>甲</th><th>乙</th></tr><tr>'+row+row+'</tr></table>'),/Notion 表格第 2 行/)
})

test('Notion keeps intentional inline spaces, nested parent bullets and numbering in a table',()=>{
  const out=blocks('<p>First<span> </span><em>last</em> <u> </u>word</p>'+
    '<ul><li><ul><li>子项</li></ul></li></ul>'+
    '<table><tr><td><ol reversed start="6"><li>甲</li><li value="4">乙</li><li>丙</li></ol></td></tr></table>')
  assert.equal(blockText(out[0]),'First last  word')
  assert.equal(blockText(out[1]),'')
  assert.equal(blockText(out[1].bulleted_list_item.children[0]),'子项')
  assert.equal(out[2].table.children[0].table_row.cells[0].map(v=>v.text.content).join(''),'6. 甲\n4. 乙\n3. 丙')
})

test('Notion validates full size before sending even one picture from an older client',async t=>{
  const calls=setup(t,()=>{throw Error('unexpected request')})
  await saveConnection('private-test-token','')
  const draft={...message,images:[{marker:'pic',source:'data:image/png;base64,iVBORw0KGgo='}],
    blocks:[...blocks('<p><img src="pic"></p>'),{type:'code',code:{rich_text:[{type:'text',text:{content:'列'.repeat(150000)}}]}}]}
  await assert.rejects(notionDraft(draft,()=>{},async()=>{}),/过大/)
  assert.deepEqual(calls.filter(([,p])=>p!=='users/me'),[])
})

test('Notion combines an over-fragmented cell without merging links, styles or adjacent equations',()=>{
  const repeated='<strong>甲</strong>'.repeat(101)
  const cell='<a href="https://example.org/a">'+repeated+'</a><em>乙</em>$x$$y$'+
    '<a href="https://example.org/b">'+repeated+'</a>'
  const [grid]=blocks('<table><tr><td>'+cell+'</td></tr></table>')
  const [runs]=grid.table.children[0].table_row.cells
  assert.equal(runs.length,5)
  assert.equal(runs[0].text.content,'甲'.repeat(101))
  assert.ok(runs[0].annotations.bold)
  assert.ok(runs[1].annotations.italic)
  assert.equal(runs[0].text.link.url,'https://example.org/a')
  assert.equal(runs[4].text.link.url,'https://example.org/b')
  assert.deepEqual(runs.slice(2,4).map(r=>r.equation.expression),['x','y'])
  assert.throws(()=>blocks('<table><tr><td>'+'<i>乙</i><b>丙</b>'.repeat(51)+'</td></tr></table>'),/单元格/)
})
