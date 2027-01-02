import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {jjId,juejinWriter,logger} from './articleTargets.mjs'

for(const mode of ['cooldown','partial','commitError','putCRC','putNested','putPage','commitEntry'])test('Juejin / ImageX stops before saving on '+mode,async t=>{
  const log=logger()
  const site=juejinWriter(log)
  let commits=0
  const {deliver,pictures}=await browserWriter(t,{...site,api:request=>{
    const response=site.api(request)
    if(request.method==='PUT'){
      if(mode==='cooldown')return {...response,headers:{'Retry-After':'10'}}
      if(mode==='partial')return {...response,status:206}
      if(mode==='putCRC')return {json:{code:2000,data:{crc32:'00000000'}}}
      if(mode==='putNested')return {json:{code:2000,data:{errors:{server:'failed'}}}}
      if(mode==='putPage')return {type:'text/plain',text:'<html>login</html>'}
    }
    if(request.url.searchParams.get('Action')==='CommitImageUpload'){
      commits++
      if(mode==='commitError')response.json.ResponseMetadata={Error:{Code:'Failed'}}
      if(mode==='commitEntry')response.json.Result.Results[0].Success=false
    }
    return response
  }})
  const result=await deliver({platform:'juejin',title:'首图上传核对',images:[pictures[0]],markdown:'正文\n\n![首图](picture-0)'})
  assert.match(result.error||'',/稍后|不完整|未获确认/)
  assert.deepEqual(log.uploads,[0])
  assert.equal(commits,Number(mode.startsWith('commit')))
  assert.deepEqual(log.writes,[])
})

test('Juejin / an encoded stale object triggers a fresh link lookup, keeping the original cover and upload',async t=>{
  const log=logger()
  const site=juejinWriter(log)
  let reads=0
  const {deliver,pictures}=await browserWriter(t,{...site,api:request=>{
    const response=site.api(request)
    if(request.url.pathname.endsWith('/get_img_url')&&++reads===1)
      response.json.data.main_url='https://p3-xt.juejin.cn/cache%2Ftos-cn-i-73owjymdk6%2Fstale.png'
    return response
  }})
  const result=await deliver({platform:'juejin',title:'封面与首图',images:[pictures[0]],cover:pictures[0].marker,
    markdown:'正文\n\n![原图](picture-0)'})
  assert.equal(result.url,'https://juejin.cn/editor/drafts/'+jjId)
  assert.equal(reads,2)
  assert.deepEqual(log.uploads,[0])
  assert.equal(log.writes.length,1)
  assert.match(log.writes[0].mark_content,/73owjymdk6\/1/)
  assert.match(log.writes[0].cover_image,/73owjymdk6\/1/)
})

for(const [endpoint,problem,level='root'] of [
  ['/user/get',{errorCode:429,statusCode:503,errorMsg:'请重新登录'}],
  ['/gen_token',{errorMsg:'人机验证'}],
  ['/get_img_url',{errors:['unavailable']}],
  ['/article_draft/create',{statusCode:503}],
  ['/user/get',{ok:'false'},'nested'],
  ['/gen_token',{errors:{gateway:'unavailable'}},'nested'],
  ['/get_img_url',{success:false},'nested'],
  ['/article_draft/create',{error_code:429},'nested']
])test('Juejin / stale '+level+' response at '+endpoint+' cannot advance the writer',async t=>{
  const log=logger()
  const site=juejinWriter(log)
  let replies=0
  const {deliver,pictures,visits}=await browserWriter(t,{...site,api:request=>{
    const response=site.api(request)
    if(request.url.pathname.endsWith(endpoint)){
      replies++
      Object.assign(level==='nested'?response.json.data:response.json,problem)
    }
    return response
  }})
  const saving=endpoint==='/article_draft/create'
  const result=await deliver({platform:'juejin',title:'首次分发',images:[pictures[0]],markdown:'正文\n\n![配图](picture-0)'})
  assert.match(result.error||'',saving?/核对草稿箱/:/暂不可用|未收到有效回执/)
  assert.doesNotMatch(result.error,/请登录|unavailable/)
  assert.equal(replies,1)
  assert.deepEqual(log.uploads,saving||endpoint==='/get_img_url'?[0]:[])
  assert.equal(log.writes.length,Number(saving))
  assert.deepEqual(visits,[])
})

test('Juejin / two temporary aliases cannot replace a cover or another picture',async t=>{
  const log=logger()
  const site=juejinWriter(log)
  let links=0
  const {deliver,pictures}=await browserWriter(t,{...site,api:request=>{
    const response=site.api(request)
    if(request.url.pathname.endsWith('/get_img_url')&&++links<=2)
      response.json.data.main_url='https://p3-xt.juejin.cn/shared.png?sign='+links
    return response
  }})
  const result=await deliver({platform:'juejin',title:'封面与正文',cover:pictures[0].marker,images:pictures.slice(0,2),
    markdown:'正文\n\n![甲](picture-0)\n\n![乙](picture-1)'})
  assert.equal(result.url,'https://juejin.cn/editor/drafts/'+jjId)
  assert.equal(links,4)
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,1)
  assert.match(log.writes[0].cover_image,/73owjymdk6\/1~/)
  assert.match(log.writes[0].mark_content,/73owjymdk6\/1~[\s\S]*73owjymdk6\/2~/)
})

test('Juejin / a temporary JSON gateway failure is retried before the first upload only',async t=>{
  const log=logger()
  const site=juejinWriter(log)
  let checks=0
  const {deliver,pictures}=await browserWriter(t,{...site,api:request=>{
    const response=site.api(request)
    if(request.url.pathname.endsWith('/user/get')&&++checks===1){
      Object.assign(response.json,{status_code:'502',message:'请先登录',data:{user_id:'123'}})
    }
    return response
  }})
  const result=await deliver({platform:'juejin',title:'首次分发',images:[pictures[0]],markdown:'正文\n\n![配图](picture-0)'})
  assert.equal(result.url,'https://juejin.cn/editor/drafts/'+jjId)
  assert.equal(checks,3)
  assert.deepEqual(log.uploads,[0])
  assert.equal(log.writes.length,1)
})
