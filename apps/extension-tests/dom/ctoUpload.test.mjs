import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {JSDOM} from 'jsdom'
import {uploadCto} from '../../extension/upload51cto.js'

const key='a/b.png'
const xml='application/xml'
const post=value=>'<PostResponse><Key>'+value+'</Key></PostResponse>'
for(const [name,text,valid=false,type=xml] of [
  ['accepted',post(key),true],
  ['namespace','<?xml version="1.0"?><s:PostResponse xmlns:s="urn:test"><s:Key>a/b.png</s:Key></s:PostResponse>',true],
  ['wrong key',post('a/previous.png')],['no key','<PostResponse/>'],
  ['duplicate keys',post(key+'</Key><Key>'+key)],
  ['partial',post(key).slice(0,-4)],
  ['error','<Error><Code>Timeout</Code></Error>'],
  ['conflict',post(key).replace('</PostResponse>','<Error/></PostResponse>')],
  ['html page','<html><form>登录</form></html>',false,'text/html'],
  ['html disguised as text','<!doctype html><form>login</form>',false,'text/plain'],
  ['plain error','{"error":"private"}',false,'text/plain'],
  ['plain response','{"data":{"key":"a/b.png"}}',true,'text/plain'],
  ['wrong JSON key','{"data":{"Key":"a/previous.png"}}',false,'application/json'],
  ['empty response','',true,'text/plain'],['empty success',null,true,''],
  ['storage failure','AccessDenied',false,'text/plain'],['malformed JSON','{"status":',false,'application/json']
])test('51CTO / storage acknowledgement / '+name,async t=>{
  const result=await send(t,key,()=>new Response(text,{status:text===null?204:200,headers:{'content-type':type}}))
  if(valid)assert.equal(result.url,'https://s2.51cto.com/a/b.png',JSON.stringify(result))
  else{
    assert.equal(result.url,undefined)
    assert.match(result.error,/未确认上传/)
    assert.doesNotMatch(result.error,/fixture|private|previous|AccessDenied|Timeout/)
  }
})

test('51CTO / storage receipt uses the expanded filename and XML characters',async t=>{
  let file
  const result=await send(t,'Folder & 资料/${filename}',body=>{
    file=body.get('file').name
    assert.equal(body.get('key'),'Folder & 资料/${filename}')
    return new Response(post('Folder &amp; 资料/'+file),{status:201,headers:{'content-type':xml}})
  })
  assert.equal(result.url,'https://s2.51cto.com/'+encodeURIComponent('Folder & 资料')+'/'+file)
})

async function send(t,objectKey,storage){
  const dom=new JSDOM('')
  t.after(()=>dom.window.close())
  let uploads=0
  const upload=runInNewContext('('+uploadCto.toString()+')',{
    location:new URL('https://blog.51cto.com/blogger/publish'),DOMParser:dom.window.DOMParser,
    URL,URLSearchParams,AbortSignal,FormData,File,atob,crypto,
    fetch:async(path,{body})=>{
      if(path==='/getUploadSign')return Response.json({code:0,data:{sign:'local'}})
      if(path==='/getUploadConfig')return Response.json({code:0,data:{url:'https://blog.51cto.com/put',
        fields:{key:objectKey,policy:'fixture','x-amz-signature':'fixture'}}})
      uploads++
      return storage(body)
    }
  })
  const result=await upload('data:image/png;base64,QQ==',0)
  assert.equal(uploads,1)
  return result
}
