import test from 'node:test'
import assert from 'node:assert/strict'
import {imageXConflicts,imageXLink,uploadImageX} from '../extension/imageX.js'

for(const [platform,serviceId] of [['掘金','73owjymdk6'],['火山引擎','tlddhu82om']]){
  for(const [stage,kind,ok=false] of [
    ['grant','error'],['grant','nested'],['grant','redirect'],['grant','wrongStatus'],['grant','badSlot'],['grant','emptyError',true],
    ['put','empty',true],['put','zero',true],['put','structured',true],['put','xml'],['put','html'],
    ['put','error'],['put','nested'],['put','redirect'],['put','wrongStatus'],['put','crc'],['put','size'],
    ['put','crcDecimal',true],['put','digestHeader'],['put','double'],['put','login'],['put','rateLimit'],
    ['commit','error'],['commit','nested'],['commit','redirect'],['commit','wrongStatus'],['commit','entry'],
    ['commit','metadata',true],['commit','false'],['commit','status'],['commit','badError'],['commit','rateLimit']
  ])test(platform+' / ImageX '+stage+' '+kind,async t=>{
    const Uri='tos-cn-i-'+serviceId+'/test.png'
    const reserved=new Set(),requests=[]
    t.mock.method(globalThis,'setTimeout',fn=>queueMicrotask(fn))
    t.mock.method(globalThis,'fetch',async (address,init)=>{
      const step=init.method==='PUT'?'put':init.method==='GET'?'grant':'commit'
      assert.equal(init.redirect,'error')
      assert.equal(init.credentials,'omit')
      requests.push(step)
      const value=step==='grant'?{Result:{UploadAddress:{SessionKey:'local',UploadHosts:['up.bytedtos.com'],StoreInfos:[{StoreUri:Uri,Auth:'local'}]}}}:
        step==='commit'?{Result:{Results:[{Uri,UriStatus:2000}]}}:{}
      if(step!==stage)return Response.json(value)
      if(kind==='empty')return new Response()
      if(kind==='zero')return Response.json({code:0,errors:[]})
      if(kind==='structured')return Response.json({code:2000,data:{crc32:init.headers['Content-CRC32'],size:3}})
      if(kind==='xml')return new Response('<Error><Code>AccessDenied</Code></Error>')
      if(kind==='html')return new Response('<html>请登录</html>')
      if(kind==='badSlot')value.Result.UploadAddress.StoreInfos[0].Error='invalid'
      if(kind==='emptyError')value.ResponseMetadata={Error:{}}
      if(kind==='digestHeader')return new Response(null,{headers:{'Content-CRC32':'00000000'}})
      if(kind==='double')return Response.json({data:{code:2000,errors:{id:'private'}}})
      if(kind==='login')return new Response('{"message":"Access denied"}',{headers:{'Content-Type':'text/plain'}})
      if(kind==='rateLimit')value.ResponseMetadata={Error:{Code:'Throttling.Request'}}
      if(kind==='crcDecimal')value.data={crc32:891568578,size:'3'}
      if(kind==='false')value.Result.Results[0].Success='false'
      if(kind==='status')value.Result.statusCode=502
      if(kind==='badError')value.ResponseMetadata={Errors:['private']}
      if(kind==='error')value.errors={service:'private'}
      if(kind==='nested')(value.Result??={}).success=false
      if(kind==='entry')value.Result.Results[0].Error={Code:'Denied'}
      if(kind==='metadata')value.ResponseMetadata={Error:{}}
      if(kind==='wrongStatus')value.code=403
      if(kind==='crc')value.data={crc32:'00000000',size:3}
      if(kind==='size')value.data={crc32:init.headers['Content-CRC32'],size:2}
      const result=Response.json(value)
      if(kind==='redirect')Object.defineProperty(result,'redirected',{value:true})
      return result
    })
    const promise=uploadImageX(new Blob(['abc'],{type:'image/png'}),{platform,serviceId,reserved,session:{},
      getClient:async()=>({sign:async url=>({url,headers:{}})}),refreshing(){}})
    if(ok)assert.equal(await promise,Uri)
    else await assert.rejects(promise,err=>!err.message.includes('private')&&(kind!=='rateLimit'||/稍后/.test(err.message)))
    assert.deepEqual([...reserved],ok?[Uri]:[])
    if(!ok){
      assert.equal(requests.filter(s=>s==='put').length,Number(stage!=='grant'))
      assert.equal(requests.includes('commit'),stage==='commit')
      assert.equal(requests.includes('put'),stage!=='grant')
    }
  })
}

for(const [platform,key,root] of [
  ['掘金','tos-cn-i-73owjymdk6','https://p0-xt.juejin.cn/'],
  ['火山引擎','tos-cn-i-tlddhu82om','https://p3-volc-community-sign.byteimg.com/']
]){
  test(platform+' / exclude login pages, placeholders and another object disguised as a CDN alias',()=>{
    const uri=key+'/a.png'
    for(const path of ['cache/'+key+'/b.png','%74os-cn-i-foo/b.png','cache%2F'+key+'%2Fwrong',
      'preview/%6coading.png','placeholder.png~resize','login?next=photo','account/signin.html','error/403.html']){
      assert.equal(imageXLink({main_url:root+path},uri),undefined,path)
      assert.equal(imageXLink({main_url:root+path,backup_url:root+'alias.jpg'},uri),root+'alias.jpg')
    }
    assert.equal(imageXLink({main_url:root+'alias.png',backup_url:root+uri},uri),root+uri)
    assert.equal(imageXLink({main_url:root+uri+'~tplv-sign.image?sign=a'},uri),root+uri+'~tplv-sign.image?sign=a')
  })

  test(platform+' / new signatures do not hide duplicate aliases and query-based IDs stay distinct',()=>{
    const resolved=new Map([['a',root+'shared.png?x-orig-signature=old&x-orig-expires=1800000200&id=1'],
      ['b',{link:root+'shared.png?id=1&X-Orig-Expires=1800000300&X-Orig-Signature=new'}],
      ['c',root+'shared.png?x-orig-signature=new&id=2'],['d',root+'other.png?sign=a']])
    assert.deepEqual([...imageXConflicts(resolved)].sort(),['a','b'])
  })
}
