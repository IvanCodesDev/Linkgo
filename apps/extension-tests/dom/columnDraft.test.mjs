import test from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {columnPage,columnDraft} from '../../extension/columnDraft.js'
import {columnLink,columnId} from '../../extension/columnLinks.mjs'
import {openLinkedDraft} from '../../extension/openLinkedDraft.js'

function page(t,platform,handler){
  const dom=new JSDOM('<script>var options={config:JSON.parse(\'{"uid":"1234"}\')}</script><body></body>',{url:columnLink(platform,'42')})
  t.after(()=>dom.window.close())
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
    return new Response(typeof response==='string'?response:JSON.stringify(response))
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
const html='<h2>标题</h2><p>段落<strong>加粗</strong></p><p><img src="first"></p><pre><code>print(1)</code></pre>'
const article={taskId:'demo',title:'标题核对',html,images:[{source,marker:'first'}]}

test('Weibo uploads once, keeps large IDs intact, stores the checkpoint before saving and opens only on request',async t=>{
  const id='5633333333333333333'
  let checkpoint,fields
  const {calls,tabs}=page(t,'weibo',(url,body)=>{
    if(url.host==='picupload.weibo.com')return {data:{pics:{pic_1:{pid:'testphoto123'}}}}
    if(url.pathname.endsWith('/create'))return '{"code":100000,"data":{"id":'+id+'}}'
    if(url.pathname.endsWith('/save')&&checkpoint===id){fields=body;return {code:'100000'}}
    throw Error('unexpected request')
  })
  const saved=await columnDraft({...article,platform:'weibo',cover:'first'},()=>{},async value=>{checkpoint=value})
  assert.equal(saved.url,columnLink('weibo',id))
  assert.equal(saved.coverPlacement,'native')
  assert.deepEqual(calls,['/interface/pic_upload.php','/article/v5/aj/editor/draft/create','/article/v5/aj/editor/draft/save'])
  assert.equal(fields.get('id'),id)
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

test('Bilibili writes a column draft with headings, code and an uploaded image, without publishing',async t=>{
  let fields
  const {calls}=page(t,'bilibili',(url,body)=>{
    if(url.pathname.endsWith('/nav'))return {code:0,data:{isLogin:true,mid:123}}
    if(url.pathname.endsWith('/upcover'))return {code:0,data:{url:'//i0.hdslb.com/bfs/article/demo.png'}}
    if(url.pathname.endsWith('/addupdate')){fields=body;return {code:0,data:{aid:45}}}
    throw Error('unexpected')
  })
  const ids=[]
  const result=await columnDraft({...article,platform:'bilibili',cover:'first'},()=>{},async id=>ids.push(id))
  assert.deepEqual(ids,['45'])
  assert.equal(result.url,columnLink('bilibili','45'))
  assert.equal(result.coverPlacement,'firstImage')
  assert.equal(fields.get('title'),article.title)
  assert.equal(fields.get('content'),html.replace('first','https://i0.hdslb.com/bfs/article/demo.png'))
  assert.equal(calls.at(-1),'/x/article/creative/draft/addupdate')
  assert.equal(calls.length,4)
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
