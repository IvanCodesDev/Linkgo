import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {columnPage,columnDraft} from '../../extension/columnDraft.js'
import {columnLink,columnId} from '../../extension/columnLinks.mjs'
import {openLinkedDraft} from '../../extension/openLinkedDraft.js'

function page(t,platform,handler){
  const dom=new JSDOM('<script>var options={config:JSON.parse(\'{"uid":"1234"}\')}</script><body></body>',{url:columnLink(platform,'42')})
  t.after(()=>dom.window.close())
  // JSDOM does not fetch images. Individual cases below override these
  // defaults to simulate lazy loading and broken or incomplete downloads.
  Object.defineProperties(dom.window.HTMLImageElement.prototype,{
    complete:{configurable:true,get:()=>true},naturalWidth:{configurable:true,get:()=>128}
  })
  for(const key of ['document','location','NodeFilter'])globalThis[key]=dom.window[key]
  globalThis.FileReader=class {
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  document.cookie='bili_jct=local-test'
  const native=globalThis.fetch
  const calls=[]
  t.mock.method(globalThis,'fetch',async (input,options={})=>{
    if(String(input).startsWith('data:'))return native(input)
    const url=new URL(input,location.href)
    calls.push(url.pathname)
    const response=handler(url,options.body)
    return response instanceof Response?response:new Response(typeof response==='string'?response:JSON.stringify(response))
  })
  const state={}
  const tabs=[]
  globalThis.chrome={
    tabs:{
      async create(tab){tabs.push(tab);return {id:1}},
      async get(){return {url:tabs[0].url,status:'complete'}},
      async remove(){},
    },
    scripting:{async executeScript({func,args}){return [{result:await func(...args)}]}},
    storage:{local:{
      async get(key){return {[key]:state[key]}},
      async set(values){Object.assign(state,values)},
      async remove(key){delete state[key]}
    }}
  }
  return {calls,tabs}
}
const source='data:image/png;base64,iVBORw0KGgo='

for(const platform of ['weibo','bilibili']){
  test(platform+' requests the whole lazy gallery on the first read',async t=>{
    page(t,platform,()=>assert.fail('unexpected request'))
    const url=platform==='weibo'?'https://wx3.sinaimg.cn/large/':'https://i0.hdslb.com/bfs/article/'
    const html='<p>画廊</p>'+Array.from({length:15},(_,i)=>'<img src="pic'+i+'.png">').join('')
    const title='文章'
    document.body.innerHTML='<input value="'+title+'"><div class="ProseMirror">'+html.replaceAll('src="','src="'+url)+'</div>'
    let complete=false
    for(const img of document.images){
      img.loading='lazy'
      Object.defineProperty(img,'complete',{get:()=>complete})
    }
    const read=()=>columnPage(platform,'read',{title,html})
    assert.equal((await read()).matched,false)
    assert.equal(document.images.length,15)
    assert.ok(Array.from(document.images).every(img=>img.loading==='eager'))
    complete=true
    assert.equal((await read()).matched,true)
  })

  for(const mode of ['ready','pending','lazy','hidden note','hidden row','hidden column','hidden code','extra blob','extra broken','extra not loaded','other origin','caption','widget','decorative']){
    test(platform+' checks the entire rendered column / '+mode,async t=>{
      const {calls}=page(t,platform,()=>assert.fail('unexpected request'))
      const src=platform==='weibo'?'https://wx3.sinaimg.cn/large/real.jpg':'https://i0.hdslb.com/bfs/article/real.png'
      const html='<p>第一段</p><table><tbody><tr><td>数据</td><td>总量</td></tr></tbody></table>'+
        '<img src="marker"><p>关键结论</p><pre>if a:\n    run()</pre><p>结束</p>'
      const title='图文测试'
      document.body.innerHTML='<input value="'+title+'"><div class="ProseMirror">'+html.replace('marker',src)+'</div>'
      const editor=document.querySelector('.ProseMirror')
      const image=editor.querySelector('img')
      Object.defineProperties(image,{complete:{get:()=>mode!=='pending'&&(mode!=='lazy'||image.loading==='eager')},naturalWidth:{value:256}})
      if(mode==='lazy')image.loading='lazy'
      if(mode==='hidden note')editor.querySelectorAll('p')[1].innerHTML='<span style="display:none">关键结论</span>'
      if(mode==='hidden row')editor.querySelector('tr').style.visibility='hidden'
      if(mode==='hidden column')editor.querySelector('td').style.display='none'
      if(mode==='hidden code')editor.querySelector('pre').style.display='none'
      if(mode.startsWith('extra')||mode==='other origin'){
        const second=document.createElement('img')
        editor.append(second)
        second.src=mode==='other origin'?'https://example.org/alien.png':mode==='extra blob'?'blob:temporary':src
        Object.defineProperties(second,{complete:{value:mode!=='extra not loaded'},naturalWidth:{value:mode==='extra broken'?0:256}})
      }
      if(mode==='caption')image.insertAdjacentHTML('afterend','<figcaption>主图</figcaption>')
      if(mode==='widget')editor.insertAdjacentHTML('afterbegin','<div role="toolbar"><button><img src="blob:ignored"></button></div>')
      if(mode==='decorative')editor.insertAdjacentHTML('afterbegin','<img role="presentation" src="blob:icon">')
      const expected=['ready','lazy','widget','caption','decorative'].includes(mode)
      const result=await columnPage(platform,'read',{title,html,address:location.href})
      assert.equal(result.matched,expected,JSON.stringify(result))
      if(mode==='lazy')assert.equal(image.loading,'eager')
      assert.deepEqual(calls,[])
    })
  }
}

const html='<h2>标题</h2><p>段落<strong>加粗</strong></p><p><img src="first"></p><pre><code>print(1)</code></pre>'
const article={taskId:'demo',title:'标题核对',html,images:[{source,marker:'first'}]}

for(const platform of ['weibo','bilibili']){
  test(platform+' compares every parsed slot before binding a receipt, including repeated images',async t=>{
    const {calls}=page(t,platform,()=>assert.fail('Unexpected network request'))
    const images=['first','second'].map(marker=>[marker,{url:'https://example.org/'+marker+'.png'}])
    const content=html+'<img src="second"><img src="first">'
    const plan=pictureOrder=>columnPage(platform,'plan',{html:content,images,pictureOrder})
    assert.match((await plan(['first','second','first'])).mediaDigest,/^[0-9a-f]{64}$/)
    for(const order of [['first','second'],['second','first','first']])
      assert.match((await plan(order)).error,/图片数量或顺序/)
    assert.deepEqual(calls,[])
  })
}

test('Weibo can read the account before images finish loading, without writing during navigation',async t=>{
  const {calls,tabs}=page(t,'weibo',url=>{
    if(url.pathname.endsWith('/create'))return {code:'100000',data:{id:'42'}}
    if(url.pathname.endsWith('/save'))return {code:'100000'}
    throw Error('unexpected request')
  })
  document.defaultView.history.replaceState(null,'','/article/v5/editor')
  let polls=0
  chrome.tabs.get=async()=>({url:tabs[0].url,status:'loading',pendingUrl:++polls===1?tabs[0].url:undefined})
  const result=await columnDraft({...article,platform:'weibo',html:'<p>正文</p>',images:[]},()=>{},async()=>{})
  assert.equal(result.url,columnLink('weibo','42'))
  assert.ok(polls>1)
  assert.equal(calls.length,2)
})

for(const mode of ['root','data','image','error number','status','error map']){
  test('Weibo rejects a stale PID before creating the draft / '+mode,async t=>{
    const {calls}=page(t,'weibo',url=>{
      assert.equal(url.host,'picupload.weibo.com')
      const image={pid:'testphoto123'},data={pics:{pic_1:image}},result={data}
      if(mode==='root')result.success='0'
      if(mode==='data')data.ok=false
      if(mode==='image')image.success='false'
      if(mode==='error number')result.error_code=502
      if(mode==='status')result.code=503
      if(mode==='error map')data.errors={image:'未完成'}
      return result
    })
    await assert.rejects(columnDraft({...article,platform:'weibo'},()=>{}),/微博未接受图片/)
    assert.deepEqual(calls,['/interface/pic_upload.php'])
  })
}

test('Weibo uploads once, keeps large IDs intact, stores the checkpoint before saving and opens only on request',async t=>{
  const id='5633333333333333333'
  let checkpoint,fields
  const {calls,tabs}=page(t,'weibo',(url,body)=>{
    if(url.host==='picupload.weibo.com')return {data:{pics:{pic_1:{pid:'testphoto123'}}}}
    if(url.pathname.endsWith('/create'))return '{"code":100000,"data":{"id":'+id+'}}'
    if(url.pathname.endsWith('/save')&&checkpoint===id){fields=body;return {code:'100000'}}
    throw Error('unexpected request')
  })
  const saved=await columnDraft({...article,platform:'weibo',cover:'first',excerpt:'微博简介'},()=>{},async value=>{checkpoint=value})
  assert.equal(saved.url,columnLink('weibo',id))
  assert.equal(saved.coverPlacement,'native')
  assert.deepEqual(calls,['/interface/pic_upload.php','/article/v5/aj/editor/draft/create','/article/v5/aj/editor/draft/save'])
  assert.equal(fields.get('id'),id)
  assert.equal(fields.get('summary'),'微博简介')
  assert.equal(fields.get('status'),'0')
  assert.equal(fields.get('save'),'1')
  assert.equal(fields.get('cover'),'https://wx3.sinaimg.cn/large/testphoto123.jpg')
  assert.match(fields.get('content'),/data-pid="testphoto123"/)
  assert.equal(tabs.length,1)
  assert.equal(tabs[0].active,false)
  await openLinkedDraft('weibo',saved.url,2)
  assert.deepEqual(tabs[1],{url:saved.url,active:true,windowId:2})
})

test('Weibo restores images as editable figures between paragraphs, including links, soft breaks and repeated markers',async t=>{
  let content
  page(t,'weibo',(url,body)=>{
    assert.match(url.pathname,/\/draft\/save$/)
    content=body.get('content')
    return {code:'100000'}
  })
  const url='https://wx3.sinaimg.cn/large/example.jpg'
  const input='<p>用 <strong>速度</strong> 计算均速。<br><img alt="数学公式" width="119" src="first">下一段<a href="https://example.org"><img src="first"></a>结论</p><p><img src="first"><br></p><pre><code>print(1)</code></pre>'
  const result=await columnPage('weibo','save',{uid:'1234',id:'42',title:'测试',html:input,images:[['first',{url,fileId:'example'}]]})
  assert.equal(result.saved,true)
  const root=document.createElement('div')
  root.innerHTML=content
  assert.deepEqual(Array.from(root.children,node=>node.tagName),['P','FIGURE','P','FIGURE','P','FIGURE','PRE'])
  assert.equal(root.querySelectorAll('figure.image>img[data-pid="example"]').length,3)
  assert.equal(root.querySelector('img').width,119)
  assert.equal(root.textContent,'用 速度 计算均速。下一段结论print(1)')
})

for(const platform of ['bilibili','weibo'])for(const mode of ['conflict','partial','backoff','guestWithId','lateResponse','gateway']){
  test(platform+' keeps a contradictory '+mode+' receipt pending and creates just once',async t=>{
    const wb=platform==='weibo'
    const {calls}=page(t,platform,url=>{
      if(url.pathname.endsWith('/nav'))return {code:0,data:{isLogin:true,mid:123}}
      const good=wb?{code:'100000',data:{id:'42'}}:{code:0,data:{aid:'42'}}
      if(mode==='conflict')return {...good,success:false}
      if(mode==='guestWithId')return {...good,code:wb?'100001':-101}
      if(mode==='gateway')return {...good,code:503}
      if(mode==='partial')return Response.json(good,{headers:{'Content-Range':'bytes 0-30/320'}})
      if(mode==='backoff')return Response.json(good,{headers:{'Retry-After':'30'}})
      return good
    })
    if(wb)document.defaultView.history.replaceState(null,'','/article/v5/editor')
    if(mode==='lateResponse'){
      const execute=chrome.scripting.executeScript
      const timeout=AbortSignal.timeout.bind(AbortSignal)
      t.mock.method(AbortSignal,'timeout',ms=>{
        if(ms<=30000)return timeout(ms)
        const c=new AbortController()
        setImmediate(()=>c.abort())
        return c.signal
      })
      chrome.scripting.executeScript=async spec=>{
        const result=await execute(spec)
        if(spec.args[1]===(wb?'create':'save'))return new Promise(()=>{})
        return result
      }
    }
    const ids=[]
    await assert.rejects(columnDraft({...article,platform,html:'<p>正文</p>',images:[]},()=>{},id=>ids.push(id)),/核对草稿箱/)
    assert.equal(calls.filter(s=>/create$|addupdate$/.test(s)).length,1)
    assert.deepEqual(ids,[])
  })
}

test('Bilibili writes a column draft with headings, code and an uploaded image, without publishing',async t=>{
  let fields
  const {calls}=page(t,'bilibili',(url,body)=>{
    if(url.pathname.endsWith('/nav'))return {code:0,data:{isLogin:true,mid:123}}
    if(url.pathname.endsWith('/upcover'))return {code:0,data:{url:'//i0.hdslb.com/bfs/article/demo.png'}}
    if(url.pathname.endsWith('/addupdate')){fields=body;return {code:0,data:{aid:45}}}
    throw Error('unexpected')
  })
  const ids=[]
  const result=await columnDraft({...article,platform:'bilibili',cover:'first',excerpt:'图文介绍'},()=>{},async id=>ids.push(id))
  assert.deepEqual(ids,['45'])
  assert.equal(result.url,columnLink('bilibili','45'))
  assert.equal(result.coverPlacement,'firstImage')
  assert.equal(fields.get('title'),article.title)
  assert.equal(fields.get('summary'),'图文介绍')
  assert.equal(fields.get('content'),html.replace('first','https://i0.hdslb.com/bfs/article/demo.png'))
  assert.deepEqual(calls,['/x/web-interface/nav','/x/article/creative/article/upcover','/x/web-interface/nav',
    '/x/article/creative/draft/addupdate','/x/web-interface/nav'])
})

test('verification allows native captions but requires all text and images in order and never writes',async t=>{
  const {calls}=page(t,'weibo',()=>{throw Error('unexpected')})
  document.body.innerHTML='<input value="标题核对"><div contenteditable="true">标题 段落 加粗 <img src="https://wx3.sinaimg.cn/large/pic.jpg">数学公式 代码块 print(1)</div>'
  const request={...article,platform:'weibo',receiptId:'42',verifyOnly:true}
  assert.equal((await columnDraft(request,()=>{})).url,location.href)
  const read=()=>columnPage('weibo','read',article)
  document.querySelector('img').remove()
  assert.equal((await read()).matched,false)
  document.querySelector('div').innerHTML='段落 标题 加粗 <img src="https://wx3.sinaimg.cn/test.jpg"> print(1)'
  assert.equal((await read()).matched,false)
  for(const middle of ['<img src="https://example.org/icon.png">','<button><img src="https://wx3.sinaimg.cn/icon.png"></button>','<img src="blob:local">','&#xfffc;','']){
    document.querySelector('div').innerHTML='标题 段落 加粗 '+middle+' print(1) <img src="https://wx3.sinaimg.cn/large/photo.jpg">'
    assert.equal((await read()).matched,false,middle)
  }
  assert.deepEqual(calls,[])
})

test('Bilibili readback accepts split code but not missing or misplaced article images',async t=>{
  const {calls}=page(t,'bilibili',()=>{throw Error('unexpected')})
  document.body.innerHTML='<input value="标题核对"><div class="ProseMirror">标题 段落 加粗 <img src="https://i0.hdslb.com/bfs/article/demo.png"><code><span>print</span>(1)</code></div>'
  const read=()=>columnPage('bilibili','read',article)
  assert.equal((await read()).matched,true)
  document.querySelector('div').prepend(document.querySelector('img'))
  assert.equal((await read()).matched,false)
  assert.deepEqual(calls,[])
})

for(const platform of ['weibo','bilibili']){
  test(platform+' keeps merged cells and rejects unchanged text with a missing or shifted column on reopen',async t=>{
    const wb=platform==='weibo'
    const title=article.title
    let content
    const {calls}=page(t,platform,(_,body)=>{
      content=body.get('content')
      return wb?{code:'100000'}:{code:0,data:{aid:42}}
    })
    const url=wb?'https://wx3.sinaimg.cn/large/example.jpg':'https://i0.hdslb.com/bfs/article/demo.png'
    const html='<table><tr><th colspan="2">比较</th></tr><tr><td rowspan="2">指标</td><td>左<img src="first"></td></tr>'+
      '<tr><td>右</td></tr></table><p>末段</p>'
    const result=await columnPage(platform,'save',{uid:'1234',id:'42',title,html,images:[['first',{url,fileId:'example'}]]})
    assert.equal(result.error,undefined)
    document.body.innerHTML='<input value="'+title+'"><div class="ProseMirror">'+content+'</div>'
    const editor=document.querySelector('.ProseMirror')
    assert.equal(editor.querySelector('th').colSpan,2)
    assert.equal(editor.querySelector('td').rowSpan,2)
    const read=async()=> (await columnPage(platform,'read',{title,html})).matched
    assert.equal(await read(),true)
    editor.querySelector('td').rowSpan=1
    assert.equal(await read(),false)
    editor.querySelector('td').rowSpan=2
    const cells=editor.querySelectorAll('td')
    cells[0].append(cells[1].firstChild)
    assert.equal(await read(),false)
    assert.equal(calls.length,1)
  })

  test(platform+' needs an independent title and consistent repeated picture slots',async t=>{
    const {calls}=page(t,platform,()=>assert.fail('readback must not submit'))
    const src=platform==='weibo'?'https://wx3.sinaimg.cn/large/abc.jpg':'https://i0.hdslb.com/bfs/article/abc.png'
    const resized=platform==='weibo'?'https://wx1.sinaimg.cn/mw690/abc.jpg':src+'@1280w.webp'
    const request={title:'同名',html:'<h1>同名</h1><p>插图</p><img src="a"><p>对比</p><img src="a">'}
    const read=async()=> (await columnPage(platform,'read',request)).matched
    document.body.innerHTML='<input type="search" value="同名"><input id="title"><div class="ProseMirror">'+
      request.html.replace('src="a"','src="'+src+'"').replace('src="a"','src="'+resized+'"')+'</div>'
    assert.equal(await read(),false)
    const title=document.querySelector('#title')
    title.value=request.title
    title.style.display='none'
    assert.equal(await read(),false)
    title.style.display=''
    assert.equal(await read(),true)
    const image=document.querySelectorAll('img')[1]
    image.src=resized.replace('abc','other')
    assert.equal(await read(),false)
    image.src=resized
    Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:0}})
    assert.equal(await read(),false)
    assert.deepEqual(calls,[])
  })

  test(platform+' excludes hidden editors, toolbars, duplicate photos and changed native code indentation during readback',async t=>{
    const {calls}=page(t,platform,()=>assert.fail('unexpected request'))
    const address=location.href
    const src=platform==='weibo'?'https://wx3.sinaimg.cn/large/real.jpg':'https://i0.hdslb.com/bfs/article/real.png'
    const request={title:article.title,address,html:'<h2>开头</h2><p>插图</p><img src="a"><pre>if a:\n    run()</pre><p>末段</p>'}
    const read=async()=> (await columnPage(platform,'read',request)).matched
    const image='<img src="'+src+'">'
    const content='<h2>开头</h2><p>插图</p><figure>'+image+'<figcaption>图一</figcaption></figure>'+
      '<div class="code-toolbar"><pre><code>if <span>a:</span><br>    run()</code></pre><div class="toolbar">复制</div></div><p>末段</p>'
    document.body.innerHTML='<input value="标题核对"><div class="ProseMirror"></div>'
    const root=document.querySelector('div')
    root.innerHTML=content+'<button>'+image+'</button>'
    assert.equal(await read(),true)
    root.innerHTML=content.replace('if <span>a:</span><br>    run()','<div>if a:</div><div>    run()</div>')
    assert.equal(await read(),true)
    for(const bad of [content+image,content.replace('    run()','run()'),content.replace('<br>',''),
      content.replace('末段','<button>末段</button>'),content.replace('插图','<span role="status">插图</span>'),
      content.replace(image,'<span aria-hidden="true">'+image+'</span>')]){
      root.innerHTML=bad
      assert.equal(await read(),false)
    }
    root.innerHTML=content
    root.hidden=true
    assert.equal(await read(),false)
    root.hidden=false
    document.querySelector('input').hidden=true
    assert.equal(await read(),false)
    document.querySelector('input').hidden=false
    request.address=columnLink(platform,'900')
    assert.equal(await read(),false)
    assert.deepEqual(calls,[])
  })
}

test('missing login, invalid upload responses and editor link mismatches cannot become successful drafts',async t=>{
  const {calls}=page(t,'bilibili',url=>url.pathname.endsWith('nav')?{code:-101}:{code:0,data:{}})
  await assert.rejects(columnDraft({...article,platform:'bilibili'},()=>{}),/请登录哔哩哔哩/)
  assert.equal(calls.length,1)
  const result=await columnPage('bilibili','upload',{image:source})
  assert.match(result.error,/图片地址/)
  for(const platform of ['weibo','bilibili']){
    const url=columnLink(platform,'42')
    assert.throws(()=>columnId(platform,url+'&next=unrelated'))
    assert.throws(()=>columnId(platform,url.replace('https://','https://other.example/')))
    assert.throws(()=>columnId(platform,url.slice(0,-2)))
    assert.throws(()=>columnLink(platform,'undefined'))
  }
})
