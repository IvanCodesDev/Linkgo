import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'
import {setTimeout as delay} from 'node:timers/promises'

const origin='https://developer.aliyun.com'
const entry='/article/new'
const article={platform:'aliyun',taskId:'ali-original',title:'异步加载的写作页',excerpt:'一段简介',markdown:'## 图文\n\n![图一](picture-0)\n\n~~~js\nconst test = 123\n~~~\n\n![图二](picture-1)'}
const expected=article.markdown.replace(/picture-(\d+)/g,origin+'/image-$1.png')
const ok=data=>({json:{success:true,code:0,data}})
async function start(t,fault){
  const saved=[],uploads=[],requests=[]
  let checks=0,hints=0
  const client=await browserWriter(t,{origin,options:{reload:fault==='reload'},pages:url=>{
    if(url.pathname!==entry)return
    return '<main>文章编辑器</main><script>setTimeout(()=>{window.GLOBAL_CONFIG={csrf_key:"form",csrf_val:"test"}},450);'+
      'const original=window.fetch;window.fetch=function(url,init){'+
      'if(options.reload&&!localStorage.reloaded&&typeof init?.body==="string"&&init.body.includes("picture-1.png")){localStorage.reloaded="1";setTimeout(()=>location.reload(),40)}'+
      'if(String(url).includes("/articleDraft/putDraft"))'+
      'console.log("writer:"+JSON.stringify({submit:true}));return original.call(this,url,init)}</script>'
  },api:async({url,method,headers,body})=>{
    requests.push(method+' '+url.pathname)
    if(url.pathname==='/developer/api/my/user/getUser'){
      checks++
      assert.equal(method,'GET')
      if(fault==='gateway'&&checks===2)return {status:502}
      if(fault==='serviceUnavailable'&&checks===2)return {json:{code:503,success:true,data:{uccId:'author-one'}}}
      if(fault==='partialIdentity')return {...ok({uccId:'author-one'}),status:206}
      if(fault==='rateLimit')return {status:503,headers:{'Retry-After':'30'}}
      if(fault==='login')return {status:401}
      if(fault==='uid')return {text:'{"success":true,"data":{"uccId":'+(checks===1?'9007199254740992':'9007199254740993')+'}}'}
      return ok({uccId:'author-one'})
    }
    if(url.pathname.startsWith('/test-upload/')){
      assert.equal(method,'PUT')
      assert.equal(headers['content-type'],'image/png')
      const index=body.readUInt32BE(16)-128
      if(!fault.startsWith('repeat'))assert.equal(url.pathname,'/test-upload/'+index)
      uploads.push(index)
      if(index===1&&uploads.length===2){
        if(fault==='ossLogin')return {type:'text/plain',text:'<html>login</html>'}
        if(fault==='ossNested')return {json:{data:{success:false}}}
        if(fault==='ossXML')return {type:'application/xml',text:'<Error><Code>Denied</Code></Error>'}
      }
      return {status:200}
    }
    assert.equal(url.searchParams.get('form'),'test')
    assert.equal(method,'POST')
    const input=JSON.parse(body)
    if(url.pathname==='/developer/api/image/getImageUploadUrl'){
      hints++
      const index=Number(input.imageName.match(/^picture-(\d+)\.png$/)?.[1])
      assert.ok(index===0||index===1)
      if(hints===2&&fault==='repeatAfterRestart')return {status:403}
      if(hints===2&&fault==='upload')return {disconnect:true}
      if(hints===2&&fault==='reload')await delay(1100)
      const stale=index===1&&(hints===2||fault==='repeatAlways')
      const duplicate=stale&&fault==='repeatUpload'||hints===3&&fault==='repeatAfterRestart'
      const target=duplicate?'0?Signature=changed':index
      const image=stale&&['repeatLink','repeatAlways'].includes(fault)?0:index
      return ok({uploadUrl:origin+'/test-upload/'+target,imageUrl:origin+'/image-'+image+'.png',
        header:{'content-type':'image/png','x-oss-meta-author':'test'}})
    }
    assert.equal(url.pathname,'/developer/api/articleDraft/putDraft')
    saved.push(input)
    if(fault==='nestedSave')return ok({aid:807,errors:{server:'failed'}})
    if(fault==='lost')return {partial:true}
    if(fault==='socket')return {disconnect:true}
    if(fault==='redirect')return {status:307,headers:{Location:url.pathname+url.search}}
    if(fault==='aid')return {text:'{"success":true,"data":{"aid":9007199254740993}}'}
    if(fault==='partialReceipt')return {...ok({aid:807}),status:206}
    if(fault==='truncated')return ok({aid:807,content:input.content.slice(0,8),title:input.title})
    if(fault==='mixed')return {json:{code:503,success:false,message:'请重新登录',data:{aid:'9007199254740993'}}}
    return ok({aid:807,title:input.title,content:input.content,abstractContent:input.abstractContent})
  }})
  return {...client,run:()=>client.deliver({...article,images:client.pictures.slice(0,2)}),saved,uploads,requests}
}

for(const mode of ['upload','reload','gateway','aid','serviceUnavailable'])test('Aliyun / packaged extension keeps the two original images and draft ID on '+mode,async t=>{
  const {saved,uploads,requests,visits,run}=await start(t,mode)
  const result=await run()
  assert.equal(result.url,origin+entry+'?edit='+(mode==='aid'?'9007199254740993':'807'),JSON.stringify({result,requests}))
  assert.deepEqual(uploads,[0,1])
  assert.equal(saved.length,1)
  assert.equal(saved[0].aid,null)
  assert.equal(saved[0].content,expected)
  assert.equal(saved[0].abstractContent,article.excerpt)
  if(['reload','gateway','serviceUnavailable'].includes(mode))assert.ok(visits.length>=2)
})
test('Aliyun / a new signature on the previous write location cannot overwrite a photo after restart',async t=>{
  const {saved,uploads,requests,run,restart}=await start(t,'repeatAfterRestart')
  assert.match((await run()).error||'',/403/)
  assert.deepEqual(uploads,[0])
  assert.equal(saved.length,0)
  await restart()
  assert.equal((await run()).url,origin+entry+'?edit=807')
  assert.equal(requests.filter(action=>action==='PUT /test-upload/0').length,1)
  assert.equal(requests.filter(action=>action.endsWith('/getImageUploadUrl')).length,4)
  assert.deepEqual(uploads,[0,1])
  assert.equal(saved.length,1)
  assert.equal(saved[0].content,expected)
})
test('Aliyun / repeated positions using the same bytes share a single upload',async t=>{
  const {deliver,pictures,saved,uploads}=await start(t,'reused')
  const result=await deliver({...article,images:[pictures[0],{...pictures[1],source:pictures[0].source}]})
  assert.equal(result.url,origin+entry+'?edit=807',JSON.stringify(result))
  assert.deepEqual(uploads,[0])
  assert.equal(saved[0].content,expected.replace('image-1.png','image-0.png'))
})
for(const mode of ['repeatLink','repeatUpload','repeatAlways'])test('Aliyun / protects the first photo before PUT on '+mode,async t=>{
  const {saved,uploads,requests,run}=await start(t,mode)
  const result=await run()
  const repeat=mode==='repeatAlways'
  assert.deepEqual(uploads,repeat?[0]:[0,1])
  assert.equal(requests.filter(action=>action==='PUT /test-upload/0').length,1)
  assert.equal(requests.filter(action=>action.endsWith('/getImageUploadUrl')).length,repeat?4:3)
  if(repeat){
    assert.match(result.error||'',/第 2\/2 张图片.*重复/)
    assert.equal(saved.length,0)
  }else{
    assert.equal(saved.length,1)
    assert.equal(saved[0].content,expected)
    assert.equal(result.url,origin+entry+'?edit=807')
  }
})
for(const mode of ['uid','rateLimit','login','partialIdentity'])test('Aliyun / packaged extension stops before saving on '+mode,async t=>{
  const {saved,requests,run}=await start(t,mode)
  const result=await run()
  assert.equal(saved.length,0)
  assert.match(result.error||'',mode==='uid'?/切换/:mode==='login'?/请登录/:/503|稍后/)
  if(mode!=='uid')assert.equal(requests.length,1)
})
for(const mode of ['ossLogin','ossNested','ossXML'])test('Aliyun / unconfirmed image stays out of cache across restart on '+mode,async t=>{
  const {saved,run,uploads,restart}=await start(t,mode)
  const result=await run()
  assert.match(result.error||'',/未确认图片上传/)
  assert.deepEqual(uploads,[0,1])
  assert.equal(saved.length,0)
  await restart()
  assert.equal((await run()).url,origin+entry+'?edit=807')
  assert.deepEqual(uploads,[0,1,1])
  assert.equal(saved.length,1)
  assert.equal(saved[0].content,expected)
})
for(const mode of ['lost','truncated','redirect','socket','partialReceipt','mixed','nestedSave'])test('Aliyun / packaged extension never repeats an unconfirmed save on '+mode,async t=>{
  const {saved,run,uploads,requests,visits,events}=await start(t,mode)
  let attempts
  for(let i=0;i<2;i++){
    const result=await run()
    assert.match(result.error||'',/核对.*草稿箱/)
    if(mode==='mixed')assert.match(result.error,/保存结果不一致（草稿编号 9007199254740993）/)
    assert.ok(!result.url)
    assert.equal(events.filter(e=>e.submit).length,1)
    // An abrupt close before any HTTP headers can trigger an automatic
    // transport retry on a reused socket, even with a single JS call.
    // Distinguish it from submitting the job again in a new tab.
    if(mode==='socket'&&!i){
      assert.ok(saved.length>0)
      attempts=requests.length
      t.diagnostic('Premature socket close: 1 fetch, '+saved.length+' wire request(s)')
    }
    if(mode==='socket')assert.equal(requests.length,attempts)
    else assert.equal(saved.length,1,JSON.stringify({i,result,requests,visits,events}))
    assert.deepEqual(uploads,[0,1])
  }
})
