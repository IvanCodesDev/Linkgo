import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {techSites} from '../extension/techSites.mjs'
import {techAccount,readTechAccount} from '../extension/techAccount.js'
import {techRequest} from '../extension/techRequest.js'
import {aliyunEditorRequest} from '../extension/aliyunDraft.js'
import {identityStatus} from '../extension/accountStatus.js'

for(const [platform,site] of Object.entries(techSites)){
  for(const action of ['profile','save','read','image',...(platform==='aistudio'?['permission']:[])]){
    for(const [caseName,patch,ok=false] of [
      ['valid',{},true],['empty',{errors:[],error:{},errno:0},true],['errorMap',{errors:{request:'private'}}],
      ['failed',{ok:'false'}],['notSuccessful',{success:0}],['errorCode',{error_code:'503'}],
      ['gateway',{status_code:'502'}],['retry',{err_no:429}],['redirect',{}]
    ])test(platform+' / '+action+' response / '+caseName,async()=>{
      const model=platform==='modelscope'
      const paddle=platform==='aistudio'
      const article={id:'42',Id:'42',blogId:'42',title:'文章',Title:'文章',content:'正文',ContentDraft:'正文',
        postBody:'正文',isDraft:true,isMarkdown:true,body:'正文'}
      const fields=action==='profile'?{Id:'42',id:'42',blogId:'42'}:action==='image'?{url:'https://img.example/photo.png',
        UploadUrl:'https://mock.oss-cn-hangzhou.aliyuncs.com/upload/1'}:action==='permission'?{userCreateBlog:true}:article
      const records={...fields,...patch}
      const body=model?{Code:200,Success:true,Data:action==='read'?{Articles:[records]}:action==='profile'?{User:records}:records}:
        paddle?{errorCode:0,result:records}:records
      let calls=0
      const view={location:new URL(site.origin),document:{cookie:''},URL,FormData,File,Blob,AbortSignal,crypto,TextEncoder,atob,
        createImageBitmap:async()=>({width:10,height:10,close(){}}),fetch:async path=>{
          calls++
          if(model&&action==='image'&&calls>1)return calls===2?new Response(null,{status:204}):
            Response.json({Code:200,Success:true,Data:{DownloadUrl:'https://img.example/photo.png'}})
          const response=Response.json(body)
          if(caseName==='redirect')Object.defineProperty(response,'redirected',{value:true})
          return response
        }}
      if(action==='profile'){
        const result=await runInNewContext('('+readTechAccount.toString()+')',view)(site)
        const quick=identityStatus(platform,body,true)==='in'
        const direct=techAccount(platform,body).state==='in'
        const live=techAccount(platform,result.account).state==='in'
        assert.equal(calls,1)
        assert.deepEqual([live,direct,quick],[ok,ok||caseName==='redirect',ok||caseName==='redirect'])
        return
      }
      const result=await runInNewContext('('+techRequest.toString()+')',view)(site,action,
        {id:'42',title:'文章',content:'正文',data:'data:image/png;base64,YQ==',index:1})
      assert.equal(!!(result.id||result.url||result.allowed),ok,JSON.stringify(result))
      assert.equal(calls,model&&action==='image'&&ok?3:1)
      assert.doesNotMatch(JSON.stringify(result),/private/)
    })
  }
}

for(const [type,text,ok=false] of [
  ['text/plain','',true],['application/json','{}',true],['application/json','{"success":true}',true],
  ['application/xml','<Error><Code>Denied</Code></Error>'],
  ['text/plain','<Error><Code>Denied</Code></Error>'],['text/plain','{"error":"failed"}'],
  ['text/plain','<html><form>登录</form></html>'],['application/octet-stream','AccessDenied'],
  ['application/json','{"data":{"errors":{"detail":"private"}}}'],
  ['application/json','{"Error":{},"errors":[]}',true],
  ['application/xml','<html><title>login</title></html>'],
  ['application/xml','<Result><Code>Denied</Code></Result>'],
  ['application/json','{"code":200,"data":{"ok":false}}'],
  ['application/json','{"Data":{"Code":"AccessDenied"}}'],['text/plain','OK',true],
  ['text/plain','{"code":"200","data":{"ok":true}}',true],['text/plain','{"error_code":1}'],
  ['text/plain','{"code":200,"result":{"success":"0"}}'],['text/plain','{"success":true,"errors":["private"]}'],
  ['application/json','{"success":true,"message":"access denied"}'],['application/json','{"success":true,"status":403}'],
  ['text/html',''],['text/plain','{"data":']
])for(const name of ['modelscope','aliyun'])test(name+' / OSS '+type+' '+text,async()=>{
  let calls=0
  const model=name==='modelscope'
  const site=techSites.modelscope
  const location=new URL(model?site.origin:'https://developer.aliyun.com/article/new')
  const view={location,window:{GLOBAL_CONFIG:{csrf_key:'csrf',csrf_val:'test'}},document:{cookie:''},
    URL,URLSearchParams,FormData,File,Blob,AbortSignal,crypto,TextEncoder,atob,
    createImageBitmap:async()=>({width:10,height:10,close(){}}),fetch:async()=>{
      calls++
      if(calls===2)return new Response(text,{headers:{'content-type':type}})
      const uploadUrl='https://mock.oss-cn-hangzhou.aliyuncs.com/upload/1?signature=private'
      const imageUrl='https://img.example/photo.png'
      if(!model)return Response.json({success:true,data:{uploadUrl,imageUrl,
        header:{'content-type':'image/png','x-oss-meta-author':'test'}}})
      return Response.json({Code:200,Success:true,Data:calls===1?{UploadUrl:uploadUrl}:{DownloadUrl:imageUrl}})
    }}
  const payload={data:'data:image/png;base64,YQ==',index:1,marker:'one'}
  const invoke=runInNewContext('('+(model?techRequest:aliyunEditorRequest).toString()+')',view)
  const result=await (model?invoke(site,'image',payload):invoke('image',payload))
  assert.equal(!!(result.url||result.image),ok,JSON.stringify(result))
  assert.equal(calls,model&&ok?3:2)
  assert.ok(!result.reconnect)
  assert.doesNotMatch(JSON.stringify(result),/private/)
})
