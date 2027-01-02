import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {techSites} from '../../extension/techSites.mjs'
import {browserWriter} from './browserHarness.mjs'
import {technicalPost,title,excerpt,order,longOrder,resumedUploads,checkLongContent,uploadNumber} from './technicalPost.mjs'

const id='1287442'
const bucket='sandbox.oss-cn-hangzhou.aliyuncs.com'
async function setup(t,platform,opts){
  const site=techSites[platform]
  const cn=platform==='cnblogs',ms=platform==='modelscope'
  const cdn=cn?'img2024.cnblogs.com':ms?'resources.modelscope.cn':'ai-studio-static-online.cdn.bcebos.com'
  const cors={'Access-Control-Allow-Origin':site.origin,'Access-Control-Allow-Credentials':'true',
    'Access-Control-Allow-Headers':'content-type,x-oss-meta-author','Access-Control-Allow-Methods':'GET, POST, PUT, OPTIONS'}
  const json=data=>({headers:cors,json:cn?data:ms?{Code:200,Success:true,Data:data}:{errorCode:0,result:data}})
  const requests=[],uploads=[],writes=[],reads=[]
  const apiHosts=ms?[bucket]:cn?['upload.cnblogs.com']:[]
  const save=cn?'/api/posts':ms?'/api/v1/articles':'/llm/blogs/draft/save'
  const read=cn?'/api/posts/':ms?'/api/v1/articles/console/':'/llm/blogs/draft/'
  const files=new Map()
  const path=n=>'https://'+cdn+'/image-'+(opts.duplicate&&n===1?0:n)+'.png'
  const client=await browserWriter(t,{origin:site.origin,apiHosts,pages:url=>{
    if(url.pathname!==site.home)return
    return '<main>技术创作</main><script>document.cookie="XSRF-TOKEN=local;path=/";document.cookie="csrf_token=local;path=/"</script>'
  },api:async req=>{
    const {url,method,body}=req
    const p=url.pathname
    if(method==='OPTIONS')return {headers:cors}
    requests.push(method+' '+p)
    if(p===site.account){
      assert.equal(method,'GET')
      if(opts.staleProfile)return json({Id:100,id:100,blogId:100,ok:'false',errors:{identity:'private'}})
      return json(cn?{blogId:100,postType:1,isMarkdown:true,postBody:''}:ms?{Id:100}:{id:100})
    }
    if(p==='/llm/blogs/user/permission')return json({userCreateBlog:true})
    if(p==='/api/v1/rm/uploadUrl'){
      assert.ok(ms)
      const slot=opts.repeat?0:uploads.length
      return json({UploadUrl:'https://'+bucket+'/upload/'+slot+'?signature=local-'+requests.length})
    }
    if(method==='PUT'){
      assert.equal(url.hostname,bucket)
      assert.equal(req.headers['x-csrf-token'],undefined)
      assert.equal(req.headers.cookie,undefined)
      const n=body.readUInt32BE(16)-128
      uploads.push(n)
      if(opts.interrupted&&n===9)return {status:503,headers:cors}
      if(opts.storageError&&n===1)return {status:200,headers:cors,...opts.storageError}
      files.set(url.origin+p,n)
      return {status:200,headers:cors}
    }
    if(p==='/api/v1/rm/downloadUrl'){
      const file=JSON.parse(body).FileUrl
      assert.ok(files.has(file))
      if(opts.staleImage&&files.get(file)===1)return json({DownloadUrl:path(1),error_code:503})
      return json({DownloadUrl:path(files.get(file))+'?signature=local-only'})
    }
    if(p==='/llm/storage/upload/image'||p==='/v2/images/cors-upload'){
      const n=uploadNumber(req)
      uploads.push(n)
      if(opts.staleImage&&n===1)return json({url:path(1),error_code:503})
      if(opts.interrupted&&n===9)return {status:503,headers:cors}
      return json(cn?{success:true,url:path(n)}:{url:path(n)})
    }
    if(p===save){
      assert.equal(method,'POST')
      const post=ms?Object.fromEntries(await new Response(body,{headers:{'content-type':req.headers['content-type']}}).formData()):JSON.parse(body)
      writes.push(post)
      if(opts.staleId)return json({id,Id:id,blogId:id,errors:{write:'private'}})
      return json(cn?{id}:ms?{Id:id}:{blogId:id})
    }
    assert.equal(method,'GET')
    assert.equal(p,read+id)
    reads.push(id)
    const f=writes[0]
    let data=f.postBody??f.ContentDraft??f.content
    if(opts.swap)data=data.replace(/image-([01])\.png/g,(_,i)=>'image-'+(1-Number(i))+'.png')
    if(cn)return json({id,title:f.title,postBody:data,isDraft:true,isPublished:false,isMarkdown:true,description:f.description})
    if(ms)return json({Articles:[{Id:id,Title:f.Title,ContentDraft:data,ImageUrl:f.ImageUrl,Desc:f.Description}]})
    return json({blogId:id,title:f.title,content:data,coverUrl:f.coverUrl})
  }})
  const article=technicalPost(client,platform,opts.long)
  async function deliver(fields={}){
    const result=await client.deliver({...article,attempt:randomUUID(),...fields},40000)
    client.assertHealthy()
    return result
  }
  function confirm(result){
    assert.equal(result.url,site.origin+site.editor+id,JSON.stringify({result,requests,visits:client.visits}))
    assert.equal(writes.length,1)
    const f=writes[0]
    assert.equal(f.title??f.Title,title)
    if(cn||ms)assert.equal(f.description??f.Description,excerpt)
    if(cn){
      assert.equal(f.isPublished,false)
      assert.equal(f.isDraft,true)
    }else assert.equal(f.ImageUrl??f.coverUrl,path(0))
    const body=f.postBody??f.ContentDraft??f.content
    assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),opts.long?longOrder:order)
    if(opts.long)checkLongContent(body)
    assert.match(body,/步骤.*首图.*校对.*if saved:.*check\(\).*参考资料.*结束段落/s)
    assert.doesNotMatch(body,/linkgoasset|data:image|signature=|blob:/)
    if(ms){
      const types=[]
      const visit=value=>{if(Array.isArray(value)){types.push(value[0]);value.slice(2).forEach(visit)}}
      visit(JSON.parse(body))
      for(const key of ['table','h2','h3','img','a'])assert.ok(types.includes(key),key)
    }else{
      assert.ok(body.includes('if saved:\n    check()'))
      assert.ok(body.includes('| --- | --- |'))
    }
    assert.ok(reads.length)
    assert.ok(requests.every(row=>!row.includes('/publish')))
  }
  return {client,deliver,uploads,writes,reads,requests,confirm}
}

for(const platform of Object.keys(techSites)){
  test(platform+' / mismatched attachments never start uploads and matching text is not a picture',async t=>{
    const {client,deliver,uploads,writes}=await setup(t,platform,{})
    const {images,html,markdown}=technicalPost(client,platform)
    const [a,b,c]=images
    const before=client.visits.slice()
    for(const patch of [
      {images:[a,b]},
      {images:[a,b,c,c]},
      {html:html.replace(b.marker,c.marker)},
      {html:html.replace('<img alt="" src="'+c.marker+'">',c.marker),markdown:markdown.replace('![]('+c.marker+')',c.marker)}
    ]){
      const result=await deliver(patch)
      assert.match(result.error||'',/图片|配图/,JSON.stringify(result))
      assert.deepEqual(client.visits,before)
      assert.deepEqual(uploads,[])
      assert.equal(writes.length,0)
    }
    const lead='普通文本 '+a.marker
    const result=await deliver({html:'<p>'+lead+'</p>'+html,markdown:platform==='modelscope'?'':lead+'\n\n'+markdown})
    assert.ok(result.url,JSON.stringify(result))
    assert.deepEqual(uploads,[0,1,2])
    assert.equal(writes.length,1)
    const f=writes[0],body=f.postBody??f.ContentDraft??f.content
    assert.ok(body.includes(lead))
    assert.deepEqual([...body.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),order)
  })
  test(platform+' / reject stale profile and stale image without replaying completed uploads',async t=>{
    const opts={staleProfile:true,staleImage:true}
    const {client,deliver,uploads,writes,confirm}=await setup(t,platform,opts)
    const profile=await deliver()
    assert.ok(profile.error&&!profile.url,JSON.stringify(profile))
    assert.doesNotMatch(profile.error,/private/)
    assert.deepEqual(uploads,[])
    opts.staleProfile=false
    const second=await deliver()
    assert.match(second.error||'',/第 2\/3 张图片上传失败/,JSON.stringify(second))
    assert.deepEqual(uploads,[0,1])
    assert.equal(writes.length,0)
    await client.restart()
    opts.staleImage=false
    confirm(await deliver())
    assert.deepEqual(uploads,[0,1,1,2])
  })
  test(platform+' / a stale draft ID with an error map is never treated as saved',async t=>{
    const {deliver,writes,reads}=await setup(t,platform,{staleId:true})
    const result=await deliver()
    assert.match(result.error||'',/核对草稿箱/,JSON.stringify(result))
    assert.doesNotMatch(result.error,/private/)
    assert.equal(writes.length,1)
    assert.deepEqual(reads,[])
  })
  test(platform+' / long manuscript interrupted at picture ten resumes after restarting Chromium',async t=>{
    const opts={long:true,interrupted:true}
    const {client,deliver,uploads,writes,confirm}=await setup(t,platform,opts)
    const failure=await deliver()
    assert.match(failure.error||'',/10\/12/,JSON.stringify(failure))
    assert.deepEqual(uploads,resumedUploads.slice(0,10))
    assert.equal(writes.length,0)
    await client.restart()
    opts.interrupted=false
    confirm(await deliver())
    assert.deepEqual(uploads,resumedUploads)
  })
  test(platform+' / rejects an image alias and reuses only the confirmed upload after restart',async t=>{
    const opts={duplicate:true}
    const {client,deliver,uploads,writes,confirm}=await setup(t,platform,opts)
    const failure=await deliver()
    assert.match(failure.error||'',/地址重复/,JSON.stringify(failure))
    assert.deepEqual(uploads,[0,1])
    assert.equal(writes.length,0)
    await client.restart()
    opts.duplicate=false
    confirm(await deliver())
    assert.deepEqual(uploads,[0,1,1,2])
  })
  test(platform+' / changed photo positions cannot confirm a saved draft, readback needs no source',async t=>{
    const opts={swap:true}
    const {client,deliver,uploads,writes,confirm,reads}=await setup(t,platform,opts)
    const failure=await deliver()
    assert.ok(failure.error&&!failure.url,JSON.stringify(failure))
    assert.equal(writes.length,1)
    const count=reads.length
    assert.ok(count)
    await client.restart()
    opts.swap=false
    confirm(await deliver({verifyOnly:true,images:[],markdown:'',html:'',cover:undefined}))
    assert.ok(reads.length>count)
    assert.deepEqual(uploads,[0,1,2])
  })
}

for(const [type,text] of [
  ['application/xml','<Error><Code>Denied</Code></Error>'],['text/plain','<html>login</html>'],
  ['application/octet-stream','AccessDenied'],['application/json','{"data":{"errors":{"upload":"failed"}}}']
])test('modelscope / a 200 '+type+' object error is not cached or linked and a retry resumes at that file',async t=>{
  const opts={storageError:{type,text}}
  const {deliver,uploads,writes,confirm,requests,client}=await setup(t,'modelscope',opts)
  const first=await deliver()
  assert.match(first.error||'',/第 2\/3 张图片上传失败/)
  assert.deepEqual(uploads,[0,1])
  assert.equal(writes.length,0)
  assert.equal(requests.filter(row=>row.endsWith('/downloadUrl')).length,1)
  opts.storageError=false
  await client.restart()
  confirm(await deliver())
  assert.deepEqual(uploads,[0,1,1,2])
})

test('modelscope / a changed signature on a reserved upload URL cannot overwrite a different picture',async t=>{
  const opts={repeat:true}
  const {client,deliver,uploads,writes,confirm}=await setup(t,'modelscope',opts)
  for(let i=0;i<2;i++){
    const result=await deliver()
    assert.match(result.error||'',/上传地址重复/,JSON.stringify(result))
    assert.deepEqual(uploads,[0])
    assert.equal(writes.length,0)
    await client.restart()
  }
  opts.repeat=false
  confirm(await deliver())
  assert.deepEqual(uploads,[0,1,2])
})
