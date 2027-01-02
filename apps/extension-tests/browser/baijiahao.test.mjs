import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'
import {technicalPost,uploadNumber,order,longOrder,resumedUploads,checkLongContent} from './technicalPost.mjs'

const origin='https://baijiahao.baidu.com'
const path='/builder/rc/edit?type=news'
const number='7324501767700221998'
const address=origin+path+'&article_id='+number
const first='7121200000000000001'
const second='7121200000000000002'
const title='技术稿的正文与图片'
async function setup(t,opts){
  const log={writes:[],uploads:[],reads:0,checks:0}
  let profileReads=0
  const client=await browserWriter(t,{origin,pages(url){
    if(url.href===origin+path)return '<script>window.__BJH__INIT__AUTH__="mock-only"</script><main>编辑页</main>'+
      (opts.limit?'<textarea maxlength="'+opts.limit+'" data-testid="news-title-input" placeholder="标题"></textarea>':'')
    if(url.href===address){
      log.reads++
      const saved=log.writes[0]
      let body=saved.content
      if(opts.cell){
        const updated=body.replace(/首图<\/td><td>(<img[^>]*>)/,'首图$1</td><td>')
        assert.notEqual(updated,body)
        body=updated
      }
      if(opts.swap)body=body.replace(/image-([02])/g,(_,n)=>'image-'+(2-Number(n)))
      if(opts.extra)body+='<p><img src="/image-3.png"></p>'
      if(opts.move)body=body.replace('结束段落','').replace('参考资料','参考资料结束段落')
      if(opts.pending)body=body.replace('结束段落','')
      if(opts.hide)body='<div hidden>'+body+'</div>'
      if(opts.expire)body=body.replaceAll('.png"','.png?signature=new"')
      return '<textarea placeholder="标题">'+saved.title+'</textarea><div contenteditable="true" class="ProseMirror">'+body+'</div>'
    }
    return '<div role="tab" aria-selected="true">草稿箱</div><div class="draft-card"><a href="'+address+'">'+title+'</a><span>草稿</span></div>'
  },api(req){
    const path=req.url.pathname
    if(path==='/builder/app/appinfo'){
      log.checks++
      const switched=opts.changeAfter&&log.writes.length||opts.switch&&log.uploads.includes(1)||
        opts.changeDuringRead&&log.reads&&++profileReads>1
      return {text:'{"errno":0,"errmsg":"success","data":{"user":{"userid":'+(switched?second:first)+'}}}'}
    }
    assert.equal(req.method,'POST')
    if(path==='/pcui/picture/uploadproxy'){
      const i=uploadNumber(req)
      log.uploads.push(i)
      if(opts.fail&&i===(opts.long?9:1))return {status:503}
      const asset='/image-'+(opts.alias&&i===1?0:i)+'.png'
      const stale=opts.staleUpload&&i===1?{success:'false'}:{}
      return {json:{errno:0,errmsg:'success',ret:{https_url:origin+asset,...stale}}}
    }
    assert.equal(path,'/pcui/article/save')
    const saved=Object.fromEntries(new URLSearchParams(req.body.toString()))
    log.writes.push(saved)
    if(opts.interrupt)return {partial:true}
    if(opts.staleSave)return {json:{errno:0,errmsg:'success',ret:{article_id:number,errors:{writer:'rejected'}}}}
    return {text:'bjhdraft({"errno":0,"errmsg":"success","ret":{"article_id":'+number+'}});'}
  }})
  const article={...technicalPost(client,'baijiahao',opts.long),title}
  const deliver=(props={})=>client.deliver({...article,...props})
  function check(){
    assert.equal(log.writes.length,1)
    const saved=log.writes[0]
    assert.equal(saved.title,title)
    assert.equal(saved.type,'news')
    assert.ok(!Object.hasOwn(saved,'article_id'))
    assert.deepEqual([...saved.content.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),opts.long?longOrder:order)
    assert.match(saved.content,/<h3>1\.1 步骤<\/h3>.*首图.*校对.*if saved:\n    check\(\).*参考资料.*结束段落/s)
    if(opts.long)checkLongContent(saved.content)
  }
  return {log,client,check,deliver}
}

for(const issue of ['fail','alias','switch','staleUpload'])test('baijiahao / before saving: '+issue+' then restart',async t=>{
  const options={[issue]:true,long:issue==='fail'}
  const {log,client,check,deliver}=await setup(t,options)
  const result=await deliver()
  assert.match(result.error||'',issue==='fail'||issue==='staleUpload'?/上传失败/:issue==='alias'?/重复/:/账号已切换/,JSON.stringify(result))
  assert.equal(log.writes.length,0)
  options[issue]=false
  await client.restart()
  const retry=await deliver()
  assert.equal(retry.url,address,JSON.stringify(retry))
  assert.ok(!retry.verificationWarning,JSON.stringify(retry))
  check()
  if(issue==='switch')assert.equal(log.uploads.filter(i=>i===1).length,2)
  else assert.deepEqual(log.uploads,issue==='fail'?resumedUploads:[0,1,1,2])
})

for(const issue of ['swap','move','extra','changeAfter','hide','cell','changeDuringRead'])test('baijiahao / read back a numbered draft after '+issue,async t=>{
  const options={[issue]:true}
  const {log,client,check,deliver}=await setup(t,options)
  const result=await deliver()
  assert.equal(result.url,address,JSON.stringify(result))
  assert.ok(result.verificationWarning,JSON.stringify(result))
  if(issue==='cell')assert.match(result.verificationWarning,/表格/)
  if(issue==='changeDuringRead')assert.match(result.verificationWarning,/账号已切换/)
  check()
  await client.restart()
  if(issue==='swap'){
    const again=await deliver({verifyOnly:true,mediaDigest:'f'.repeat(64)})
    assert.match(again.verificationWarning||'',/图/)
  }
  options[issue]=false
  options.expire=true
  const retry=await deliver({verifyOnly:true})
  assert.equal(retry.url,address,JSON.stringify(retry))
  assert.ok(!retry.verificationWarning,JSON.stringify(retry))
  check()
  assert.deepEqual(log.uploads,[0,1,2])
})

test('baijiahao / a visible editor limit stops the article before uploading',async t=>{
  const opts={limit:title.length-1}
  const {log,check,deliver}=await setup(t,opts)
  const result=await deliver()
  assert.match(result.error||'',/标题/,JSON.stringify(result))
  assert.deepEqual(log.uploads,[])
  assert.deepEqual(log.writes,[])
  opts.limit=title.length
  const retry=await deliver()
  assert.equal(retry.url,address,JSON.stringify(retry))
  check()
})

for(const issue of ['interrupt','staleSave'])test('baijiahao / '+issue+' response with same title and swapped photos cannot confirm a draft after restart',async t=>{
  const options={[issue]:true,swap:true}
  const {log,client,check,deliver}=await setup(t,options)
  const result=await deliver()
  assert.match(result.error||'',/未确认保存/,JSON.stringify(result))
  check()
  await client.restart()
  const checkDraft=()=>deliver({candidateId:number,verifyOnly:true})
  const again=await checkDraft()
  assert.match(again.error||'',/图/,JSON.stringify(again))
  options.swap=false
  const retry=await checkDraft()
  assert.equal(retry.url,address,JSON.stringify(retry))
  assert.ok(!retry.verificationWarning)
  check()
  assert.deepEqual(log.uploads,[0,1,2])
})
