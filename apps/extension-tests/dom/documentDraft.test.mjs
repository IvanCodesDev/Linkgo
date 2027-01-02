import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {createHash} from 'node:crypto'
import {addYuqueEntry,yuqueDraft,yuqueFolders,yuquePage} from '../../extension/yuque.js'
import {drivePage,editorAddress,personalDraft} from '../../extension/feishuWeb.js'
import {feishuDraft,feishuFolders,blockBatches} from '../../extension/feishu.js'
import {imageDigest} from '../../extension/uploadCache.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {documentLink,checkedDocumentLink} from '../../extension/documentLinks.mjs'
import {createBroker} from '../../studio/scripts/feishuAuth.mjs'

const marker='linkgoasset'+'a'.repeat(32)
const source='data:image/png;base64,iVBORw0KGgo='
const draft={title:'晨间路线',images:[{marker,source}],markdown:'## 起点\n\n![公园]('+marker+')\n\n终点',html:'<h2>起点</h2><p><img/></p><p>终点</p>'}
// The editor sends marked image sources. A converted Lake response may
// contain only an image card or an unmarked placeholder.
const marked={...draft,html:draft.html.replace('<img/>','<img src="'+marker+'">')}
const noop=()=>{}
const blankYuque=()=>({book_id:11,id:123,title:draft.title,status:0,public:0,draft_version:0,body_asl_draft:''})
function setup(t,stub){
  const dom=new JSDOM('',{url:'https://www.yuque.com/dashboard'})
  t.after(()=>dom.window.close())
  globalThis.document=dom.window.document
  globalThis.location=dom.window.location
  document.cookie='yuque_ctoken=test'
  globalThis.FileReader=class {
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    tabs:{create:async opts=>{assert.equal(opts.active,false);return {id:1}},get:async()=>({url:location.href,status:'complete'}),remove:async()=>{}},
    scripting:{executeScript:async({func,args})=>[{result:await func(...args)}]}
  }
  const native=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(input,opts)=>{
    if(input.startsWith('data:'))return native(input)
    const url=new URL(input,location.href)
    const data=await stub(url.pathname,opts.body instanceof FormData?opts.body:JSON.parse(opts.body||'null'),opts,url.searchParams)
    if(data instanceof Response)return data
    return new Response(JSON.stringify({code:0,data}))
  })
}

for(const platform of ['yuque','feishu']){
  test(platform+' rejects incomplete image maps and mismatched order before any document write',async t=>{
    const requests=[]
    const yuque=platform==='yuque'
    setup(t,path=>{
      requests.push(path)
      if(path==='/api/mine')return {id:1}
      if(path==='/api/books')return [{id:11,name:'私密',user_id:1,public:0}]
      if(path.endsWith('/user_info'))return {open_id:'user_test'}
      assert.fail(path)
    })
    const account=await imageDigest(yuque?'yuque:1':'feishu:user_test')
    const second='linkgoasset'+'b'.repeat(32)
    const images=[...marked.images,{marker:second,source}]
    const html=marked.html+'<img src="'+second+'">'
    const markdown=marked.markdown+'\n\n![]('+second+')'
    const job={...marked,images,html,markdown,access:'fake',destination:{id:yuque?'11':'root',account}}
    const send=patch=>(yuque?yuqueDraft:feishuDraft)({...job,...patch},noop,noop)
    await assert.rejects(send({html:html.replace(marker,second)}),/顺序/)
    await assert.rejects(send({images:marked.images}),/第 2 张图片/)
    await assert.rejects(send({images:[...images,images[0]]}),/重复/)
    await assert.rejects(send({markdown:marked.markdown+'\n'+second,html:marked.html+second}),/图片位置/)
    assert.ok(requests.every(path=>path==='/api/mine'||path==='/api/books'||path.endsWith('/user_info')))
  })
  for(const mode of ['statusCode','success','content-range','retry-after']){
    test(platform+' rejects stale identity with '+mode+' without loading folders',async t=>{
      let calls=0
      setup(t,()=>{
        calls++
        const data=platform==='yuque'?{id:1}:{open_id:'offline_id'}
        const json={code:0,data}
        if(mode==='statusCode')json.statusCode=503
        if(mode==='success')json.success=false
        const headers=mode==='content-range'?{'Content-Range':'bytes 0-2/7'}:mode==='retry-after'?{'Retry-After':'60'}:{}
        return Response.json(json,{status:mode==='retry-after'?503:200,headers})
      })
      await assert.rejects(platform==='yuque'?yuqueFolders():feishuFolders('fake'),/语雀|飞书/)
      assert.equal(calls,1)
    })
  }
}

test('Yuque lists private personal books only and checkpoints before uploading and saving a private document',async t=>{
  const calls=[]
  let body,id
  setup(t,(path,p,options)=>{
    calls.push(path)
    if(path==='/api/mine')return {id:1}
    if(path==='/api/books')return [
      {id:11,name:'个人',public:0,user_id:1},{id:22,name:'公开',public:1,user_id:1},
      {id:33,name:'他人',public:0,user_id:2},{id:44,name:'未知',user_id:1},
      {id:55,name:'只读',public:0,user_id:1,abilities:{create_doc:false}}]
    if(path==='/api/docs'){
      assert.deepEqual(p,{book_id:11,title:draft.title,status:0,public:0,type:'Doc',format:'lake'})
      return {id:123}
    }
    if(path==='/api/upload/attach'){
      assert.equal(id,'123')
      assert.equal(p.get('file').type,'image/png')
      return {url:'https://cdn.nlark.com/a.png'}
    }
    if(path==='/api/docs/convert'){
      assert.match(p.content,/cdn.nlark.com\/a.png/)
      return {content:'<h2>起点</h2><card name="image"></card><p>终点</p>'}
    }
    if(path==='/api/docs/123/content'){
      assert.equal(p.save_type,'auto')
      assert.equal(options.method,'PUT')
      body=p.body_asl
      return {id:123}
    }
    if(path==='/api/docs/123')return {...blankYuque(),body_asl_draft:body??''}
    if(path==='/api/catalog_nodes')return []
    assert.fail(path)
  })
  const {account,folders}=await yuqueFolders()
  assert.deepEqual(folders,[{id:'11',name:'个人'}])
  const article={...marked,destination:{account,id:'11'}}
  await assert.rejects(yuqueDraft({...article,destination:{account,id:'22'}},noop,noop),/不可用/)
  await assert.rejects(yuqueDraft({...article,destination:{account:'other',id:'11'}},noop,noop),/账号已变更/)
  const saved=await yuqueDraft(article,noop,value=>{id=value})
  assert.equal(saved.url,'https://www.yuque.com/go/doc/123/edit')
  const verify={...article,verifyOnly:true,receiptId:id}
  assert.deepEqual(await yuqueDraft(verify,noop,noop),saved)
  body='<h2>起点</h2><p>终点</p>'
  await assert.rejects(yuqueDraft(verify,noop,noop),/未确认/)
  assert.equal(calls.filter(p=>p==='/api/docs').length,1)
  assert.equal(calls.filter(p=>p==='/api/docs/123/content').length,1)
})

for(const mode of ['URL alias','same bytes','switch','switch during uploads','partial attachment','partial document','public','ID only public','wrong book']){
  test('Yuque isolated private document / '+mode,async t=>{
    const calls=[]
    let uid=1
    const doc=blankYuque()
    const second='linkgoasset'+'b'.repeat(32)
    const different='data:image/png;base64,iVBORw0KGgoB'
    const html='<p>始</p><img><p>中</p><img><p>尾</p>'
    setup(t,(path,p,options)=>{
      calls.push(path)
      if(path==='/api/mine')return {id:uid}
      if(path==='/api/books')return [{id:11,name:'工作笔记',public:0,user_id:1}]
      if(path==='/api/docs'){
        if(mode==='partial document')return Response.json({data:doc},{status:206})
        if(mode==='public')return {...doc,public:1}
        if(mode==='ID only public'){doc.public=1;return {id:doc.id}}
        if(mode==='wrong book')return {...doc,book_id:12}
        return doc
      }
      if(path==='/api/docs/123')return doc
      if(path==='/api/upload/attach'){
        const n=calls.filter(row=>row===path).length
        if(mode==='switch during uploads')uid=2
        const url='https://cdn.nlark.com/picture'+(mode==='URL alias'?1:n)+'.png?signature='+n
        if(mode==='partial attachment')return Response.json({data:{url}},{status:206})
        return {url}
      }
      if(path==='/api/docs/convert'){
        if(mode==='switch')uid=2
        return {content:html}
      }
      if(path==='/api/docs/123/content'){
        assert.equal(options.method,'PUT')
        doc.body_asl_draft=p.body_asl
        return {id:123}
      }
      if(path==='/api/catalog_nodes')return []
      assert.fail(path)
    })
    const {account}=await yuqueFolders()
    const input='<p>始</p><img src="'+marker+'"><p>中</p><img src="'+second+'"><p>尾</p>'
    const article={...draft,html:input,destination:{id:'11',account},images:[{marker,source},{marker:second,source:mode==='same bytes'?source:different}],
      markdown:'始\n\n![]('+marker+')\n\n中\n\n![]('+second+')\n\n尾'}
    const run=()=>yuqueDraft(article,noop,noop)
    if(mode==='same bytes')assert.equal((await run()).url,documentLink('yuque','123'))
    else await assert.rejects(run(),/未确认保存/)
    assert.equal(calls.filter(path=>path==='/api/docs').length,1)
    assert.equal(calls.filter(path=>path==='/api/docs/123/content').length,mode==='same bytes'?1:0)
    assert.equal(calls.filter(path=>path==='/api/upload/attach').length,
      ['public','ID only public','wrong book','partial document'].includes(mode)?0:['switch during uploads','same bytes','partial attachment'].includes(mode)?1:2)
  })
}

for(const format of ['img','card'])for(const stage of ['convert','read','signatures','duplicate','placeholder','fallback','opaque']){
  test('Yuque verifies '+format+' sources during '+stage+' without resaving the document',async t=>{
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    const src=n=>'https://cdn.nlark.com/yuque/photo-'+n+'.png'
    const doc=(a,b)=>'<p>标识 '+marker+'</p>'+a+'<p>中间</p>'+b+'<p>结束</p>'
    const img=link=>'<img src="'+link+'">'
    const lake=link=>format==='img'?img(link):'<card name="image" value="data:'+encodeURIComponent(JSON.stringify({src:link}))+'"></card>'
    const html=doc(img(src(1)),img(src(2)))
    const markdown='标识 '+marker+'\n\n![]('+src(1)+')\n\n中间\n\n![]('+src(2)+')\n\n结束'
    const same=doc(lake(src(1)+'?signature=1'),lake(src(2)+'?signature=2'))
    const swapped=doc(lake(src(2)),lake(src(1)))
    let written=0
    setup(t,(path,p)=>{
      if(path==='/api/docs/convert'){
        if(stage==='convert'||stage==='fallback'&&p.from==='markdown')return {content:swapped}
        if(stage==='duplicate')return {content:doc(lake(src(1)),lake(src(1)))}
        if(stage==='placeholder')return {content:doc(lake(marker),lake(src(2)))}
        if(stage==='opaque')return {content:doc('<img>','<img>')}
        return {content:same}
      }
      if(path==='/api/docs/123/content'){written++;assert.equal(p.body_asl,stage==='opaque'?doc('<img>','<img>'):same);return {id:123}}
      if(path==='/api/docs/123')return written?{...blankYuque(),body_asl_draft:['read','opaque'].includes(stage)?swapped:html}:blankYuque()
      assert.fail(path)
    })
    const result=await yuquePage('save',{...draft,id:'123',book:'11',imageCount:2,html,markdown})
    if(['signatures','fallback'].includes(stage)){
      assert.equal(result.saved,true)
      assert.equal(written,1)
    }else{
      assert.equal(written,Number(['read','opaque'].includes(stage)))
      assert.equal(result.saved,undefined)
      assert.match(result.error,/图/)
      assert.doesNotMatch(result.error,/cdn\.nlark|signature/)
    }
  })
}

test('Yuque reads the logged-in dashboard during slow loading and retries only safe gateway failures',async t=>{
  let checks=0,reads=0
  setup(t,path=>{
    if(path==='/api/mine')return ++reads===1?new Response('',{status:502}):{id:1}
    if(path==='/api/books')return [{id:11,name:'私密文档',public:0,user_id:1}]
    assert.fail(path)
  })
  chrome.tabs.get=async()=>({url:location.href,status:'loading',pendingUrl:++checks<=5?location.href:undefined})
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  assert.deepEqual((await yuqueFolders()).folders,[{id:'11',name:'私密文档'}])
  assert.equal(reads,2)
  assert.equal(checks,6)
})

test('Yuque recovers a gateway timeout only on matching body readback without replaying the save',async t=>{
  let writes=0,conversions=0,reads=0,missing=false
  setup(t,path=>{
    if(path==='/api/docs/convert')return ++conversions===1?new Response('',{status:503}):{content:draft.html}
    if(path==='/api/docs/123/content'){writes++;return new Response('',{status:502})}
    if(path==='/api/docs/123')return !writes||missing?blankYuque():{...blankYuque(),body_asl_draft:++reads===1?'':draft.html}
    assert.fail(path)
  })
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const save=()=>yuquePage('save',{...draft,book:'11',id:'123',imageCount:1})
  assert.deepEqual(await save(),{saved:true})
  assert.equal(conversions,2)
  assert.equal(reads,2)
  assert.equal(writes,1)
  missing=true
  assert.match((await save()).error,/保存正文失败.*502.*正文尚未读回/)
  assert.equal(writes,2)
})

test('Yuque never repeats a gateway failure for a new document or original attachment',async t=>{
  const paths=[]
  setup(t,path=>{paths.push(path);return new Response('',{status:502})})
  assert.match((await yuquePage('create',{book:'11',title:draft.title})).error,/创建文档失败.*502/)
  assert.match((await yuquePage('upload',{book:'11',id:'123',data:source})).error,/上传配图失败.*502/)
  assert.deepEqual(paths,['/api/docs','/api/upload/attach'])
})

test('Yuque checks the chosen group and matches the exact saved document before any move',async t=>{
  let parent='',moves=0
  setup(t,(path,p,options)=>{
    if(path==='/api/mine')return {id:1,login:'writer'}
    if(path==='/api/books')return [{id:11,name:'笔记',slug:'private',public:0,user_id:1}]
    if(path==='/api/catalog_nodes')return [
      {type:'TITLE',title:'项目',uuid:'top'},
      {type:'TITLE',title:'复盘',uuid:'group',parent_uuid:'top'},
      {type:'DOC',doc_id:122,uuid:'unrelated'},
      {type:'DOC',doc_id:123,uuid:'node',parent_uuid:parent}]
    if(path==='/api/catalog_nodes/move'){
      assert.equal(options.method,'PUT')
      assert.equal(p.node_uuid,'node')
      assert.equal(p.target_uuid,'group')
      assert.equal(p.with_children,false)
      moves++
      parent=p.target_uuid
      return {}
    }
    assert.fail(path)
  })
  const {account,folders}=await yuqueFolders('11')
  assert.deepEqual(folders[1],{name:'项目 / 复盘',id:'group'})
  const target={account,id:'11',parent:'group'}
  const add=()=>addYuqueEntry(target,undefined,'123')
  assert.deepEqual(await add(),{cataloged:true})
  assert.deepEqual(await add(),{cataloged:true})
  parent='top'
  await assert.rejects(add(),/已保留原位置/)
  await assert.rejects(addYuqueEntry({...target,parent:'missing'},undefined,'123'),/分组已变更/)
  assert.equal(moves,1)
})

test('personal Feishu imports once, checks the fresh owned list and recovers without reuploading',async t=>{
  setup(t,()=>assert.fail('no API traffic'))
  const url='https://my.feishu.cn/docx/Document12345'
  const article={title:draft.title,destination:{account:'self',id:'personal-drive'},word:'UEsDBtest',taskId:'sample'}
  let uploads=0,tabs=0,receiptId,duplicate=false,lost=false,changeDuring='',owner='self'
  const store={}
  chrome.storage={local:{get:async()=>store,set:async obj=>Object.assign(store,obj)}}
  chrome.tabs.get=async()=>({url:'https://my.feishu.cn/drive/home/',status:'complete'})
  chrome.tabs.create=async opts=>{assert.equal(opts.active,false);return {id:++tabs}}
  chrome.scripting.executeScript=async({target,func,args:[action,p]})=>{
    if(func===editorAddress){
      assert.equal(action,article.title)
      assert.ok(target.tabId>1)
      if(changeDuring==='address')owner='other'
      return [{result:{url}}]
    }
    assert.equal(func,drivePage)
    if(action==='submit'){
      assert.equal(p.file,article.word)
      uploads++
      if(lost)throw Error('interrupted')
    }
    if(action==='find'&&changeDuring==='find'){
      owner='other'
      return [{result:{exists:true,url}}]
    }
    return [{result:{identity:{account:owner},prepare:{ready:true},submit:{submitted:true},
      status:{completed:true},find:{exists:duplicate||uploads>0&&target.tabId!==3}}[action]}]
  }
  const write=()=>personalDraft(article,noop,id=>{receiptId=id})
  duplicate=true
  await assert.rejects(write(),/同名/)
  duplicate=false
  assert.deepEqual(await write(),{url})
  assert.equal(tabs,4,'one stale owned list is retried without submitting Word twice')
  assert.match(receiptId,/^web_/)
  const verify={...article,verifyOnly:true,receiptId}
  assert.deepEqual(await personalDraft(verify,noop,noop),{url})
  await assert.rejects(personalDraft({...verify,title:'另一篇'},noop,noop),/未确认/)
  await assert.rejects(personalDraft({...verify,destination:{...article.destination,account:'other'}},noop,noop),/账号已变更/)
  for(changeDuring of ['find','address']){
    owner='self'
    await assert.rejects(personalDraft(verify,noop,noop),/账号已切换/)
  }
  changeDuring=''
  owner='self'
  assert.equal(uploads,1)
  uploads=0
  lost=true
  receiptId=null
  await assert.rejects(write(),/未确认/)
  assert.equal(receiptId,verify.receiptId)
  assert.equal(uploads,1)
})

test('personal Feishu refuses ambiguous owned links, including a second row with the docx suffix',async t=>{
  const dom=new JSDOM('<button>归我所有</button><a href="/docx/Document12345">晨间路线</a><a href="/docx/Document56789">晨间路线.docx</a>',
    {url:'https://my.feishu.cn/drive/home/'})
  t.after(()=>dom.window.close())
  for(const key of ['window','document','location','NodeFilter','getComputedStyle'])globalThis[key]=dom.window[key]
  for(const item of document.querySelectorAll('button,a'))item.getClientRects=()=>[{}]
  const result=await drivePage('find',{title:draft.title})
  assert.match(result.error,/多条同名/)
  assert.equal(result.url,undefined)
})

test('personal Feishu resolves a unique title without a popup or a foreign link',t=>{
  const dom=new JSDOM('<button>晨间路线</button>',{url:'https://my.feishu.cn/drive/home/'})
  t.after(()=>dom.window.close())
  for(const key of ['window','document','location','NodeFilter'])globalThis[key]=dom.window[key]
  const original=window.open
  const button=document.querySelector('button')
  button.getClientRects=()=>[{}]
  button.onclick=()=>window.open('/docx/Document12345?from=list')
  assert.equal(editorAddress(draft.title).url,'https://my.feishu.cn/docx/Document12345')
  assert.equal(window.open,original)
  button.onclick=()=>window.open('https://example.com/docx/Document12345')
  assert.equal(editorAddress(draft.title).url,undefined)
  const other=document.body.appendChild(button.cloneNode(true))
  other.getClientRects=button.getClientRects
  assert.equal(editorAddress(draft.title).ambiguous,true)
})

test('Yuque 502 at image six: read-only checks, one private doc, resume confirmed uploads, single content write',async t=>{
  const store={},calls=[],hits=[]
  const doc={id:123,book_id:11,status:0,public:0,draft_version:0,title:draft.title,body_asl_draft:'<p><br></p>'}
  const html='<h2>开始</h2>'+'<img>'.repeat(11)+'<p>结束</p>'
  setup(t,async(path,p)=>{
    calls.push(path)
    if(path==='/api/mine')return {id:1}
    if(path==='/api/books')return [{id:11,name:'私密',user_id:1,public:0}]
    if(path==='/api/docs')return doc
    if(path==='/api/docs/123')return doc
    if(path==='/api/upload/attach'){
      const i=new Uint8Array(await p.get('file').arrayBuffer()).at(-1)
      hits.push(i)
      if(hits.length===6)return new Response('',{status:502})
      return {url:'https://cdn.nlark.com/'+i+'.png'}
    }
    if(path==='/api/docs/convert'){
      assert.equal(p.content.match(/cdn.nlark.com/g).length,11)
      return {content:html}
    }
    if(path==='/api/docs/123/content'){doc.body_asl_draft=p.body_asl;return {id:123}}
    assert.fail(path)
  })
  chrome.storage={local:{
    async get(k){return {[k]:structuredClone(store[k])}},
    async set(v){Object.assign(store,structuredClone(v))},
    async remove(k){delete store[k]}
  }}
  const origin='http://localhost:5176'
  const {account}=await yuqueFolders()
  const job={platform:'yuque',taskId:'restart-images',destination:{id:'11',account},title:doc.title,html}
  let n=0
  const run=async options=>{
    const attempt=String(++n)
    const images=Array.from({length:11},(_,i)=>({marker:'linkgoasset'+String(100*n+i).padStart(32,'0'),
      source:'data:image/png;base64,'+Buffer.concat([Buffer.from(source.split(',')[1],'base64'),Buffer.from([i+1])]).toString('base64')}))
    const input=html.replace('<img>'.repeat(11),images.map(img=>'<img src="'+img.marker+'">').join(''))
    await startDelivery({...job,attempt,images,html:input,markdown:images.map(img=>'![]('+img.marker+')').join('\n'),...options},origin,yuqueDraft)
    return t.waitFor(async()=>{
      const {result}=await deliveryStatus(job,origin)
      assert.ok(result)
      return result
    },{interval:5,timeout:4000})
  }
  const first=await run({})
  assert.match(first.error,/6\/11.*502/)
  assert.equal(first.canResumeYuque,true)
  assert.equal(first.hasDraftId,true)
  assert.doesNotMatch(JSON.stringify(store),/base64|晨间路线|linkgoasset/)
  assert.equal((await run({verifyOnly:true})).canResumeYuque,true)
  const resume={repair:true,requireDraftId:true}
  await assert.rejects(run({...resume,receiptId:'456'}),/没有可续传/)
  assert.match((await run({...resume,title:'另一篇'})).error,/原稿/)
  doc.body_html='<p>用户新增内容</p>'
  assert.match((await run(resume)).error,/已有内容/)
  doc.body_html=''
  assert.deepEqual(hits,[1,2,3,4,5,6])
  const result=await run(resume)
  assert.equal(result.url,'https://www.yuque.com/go/doc/123/edit',result.error)
  assert.deepEqual(hits,[1,2,3,4,5,6,6,7,8,9,10,11])
  assert.equal(calls.filter(path=>path==='/api/docs').length,1)
  assert.equal(calls.filter(path=>path==='/api/docs/123/content').length,1)
  assert.doesNotMatch(JSON.stringify(store),/cdn.nlark.com|uploadHash/)
})

test('Yuque resumes on the same private document after conversion outages but locks after a lost PUT',async t=>{
  const store={},doc={id:123,book_id:11,status:0,public:0,draft_version:0,title:draft.title,body_asl_draft:'<p></p>'}
  let attempts=0,creates=0,uploads=0,converts=0,writes=0
  setup(t,path=>{
    if(path==='/api/mine')return {id:1}
    if(path==='/api/books')return [{id:11,name:'私密',user_id:1,public:0}]
    if(path==='/api/docs'){creates++;return doc}
    if(path==='/api/docs/123')return doc
    if(path==='/api/upload/attach'){uploads++;return {url:'https://cdn.nlark.com/one.png'}}
    if(path==='/api/docs/convert')return ++converts<=6?new Response('',{status:504}):{content:draft.html}
    if(path==='/api/docs/123/content'){writes++;return new Response('',{status:504})}
    assert.fail(path)
  })
  const pause=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>pause(fn,ms>300?1:ms,...args))
  chrome.storage={local:{
    async get(k){return {[k]:structuredClone(store[k])}},
    async set(v){Object.assign(store,structuredClone(v))},
    async remove(k){delete store[k]}
  }}
  const origin='http://localhost:5176'
  const {account}=await yuqueFolders()
  const job={...marked,platform:'yuque',taskId:'resume-conversion',destination:{id:'11',account}}
  const run=async options=>{
    await startDelivery({...job,attempt:String(++attempts),...options},origin,yuqueDraft)
    return t.waitFor(async()=>{
      const {result}=await deliveryStatus(job,origin)
      assert.ok(result)
      return result
    },{interval:5,timeout:4000})
  }
  const resume={repair:true,requireDraftId:true}
  for(const options of [{},resume]){
    const pending=await run(options)
    assert.match(pending.error,/转换正文失败.*504/)
    assert.equal(pending.canResumeYuque,true)
    assert.equal(writes,0)
  }
  const saved=await run(resume)
  assert.match(saved.error,/保存正文失败.*504/)
  assert.equal(saved.canResumeYuque,undefined)
  await assert.rejects(run(resume),/没有可续传/)
  for(const image of ['<img/>','<img src="https://cdn.nlark.com/other.png">']){
    doc.body_asl_draft=draft.html.replace('<img/>',image)
    assert.match((await run({verifyOnly:true})).error,/图片/)
  }
  doc.body_asl_draft=draft.html.replace('<img/>','<img src="https://cdn.nlark.com/one.png?signature=changed">')
  assert.equal((await run({verifyOnly:true})).url,'https://www.yuque.com/go/doc/123/edit')
  assert.deepEqual({creates,uploads,converts,writes},{creates:1,uploads:1,converts:7,writes:1})
})

test('Yuque first submission stops on a changed document and only reopens the cursor on transport failure before PUT',async t=>{
  let doc=blankYuque(),writes=0
  setup(t,path=>{
    if(path==='/api/docs/convert')return {content:draft.html}
    if(path==='/api/docs/123')return doc??new Response('',{status:502})
    writes++
  })
  t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
  const save=()=>yuquePage('save',{...draft,id:'123',book:'11',imageCount:1})
  for(const change of [{public:1},{draft_version:1},{body_html:'<p>保留编辑</p>'},{title:'另一个标题'}]){
    doc={...blankYuque(),...change}
    const result=await save()
    assert.ok(result.error)
    assert.equal(result.conversionInterrupted,undefined)
  }
  doc=null
  const result=await save()
  assert.match(result.error,/读取.*502/)
  assert.equal(result.conversionInterrupted,true)
  assert.equal(writes,0)
})

test('Yuque keeps exact large book identifiers and rejects rounded document numbers',async t=>{
  const book='8765432109876543210'
  const bodies=[]
  setup(t,(path,p)=>{
    bodies.push(p)
    return {id:Number(book)}
  })
  assert.match((await yuquePage('create',{book,title:draft.title})).error,/文档编号/)
  await yuquePage('group',{book,id:'123',node:'abc',parent:'def'})
  assert.equal(bodies[0].book_id,book)
  assert.equal(bodies[1].book_id,book)
  assert.equal(bodies[1].target_book_id,book)
})

test('Yuque refuses a document changed during conversion, including cards and unpublished edits',async t=>{
  const doc={id:123,book_id:11,title:draft.title,public:0,status:0,draft_version:0,body_draft:''}
  let writes=0
  setup(t,path=>{
    if(path==='/api/docs/convert'){
      doc.body_draft='<card name="image"></card>'
      return {content:draft.html}
    }
    if(path==='/api/docs/123')return doc
    writes++
  })
  const data={...draft,id:'123',book:'11',resuming:true,imageCount:1}
  assert.equal((await yuquePage('empty',data)).empty,true)
  assert.match((await yuquePage('save',data)).error,/已有内容/)
  assert.equal(writes,0)
  doc.body_draft=''
  for(const change of [{draft_version:1},{public:1},{status:1},{title:'新标题'},{book_id:9},{id:321},{body_draft:null}]){
    const before={...doc}
    Object.assign(doc,change)
    assert.ok((await yuquePage('empty',data)).error)
    Object.assign(doc,before)
  }
})

test('Yuque waits for the saved body after acknowledgement and never repeats a write',async t=>{
  let writes=0,reads=0
  setup(t,(path,p)=>{
    if(path==='/api/docs/convert')return {content:draft.html}
    if(path==='/api/docs/123/content'){writes++;return {id:123}}
    if(path==='/api/docs/123')return !writes?blankYuque():{...blankYuque(),body_asl_draft:++reads===1?'':draft.html}
    assert.fail(path)
  })
  assert.deepEqual(await yuquePage('save',{...draft,book:'11',id:'123',imageCount:1}),{saved:true})
  assert.equal(reads,2)
  assert.equal(writes,1)
})

test('Yuque recovery checks middle paragraphs, code, headings and image position even for a matching suffix',async t=>{
  const suffix='<p>这一段在错误的稿件里也会出现，末尾二十个字完全相同。</p>'
  const html='<h2>起点</h2><p>中段</p><img><pre>if a:\n    b()</pre>'+suffix
  const card='<card name="codeblock" value="data:'+encodeURIComponent(JSON.stringify({code:'if a:\n    b()'}))+'"></card>'
  const saved='<h2>起点</h2><p>中段</p><card name="image"><img></card>'+card+suffix
  let body=saved
  setup(t,(path,_,options)=>{
    assert.equal(options.method,'GET')
    return {book_id:11,id:123,title:draft.title,body_asl_draft:body,body_asl:saved}
  })
  const check=()=>yuquePage('verify',{title:draft.title,book:'11',id:'123',html})
  assert.equal((await check()).ok,true)
  for(body of ['',saved.replace('中段',''),saved.replaceAll('h2','h3'),saved.replace(card,''),saved.replace('%20',''),
    saved.replace('<p>中段</p>','').replace(card,'<p>中段</p>'+card)]){
    assert.equal((await check()).ok,false)
  }
})

test('Yuque compares converted Lake content with the original before the only body write',async t=>{
  const code='if a:\n    b()'
  const html='<h3>记录</h3><p>起点</p><img><p>中段</p><pre>'+code+'</pre><p>终点</p>'
  const card='<card name="codeblock" value="data:'+encodeURIComponent(JSON.stringify({code}))+'"></card>'
  const lake=html.replace('<img>','<card name="image"></card>').replace('<pre>'+code+'</pre>',card)
  let content,writes=0
  setup(t,(path,p)=>{
    if(path==='/api/docs/convert')return {content}
    if(path==='/api/docs/123/content'){writes++;return {id:123}}
    if(path==='/api/docs/123')return !writes?blankYuque():{...blankYuque(),body_asl_draft:content}
    assert.fail(path)
  })
  const save=()=>yuquePage('save',{...draft,book:'11',id:'123',html,imageCount:1})
  for(content of [lake.replace('中段',''),lake.replace('%20',''),lake.replaceAll('h3','h2'),
    lake.replace('<p>中段</p>','').replace('</h3>','</h3><p>中段</p>')]){
    assert.match((await save()).error,/语雀转换后/)
  }
  assert.equal(writes,0)
  content=lake
  assert.equal((await save()).saved,true)
  assert.equal(writes,1)
})

test('conversion losing images never overwrites the Yuque body',async t=>{
  setup(t,()=>({content:'<p>仅有文字</p>'}))
  const result=await yuquePage('save',{book:'11',id:'123',markdown:draft.markdown,imageCount:1})
  assert.match(result.error,/图片数量/)
})

test('document links cannot point at another editor or carry extra query parameters',()=>{
  for(const [platform,id] of [['yuque','123'],['feishu','abcde123456789']]){
    const url=documentLink(platform,id)
    assert.equal(checkedDocumentLink(platform,url),url)
    for(const other of [url+'?other=1',url.replace('www.','else.'),url+'#id'])assert.throws(()=>checkedDocumentLink(platform,other))
  }
})

test('Feishu stops listing folders when the cursor cycles across several pages',async t=>{
  let n=0
  setup(t,path=>{
    if(path.endsWith('/user_info'))return {open_id:'user_test'}
    return {has_more:n<3,next_page_token:['cursor1','cursor2','cursor1'][n++]}
  })
  await assert.rejects(feishuFolders('fake'),/列表不完整/)
  assert.equal(n,3)
})

test('Feishu checks nested block positions and code indentation on recovery',async t=>{
  const id='Document12345'
  const line=content=>({block_id:'code1',block_type:14,code:{elements:[{text_run:{content}}]}})
  const source='if True:\n    print(1)'
  const list={block_type:12,block_id:'list1',children:['code1']}
  let content=source,nested=true
  setup(t,path=>{
    if(path.endsWith('/user_info'))return {open_id:'user_test'}
    if(path.endsWith('/blocks/convert'))return {blocks:[list,line(source)],first_level_block_ids:['list1']}
    if(path.endsWith('/'+id))return {document:{document_id:id,title:draft.title}}
    if(path.endsWith('/blocks'))return {items:[
      {block_id:id,block_type:1,children:nested?['list1']:['list1','code1']},
      {...list,children:nested?['code1']:[]},line(content)]}
    assert.fail(path)
  })
  const article={title:draft.title,access:'fake',destination:{account:await imageDigest('feishu:user_test'),id:'root'},
    verifyOnly:true,receiptId:id,markdown:source,images:[]}
  const verify=()=>feishuDraft(article,noop,noop)
  assert.equal((await verify()).url,documentLink('feishu',id))
  content=source.replace('    ','')
  await assert.rejects(verify(),/未确认/)
  content=source
  nested=false
  await assert.rejects(verify(),/未确认/)
})

test('Feishu batches preserve nested trees and reject missing or cyclic children',()=>{
  const tree={first_level_block_ids:['a','b'],blocks:[{block_id:'c',parent_id:'a'},{block_id:'b'},
    {block_id:'a',children:['c'],table:{property:{merge_info:[1],row_size:1}}}]}
  const batches=blockBatches(tree,2)
  assert.deepEqual(batches.map(b=>b.children_id),[['a'],['b']])
  assert.deepEqual(batches[0].descendants[0].table.property,{row_size:1})
  assert.equal(batches[0].descendants[1].parent_id,undefined)
  assert.throws(()=>blockBatches(tree,1),/过长/)
  for(const child of ['a','absent']){
    tree.blocks[2].children=[child]
    assert.throws(()=>blockBatches(tree),/层级/)
  }
})

test('Feishu replaces images in their own blocks and checks the page order across paginated readback',async t=>{
  let created=0,saved,uploaded,token='',drops=false
  const id='DocumentToken123'
  const doc={document_id:id,title:draft.title}
  const paragraph=(block_id,text)=>({block_id,block_type:2,text:{elements:[{text_run:{content:text}}]}})
  const converted={first_level_block_ids:['a','b','c'],blocks:[paragraph('c','终点'),{block_id:'b',block_type:27,image:{}},paragraph('a','起点')],
    block_id_to_image_urls:[{block_id:'b',image_url:'https://linkgo.invalid/'+marker+'.png'}]}
  setup(t,(path,p,options,params)=>{
    assert.equal(options.headers.Authorization,'Bearer fake')
    if(path.endsWith('/user_info'))return {open_id:'user_test'}
    if(path.endsWith('/files'))return {files:[{type:'folder',token:'folder1',name:'笔记'},{type:'docx',token:'doc_1'}]}
    if(path.endsWith('/blocks/convert'))return converted
    if(path.endsWith('/documents')){
      assert.equal(p.folder_token,'folder1')
      created++
      return {document:doc}
    }
    if(path.endsWith('/descendant')){
      assert.equal(saved,id)
      assert.deepEqual(p.children_id,['a','b','c'])
      return {block_id_relations:[{temporary_block_id:'b',block_id:'image_block'}]}
    }
    if(path.endsWith('/upload_all')){
      assert.equal(p.get('parent_node'),'image_block')
      assert.equal(p.get('parent_type'),'docx_image')
      uploaded=true
      return {file_token:'asset_token'}
    }
    if(path.endsWith('/image_block')){
      assert.ok(uploaded)
      assert.equal(options.method,'PATCH')
      token=p.replace_image.token
      return {}
    }
    if(path.endsWith('/'+id))return {document:doc}
    if(path.endsWith('/blocks'))return params.get('page_token')?
      {items:[paragraph('A','起点'),{block_id:'image_block',block_type:27,image:{token:drops?'':token}}]}:
      {items:[{block_id:id,block_type:1,children:['A','image_block','C']},paragraph('C','终点')],has_more:true,page_token:'next'}
    assert.fail(path)
  })
  const {account,folders}=await feishuFolders('fake')
  assert.equal(account,await imageDigest('feishu:user_test'))
  assert.deepEqual(folders.map(f=>f.id),['root','folder1'])
  const article={...marked,access:'fake',destination:{id:'folder1',account}}
  await assert.rejects(feishuDraft({...article,markdown:draft.markdown.repeat(2),html:marked.html.repeat(2)},noop,noop),/全部正文图片/)
  const receipt=await feishuDraft(article,noop,value=>{saved=value})
  assert.equal(receipt.url,'https://www.feishu.cn/docx/'+id)
  drops=true
  await assert.rejects(feishuDraft({...article,verifyOnly:true,receiptId:id},noop,noop),/未确认/)
  assert.equal(created,1)
})

for(const mode of ['shuffled','swapped','duplicate relation','same node','same media','wrong location','partial page','partial media','delayed block','gateway']){
  test('Feishu two separate images / '+mode,async t=>{
    const id='NewDocument12345'
    const doc={document_id:id,title:draft.title}
    const calls=[],applied=new Map()
    const next='linkgoasset'+'b'.repeat(32)
    const keys=['first','last']
    const image=(block_id,token)=>({block_type:27,block_id,image:{token}})
    const converted={first_level_block_ids:keys,blocks:[image('last'),image('first')],
      block_id_to_image_urls:[{block_id:'last',image_url:'https://linkgo.invalid/'+next+'.png'},
        {block_id:'first',image_url:'https://linkgo.invalid/'+marker+'.png'}]}
    if(mode==='swapped')converted.block_id_to_image_urls.reverse().forEach((entry,i)=>{entry.block_id=keys[1-i]})
    const count=part=>calls.filter(p=>p.endsWith('/'+part)).length
    setup(t,(path,p,options)=>{
      calls.push(path)
      if(path.endsWith('/user_info')){
        if(mode==='gateway'&&count('user_info')===1)return new Response(null,{status:502})
        return {open_id:'user_test'}
      }
      if(path.endsWith('/blocks/convert'))return converted
      if(path.endsWith('/documents')){
        if(mode==='partial page')return Response.json({code:0,data:{document:doc}},{status:206})
        if(mode==='wrong location')return {document:{...doc,folder_token:'other_private'}}
        return {document:doc}
      }
      if(path.endsWith('/descendant')){
        const relations=keys.map(key=>({temporary_block_id:key,block_id:'node_'+key}))
        if(mode==='same node')relations[1].block_id=relations[0].block_id
        if(mode==='duplicate relation')relations.push({temporary_block_id:'first',block_id:'third_node'})
        return {block_id_relations:relations}
      }
      if(path.endsWith('/upload_all')){
        const result={file_token:mode==='same media'?'same_file':'file_'+p.get('parent_node')}
        return mode==='partial media'?Response.json({code:0,data:result},{status:206}):result
      }
      if(options.method==='PATCH'){
        applied.set(path.split('/').at(-1),p.replace_image.token)
        return {}
      }
      if(path.endsWith('/'+id))return {document:doc}
      if(path.endsWith('/blocks')){
        const items=keys.map(key=>image('node_'+key,applied.get('node_'+key)))
        if(mode==='delayed block'&&count('blocks')===1)items.pop()
        return {items}
      }
      assert.fail(path)
    })
    const account=await imageDigest('feishu:user_test')
    const message={...draft,access:'fake',destination:{id:'folder1',account},
      html:'<img src="'+marker+'"><img src="'+next+'">',
      markdown:'![]('+marker+')\n\n![]('+next+')',images:[{marker,source},{marker:next,source:'data:image/png;base64,iVBORw0KGgoB'}]}
    const run=()=>feishuDraft(message,noop,noop)
    if(['shuffled','delayed block','gateway'].includes(mode)){
      assert.equal((await run()).url,documentLink('feishu',id))
      assert.equal(applied.size,2)
      assert.equal(count('upload_all'),2)
      assert.equal(count('descendant'),1)
      assert.equal(count('documents'),1)
    }else{
      await assert.rejects(run(),/图片|未确认保存/)
      assert.equal(applied.size,mode==='same media'?1:0)
      assert.equal(count('upload_all'),mode==='partial media'?1:mode==='same media'?2:0)
      assert.equal(count('documents'),mode==='swapped'?0:1)
    }
  })
}

for(const mode of ['ok','folder','invalid media','duplicate','missing','double root','duplicate id','wrong parent','wrong document','wrong root']){
  test('Feishu rejects ambiguous block readback / '+mode,async t=>{
    const id='DocumentToken123'
    const doc={document_id:id,title:draft.title,folder_token:mode==='folder'?'other':'folder1'}
    const paragraph=(block_id,text)=>({block_id,block_type:2,text:{elements:[{text_run:{content:text}}]}})
    const converted={first_level_block_ids:['a','b','c'],blocks:[paragraph('c','终点'),{block_id:'b',block_type:27,image:{}},paragraph('a','起点')],
      block_id_to_image_urls:[{block_id:'b',image_url:'https://linkgo.invalid/'+marker+'.png'}]}
    const root={block_id:mode==='wrong root'?'badID':id,block_type:1,children:['one','two','three']}
    const items=[root,paragraph('one','起点'),{block_id:'two',block_type:27,image:{token:mode==='invalid media'?' ':'asset_token'}},paragraph('three','终点')]
    if(mode==='duplicate')root.children.push('two')
    if(mode==='missing')root.children.push('four')
    if(mode==='double root')items.unshift({...root})
    if(mode==='duplicate id'){items.shift();items.at(-1).block_id='two'}
    if(mode==='wrong parent')items[1].parent_id='another'
    if(mode==='wrong document')items[2].document_id='another'
    setup(t,path=>{
      if(path.endsWith('/user_info'))return {open_id:'user_test'}
      if(path.endsWith('/blocks/convert'))return converted
      if(path.endsWith('/'+id))return {document:doc}
      if(path.endsWith('/blocks'))return {items}
      assert.fail(path)
    })
    const account=await imageDigest('feishu:user_test')
    const msg={...draft,access:'fake',destination:{id:'folder1',account},receiptId:id,verifyOnly:true}
    const run=()=>feishuDraft(msg,noop,noop)
    if(mode==='ok')assert.ok((await run()).url)
    else await assert.rejects(run(),/飞书/)
  })
}

test('Feishu local OAuth binds callback to browser and origin, shares one refresh, and disconnects',async()=>{
  const host='127.0.0.1:5176',origin='http://'+host
  let now=0,params,refreshes=0
  const broker=createBroker({env:{FEISHU_APP_ID:'id',FEISHU_APP_SECRET:'secret'},now:()=>now,request:async(url,{body})=>{
    const payload=JSON.parse(body)
    if(payload.grant_type==='authorization_code'){
      assert.equal(createHash('sha256').update(payload.code_verifier).digest('base64url'),params.get('code_challenge'))
      return Response.json({access_token:'short',refresh_token:'long',expires_in:3600})
    }
    assert.equal(payload.refresh_token,'long')
    refreshes++
    return Response.json({access_token:'refreshed',expires_in:3600})
  }})
  async function run(path,cookie='',headers={}){
    const req={method:/session|disconnect|status/.test(path)?'POST':'GET',url:'/_linkgo/feishu/'+path,
      headers:{host,cookie,origin,'sec-fetch-site':'same-origin','x-linkgo-document':'feishu',...headers}}
    const res={setHeader(k,v){this[k]=v},writeHead(code,fields){Object.assign(this,fields)},end(value){this.body=value}}
    await broker(req,res)
    return res
  }
  assert.equal((await run('start','',{'sec-fetch-site':'cross-site'})).statusCode,403)
  const auth=await run('start')
  params=new URL(auth.Location).searchParams
  assert.ok(!auth.Location.includes('secret'))
  const callback='callback?code=ok&state='+params.get('state')
  assert.equal((await run(callback)).statusCode,400)
  const connected=await run(callback,auth['Set-Cookie'])
  const cookie=connected['Set-Cookie']
  assert.equal((await run(callback,auth['Set-Cookie'])).statusCode,400)
  assert.equal((await run('session',cookie,{origin:'https://example.com'})).statusCode,403)
  assert.equal((await run('session',cookie)).body,'{"access":"short"}')
  assert.equal((await run('status',cookie,{origin:'https://example.com'})).statusCode,403)
  assert.equal((await run('status',cookie)).body,'{"status":"in"}')
  now+=3601000
  assert.equal((await run('status',cookie)).body,'{"status":"expired"}')
  assert.equal(refreshes,0)
  const pages=await Promise.all([run('session',cookie),run('session',cookie)])
  assert.equal(refreshes,1)
  for(const result of pages)assert.equal(result.body,'{"access":"refreshed"}')
  await run('disconnect',cookie)
  assert.equal((await run('status',cookie)).body,'{"status":"out"}')
  assert.equal((await run('session',cookie)).statusCode,401)
})

test('Yuque checks the TeX carried by Lake cards and keeps checkbox labels outside code',async t=>{
  let written,preview
  const html='<p>令 $x$</p><p>☑ 已核对</p><p>☐ 待核对</p>'
  const markdown='令 $x$\n- [x] 已核对\n- [ ] 待核对\n~~~js\n- [x] 原样\n~~~'
  setup(t,(path,p)=>{
    if(path==='/api/docs/convert'){
      preview=p.content
      return {content:html.replace('$x$','<card name="math" value="data:'+encodeURIComponent(JSON.stringify({code:'x'}))+'"></card>')}
    }
    if(path==='/api/docs/123/content'){written=p.body_asl;return {id:123}}
    if(path==='/api/docs/123')return {...blankYuque(),body_asl_draft:written||''}
    assert.fail(path)
  })
  assert.equal((await yuquePage('save',{...draft,id:'123',book:'11',imageCount:0,html,markdown})).saved,true)
  assert.equal(preview,'令 $x$\n- ☑ 已核对\n- ☐ 待核对\n~~~js\n- [x] 原样\n~~~')
  assert.equal((await yuquePage('verify',{...draft,id:'123',book:'11',html:html.replace('$x$','$y$')})).ok,false)
})

test('Yuque compares private full exports when only the first part of the reader has mounted',async t=>{
  const path='/author/private/doc'
  const html='<p>原稿<em>斜体</em>后文</p><table><tr><td>A | B</td></tr></table><pre>_斜体_\n    x()</pre><p><img></p>'
  const markdown='原稿_斜体_后文\n| A | B |\n~~~\n_斜体_\n    x()\n~~~'
  let returned=html,reads=0
  setup(t,(url,body,options,query)=>{
    if(url===path+'/markdown'){
      assert.equal(options.method??'GET','GET')
      assert.equal(options.redirect,'error')
      assert.equal(query.get('latexcode'),'true')
      reads++
      return new Response(markdown,{'headers':{'content-type':'text/markdown'}})
    }
    assert.equal(url,'/api/docs/convert')
    assert.equal(body.content,'原稿斜体后文\n| A \\| B |\n~~~\n_斜体_\n    x()\n~~~')
    return {content:returned}
  })
  document.defaultView.history.replaceState({},'',path)
  document.body.innerHTML='<h1 id="article-title">'+draft.title+'</h1><div class="ne-viewer-body"><ne-p>原稿</ne-p><ne-hole></ne-hole></div>'
  const check=()=>yuquePage('readPage',{id:'123',book:'11',title:draft.title,path,html,passive:true})
  assert.equal((await check()).ok,true)
  returned=html.replace('    x','  x')
  assert.match((await check()).reason,/代码/)
  returned=html.replace('A | B','A')
  assert.match((await check()).reason,/正文/)
  returned=html
  document.querySelector('h1').textContent='另一篇'
  assert.match((await check()).error,/信息不符/)
  document.defaultView.history.replaceState({},'','/another')
  assert.match((await check()).error,/路径已变化/)
  assert.equal(reads,3)
})

test('Yuque reader uses CodeMirror lines, never gutter numbers or hidden virtual sections',async t=>{
  setup(t,()=>new Response('',{status:403}))
  const path='/author/private/doc'
  document.defaultView.history.replaceState({},'',path)
  document.body.innerHTML='<h1 id="article-title">'+draft.title+'</h1><div class="ne-viewer-body"><ne-h2>标题</ne-h2><ne-card data-card-name="image"></ne-card>'+
    '<ne-card data-card-name="codeblock"><div class="cm-gutters">12</div><div class="cm-content"><div class="cm-line">a</div><div class="cm-line">  b</div></div></ne-card></div>'
  const html='<h2>标题</h2><img><pre>a\n  b</pre>'
  const check=()=>yuquePage('readPage',{id:'123',book:'11',title:draft.title,path,html,passive:true})
  assert.equal((await check()).ok,true)
  document.querySelector('.cm-content').remove()
  assert.equal((await check()).ok,false)
})
