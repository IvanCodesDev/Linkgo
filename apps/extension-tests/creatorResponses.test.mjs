import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {identityStatus} from '../extension/accountStatus.js'
import {createJuejinDraft,juejinIssue} from '../extension/juejinDraft.js'
import {communityRequest} from '../extension/volcengineDraft.js'

const id='7718063042159003217'
for(const [name,patch,ok=false] of [
  ['clean',{},true],['empty',{error:{},errors:[],err_no:0},true],['error',{error:{code:'private'}}],
  ['errorMap',{errors:{service:'private'}}],['false',{success:false}],['falseFlag',{ok:'false'}],
  ['gateway',{statusCode:503}],['cooldown',{errorCode:429}],['accessDenied',{error_code:403}],
  ['code',{err_no:2001}],['errno',{errno:'11'}],['zero',{errorCode:0,ok:1,statusCode:200},true],
  ['body',{title:'请重新登录',mark_content:'安全验证',content:'访问受限',summary:'登录已过期'},true]
]){
  for(const platform of ['volcengine','juejin']){
    test(platform+' / account dialog and writer check the same profile on '+name,async()=>{
      const result={err_no:0,data:{user_id:id,...patch}}
      assert.equal(identityStatus(platform,result,true)==='in',ok)
      if(platform==='juejin'){
        assert.equal(!juejinIssue(result),ok)
      }else{
        const reply=await readVolc('/api/fe/v1/user',result)
        assert.equal(reply.result?.data?.user_id===id,ok)
        assert.doesNotMatch(JSON.stringify(reply),/private/)
      }
    })
  }
  test('Juejin / avoid advancing on a conflicting create reply with ID on '+name,async t=>{
    let calls=0
    t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({err_no:0,data:{draft_id:id,...patch}})})
    const reply=await createJuejinDraft('{}')
    assert.equal(calls,1)
    assert.equal(reply.id===id,ok)
    assert.ok(!reply.useEditor&&!reply.rejected)
    assert.doesNotMatch(JSON.stringify(reply),/private/)
  })
  for(const [name2,path,data] of [
    ['token','/api/fe/v1/image/get-token',{access_key_id:'a',secret_access_key:'private',session_token:'s',...patch}],
    ['link','/api/fe/v1/image/get-url',{main_url:'https://cdn.example/1.png',...patch}],
    ['save','/proxy_tech_api/v1/draft/publish',{article_info:{draft_id:id,...patch}}],
    ['read','/proxy_tech_api/v1/draft/get',{draft_id:id,user_id:'123',...patch}]
  ])test('Volcengine / do not trust old '+name2+' data on '+name,async()=>{
    const reply=await readVolc(path,{err_no:0,data})
    assert.equal(!!reply.result?.data,ok)
    if(!ok){
      if(name2==='save')assert.equal(reply.uncertain,true)
      assert.doesNotMatch(JSON.stringify(reply),/private/)
    }
  })
}
async function readVolc(path,body){
  const env={location:new URL('https://developer.volcengine.com/articles/draft'),AbortSignal,fetch:async()=>Response.json(body)}
  return runInNewContext('('+communityRequest.toString()+')',env)(path,path.startsWith('/proxy')?{}:null)
}
