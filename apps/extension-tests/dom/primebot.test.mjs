import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {primebotEditor} from '../../extension/primebotDraft.js'

function primePage(t,respond){
  const dom=new JSDOM('',{url:'https://dev.primebot.com/submit/article?source=learn',runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const w=dom.window
  w.__QIYUAN_USER__={userId:'author-42'}
  w.__QIYUAN_API__=respond
  w.TextEncoder=TextEncoder
  Object.defineProperty(w.crypto,'subtle',{value:crypto.subtle})
  return w.eval('('+primebotEditor.toString()+')')
}

const title='技术笔记',id='article-123'
const image='<img src="https://static.example/photo.png" alt="旅程">'
const articleBody='<p>前言</p><table><tbody><tr><td>甲</td><td>乙</td></tr><tr><td>'+image+'</td><td></td></tr></tbody></table><p><a href="/ref">参考</a>资料</p>'
for(const [name,body,valid] of [
  ['unchanged',articleBody,true],
  ['editor spans',articleBody.replace('甲','<span>甲</span>'),true],
  ['same text moved to another cell',articleBody.replace('甲</td><td>乙','甲乙</td><td>')],
  ['same image moved to the next empty cell',articleBody.replace(image+'</td><td>','</td><td>'+image)],
  ['changed merge',articleBody.replace('<td>甲','<td colspan="2">甲')],
  ['hidden row',articleBody.replace('<tr>','<tr style="display:none">')],
  ['collapsed row',articleBody.replace('<tr>','<tr style="visibility:collapse">')],
  ['hidden image',articleBody.replace('<img','<img hidden')],
  ['link widened',articleBody.replace('参考</a>资料','参考资料</a>')],
  ['link emptied',articleBody.replace('参考</a>资料','</a>参考资料')],
  ['paragraph moved',articleBody.replace('<p>前言</p>','<p></p>').replace('甲','前言甲')]
])test('Primebot verifies article structure / '+name,async t=>{
  let reads=0
  const editor=primePage(t,async(path,options)=>{
    reads++
    assert.equal(options.method,undefined)
    return {code:200,data:{contentId:id,title,publishStatus:'draft',body}}
  })
  const result=await editor('verify',{id,title,html:articleBody})
  assert.equal(reads,1)
  assert.equal(!!result.verified,!!valid,JSON.stringify(result))
})

for(const op of ['upload','save','verify'])for(const [name,patch,dataPatch,valid] of [
  ['empty errors',{errors:[]},{errors:{},errorCode:0},true],
  ['root error map',{errors:{detail:'private'}}],
  ['nested error',{}, {error:'private'}],
  ['nested error map',{}, {errors:{file:'private'}}],
  ['nested decline',{}, {success:'false'}],
  ['nested error code',{}, {error_code:503}],
  ['gateway',{status_code:503}],
  ['nested cooldown',{}, {statusCode:429}],
  ['nested response',{}, {ok:false}],
  ['errno',{errno:'-1'}]
])test('Primebot checks service fields / '+op+' / '+name,async t=>{
  let requests=0
  const editor=primePage(t,async()=>{
    requests++
    return {code:200,...patch,data:{contentId:id,title,publishStatus:'draft',body:'正文',url:'/photo.png',...dataPatch}}
  })
  const result=await editor(op,{id,title,html:'正文',marker:'one',data:'data:image/png;base64,YQ=='})
  assert.equal(requests,1)
  assert.equal(!!(result.url||result.id||result.verified),!!valid,JSON.stringify(result))
  if(!valid){
    assert.doesNotMatch(result.error,/private/)
    if(op==='save')assert.match(result.error,/核对平台草稿箱/)
  }
})
