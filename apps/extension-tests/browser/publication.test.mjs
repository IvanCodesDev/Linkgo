import assert from 'node:assert/strict'
import test from 'node:test'
import {browserWriter} from './browserHarness.mjs'
import {order,longOrder,resumedUploads,checkLongContent,technicalPost} from './technicalPost.mjs'

const origins={
  weibo:'https://card.weibo.com',
  bilibili:'https://member.bilibili.com',
  toutiao:'https://mp.toutiao.com'
}
const id='7362501234919125637'
const paths={
  weibo:'/article/v5/editor#/draft/'+id,
  bilibili:'/platform/upload/text/edit?aid='+id,
  toutiao:'/profile_v4/graphic/publish?pgc_id='+id
}
const title='整理技术文章的配图'
const who='7241682009150644371'
const other='7241682009150644372'

function imageNumber(req){
  const index=req.body.indexOf(Buffer.from('89504e470d0a1a0a','hex'))
  assert.ok(index>=0)
  const i=req.body.readUInt32BE(index+16)-128
  assert.ok(i>=0&&i<12)
  return i
}

async function publication(t,platform,options){
  const origin=origins[platform]
  const wb=platform==='weibo',bili=platform==='bilibili'
  const log={uploads:[],writes:[],creates:0,reads:0}
  let profileReads=0
  const owner=()=>options.changeAfter&&log.writes.length||options.changeDuring&&log.uploads.includes(1)||
    options.changeDuringRead&&log.reads&&++profileReads>1?other:who
  const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true',
    'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST, GET, OPTIONS'}
  const apiHosts=wb?['picupload.weibo.com']:bili?['api.bilibili.com']:[]
  const imageHosts=wb?['wx3.sinaimg.cn','wx4.sinaimg.cn']:bili?['i0.hdslb.com','i1.hdslb.com']:[]
  const client=await browserWriter(t,{origin,apiHosts,imageHosts,
    imagePath:path=>path.replace(/^\/(?:large|mw690)\/(image-\d+)\.jpg$/,'/$1.png').split('@')[0],pages(url){
    const base=wb?'<script>var options={config:JSON.parse(\'{"uid":"'+owner()+'"}\')}</script>':
      bili?'<script>document.cookie="bili_jct=local-test; path=/"</script>':''
    const saved=log.writes[0]
    const review=wb?!!saved:url.href===origin+paths[platform]
    if(!review){
      if(options.oldDraft)return base+'<script>history.replaceState(null,"",'+JSON.stringify(paths[platform])+')</script>'+
        '<textarea placeholder="标题">旧文</textarea><div class="ProseMirror" contenteditable="true">旧稿未完成</div>'
      if(options.limit)return base+'<input hidden maxlength="1" placeholder="标题"><input maxlength="1" placeholder="副标题">'+
        '<textarea maxlength="'+options.limit+'" placeholder="文章标题"></textarea>'
      return base+'<main>新建文章</main>'
    }
    log.reads++
    let body=saved.content
    if(options.cell){
      const updated=body.replace(/首图<\/td><td>(<img[^>]*>)/,'首图$1</td><td>')
      assert.notEqual(updated,body)
      body=updated
    }
    if(options.swap)body=body.replace(/image-([02])/g,(_,i)=>'image-'+(2-Number(i)))
    if(options.resize){
      if(wb)body=body.replaceAll('wx3.sinaimg.cn/large/','wx4.sinaimg.cn/mw690/')
      if(bili)body=body.replaceAll('i0.hdslb.com','i1.hdslb.com').replaceAll('.png"','.png@960w.webp"')
    }
    if(options.move)body=body.replace('结束段落','').replace('参考资料','参考资料结束段落')
    if(options.missing)body=body.replace('结束段落','')
    if(options.broken)body=body.replace(/src="[^"]+"/,'src="blob:temporary"')
    if(options.duplicateEditor)body='<div hidden>'+body+'</div><p>无内容</p>'
    const cover=platform==='toutiao'?'<img class="cover" src="/image-'+(options.wrongCover?10:1)+'.png">':''
    return base+'<textarea placeholder="标题">'+saved.title+'</textarea><div class="ProseMirror" contenteditable="true">'+body+'</div>'+cover
  },api(req){
    const path=req.url.pathname
    if(req.method==='OPTIONS')return {headers:cors}
    if(path.endsWith('/nav'))return {headers:cors,text:'{"code":0,"data":{"isLogin":true,"mid":'+owner()+'}}'}
    if(path.endsWith('/get_media_info'))return {text:'{"data":{"user":{"id":'+owner()+',"draft_to_cloud":1}}}'}
    assert.equal(req.method,'POST')
    if(path.endsWith('/upcover')||path.endsWith('/pic_upload.php')||path.endsWith('/upload_picture')){
      const i=imageNumber(req)
      log.uploads.push(i)
      if(options.fail&&i===(options.long?9:1))return {status:503,headers:cors}
      const n=options.alias&&i===1?0:i
      const pid='image-'+n
      const stale=options.staleUpload&&i===1?{ok:'0'}:{}
      if(wb)return {json:{data:{pics:{pic_1:{pid,...stale}}}}}
      if(bili)return {headers:cors,json:{code:0,data:{url:'//i0.hdslb.com/'+pid+'.png',...stale}}}
      return {json:{data:{...stale,state:'SUCCESS',web_uri:options.sameUri&&i===1?'image-0.png':pid+'.png',
        web_url:origin+'/'+pid+'.png',width:128+i,height:120}}}
    }
    if(path.endsWith('/create')){
      log.creates++
      return {text:'{"code":100000,"data":{"id":'+id+'}}'}
    }
    const saved=Object.fromEntries(new URLSearchParams(req.body.toString()))
    log.writes.push(saved)
    const status=options.partial?206:200
    const number=options.listId?'['+id+']':id
    if(options.staleSave)return {headers:cors,json:{code:wb?100000:0,data:{[wb?'id':bili?'aid':'pgc_id']:id,errors:{writer:'rejected'}}}}
    if(wb){
      assert.equal(path,'/article/v5/aj/editor/draft/save')
      assert.equal(saved.status,'0')
      assert.equal(saved.id,id)
      return {status,json:{code:100000,data:{id:options.conflict?'31':id}}}
    }
    assert.equal(saved.save,'0')
    if(bili){
      assert.equal(path,'/x/article/creative/draft/addupdate')
      return {status,headers:cors,text:'{"code":0,"data":{"aid":'+number+'}}'}
    }
    assert.equal(path,'/mp/agw/article/publish')
    assert.equal('pgc_id' in saved,false)
    return {status,text:'{"code":0,"data":{"pgc_id":'+number+'}}'}
  }})
  const article={...technicalPost(client,platform,options.long),title,excerpt:'',cover:'linkgoasset'+String(platform==='toutiao'?2:1).padStart(32,'0')}
  const deliver=props=>client.deliver({...article,...props})
  function check(){
    assert.equal(log.writes.length,1)
    const saved=log.writes[0]
    assert.equal(saved.title,title)
    assert.deepEqual([...saved.content.matchAll(/src="[^"]*image-(\d+)\./g)].map(m=>Number(m[1])),options.long?longOrder:order)
    assert.match(saved.content,/步骤.*首图.*校对.*if saved:\n    check\(\).*参考资料.*结束段落/s)
    if(wb){
      assert.equal(log.creates,1)
      assert.equal(saved.cover,'https://wx3.sinaimg.cn/large/image-0.jpg')
    }
    if(platform==='toutiao')assert.equal(JSON.parse(saved.pgc_feed_covers)[0].uri,'image-1.png')
    if(options.long)checkLongContent(saved.content)
  }
  return {client,deliver,log,check,url:origin+paths[platform]}
}

for(const issue of ['cell','changeDuringRead']){
  test('toutiao / read back one draft after '+issue,async t=>{
    const options={[issue]:true}
    const {client,deliver,log,check,url}=await publication(t,'toutiao',options)
    const result=await deliver()
    assert.match(result.error||'',issue==='cell'?/表格/:/账号已切换/,JSON.stringify(result))
    check()
    options[issue]=false
    await client.restart()
    const checked=await deliver({verifyOnly:true})
    assert.equal(checked.url,url,JSON.stringify(checked))
    check()
    assert.deepEqual(log.uploads,[0,1,2])
  })
}

for(const platform of Object.keys(origins)){
  test(platform+' / a failed upload with a stale photo URL cannot enter the next batch',async t=>{
    const options={staleUpload:true}
    const {client,deliver,log,check,url}=await publication(t,platform,options)
    const result=await deliver()
    assert.ok(result.error,JSON.stringify(result))
    assert.deepEqual(log.uploads,[0,1])
    assert.equal(log.writes.length,0)
    assert.equal(log.creates,0)
    options.staleUpload=false
    await client.restart()
    const retry=await deliver()
    assert.equal(retry.url,url,JSON.stringify(retry))
    check()
    assert.deepEqual(log.uploads,[0,1,1,2])
  })
  test(platform+' / resume a long article after an upload interruption',async t=>{
    const options={fail:true,long:true}
    const {client,deliver,log,check,url}=await publication(t,platform,options)
    const result=await deliver()
    assert.match(result.error||'',/上传|503/,JSON.stringify(result))
    assert.equal(log.writes.length,0)
    assert.equal(log.creates,0)
    options.fail=false
    await client.restart()
    const retry=await deliver()
    assert.equal(retry.url,url,JSON.stringify(retry))
    check()
    assert.deepEqual(log.uploads,resumedUploads)
    await deliver()
    check()
  })
  test(platform+' / two files given the same image address must not reach the draft',async t=>{
    const options={alias:true}
    const {client,deliver,log,check,url}=await publication(t,platform,options)
    const result=await deliver()
    assert.match(result.error||'',/重复/,JSON.stringify(result))
    assert.equal(log.writes.length,0)
    assert.equal(log.creates,0)
    options.alias=false
    await client.restart()
    const retry=await deliver()
    assert.equal(retry.url,url,JSON.stringify(retry))
    check()
    assert.deepEqual(log.uploads,[0,1,1,2])
  })
  for(const issue of ['partial','staleSave'])test(platform+' / '+issue+' response cannot confirm a saved draft',async t=>{
    const {deliver,check}=await publication(t,platform,{[issue]:true})
    const result=await deliver()
    assert.match(result.error||'',/核对/,JSON.stringify(result))
    check()
    await deliver()
    check()
  })
}

for(const platform of ['bilibili','toutiao']){
  test(platform+' / uploaded under a changed account cannot be cached for the original author',async t=>{
    const options={changeDuring:true}
    const {deliver,log,check,url,client}=await publication(t,platform,options)
    const result=await deliver()
    assert.match(result.error||'',/账号已切换/,JSON.stringify(result))
    assert.equal(log.writes.length,0)
    options.changeDuring=false
    await client.restart()
    const retry=await deliver()
    assert.equal(retry.url,url,JSON.stringify(retry))
    assert.ok(log.uploads.filter(n=>n===1).length===2,JSON.stringify(log.uploads))
    check()
  })
  test(platform+' / a list is not a draft number',async t=>{
    const {deliver,check}=await publication(t,platform,{listId:true})
    const result=await deliver()
    assert.match(result.error||'',/核对/,JSON.stringify(result))
    check()
  })
}

for(const platform of ['weibo','bilibili','toutiao']){
  test(platform+' / exact media sequence after an uncertain receipt survives restart',async t=>{
    const options=platform==='weibo'?{conflict:true}:platform==='bilibili'?{changeAfter:true}:{swap:true}
    const {client,deliver,check,url,log}=await publication(t,platform,options)
    const result=await deliver()
    assert.match(result.error||'',/核对/,JSON.stringify(result))
    check()
    await client.restart()
    options.changeAfter=false
    options.swap=true
    const verify=()=>deliver({verifyOnly:true,mediaDigest:'f'.repeat(64)})
    assert.match((await verify()).error||'',/配图|图片|顺序/)
    options.swap=false
    options.resize=true
    const checked=await verify()
    assert.equal(checked.url,url,JSON.stringify(checked))
    check()
    assert.deepEqual(log.uploads,[0,1,2])
  })
}

for(const platform of ['weibo','bilibili','toutiao']){
  test(platform+' / navigation to an existing draft stops before the first upload',async t=>{
    const {deliver,log}=await publication(t,platform,{oldDraft:true})
    const result=await deliver()
    assert.match(result.error||'',/已有|已改变|原稿|未就绪/,JSON.stringify(result))
    assert.deepEqual(log.uploads,[])
    assert.equal(log.creates,0)
    assert.equal(log.writes.length,0)
  })
}

for(const platform of ['weibo','bilibili']){
  test(platform+' / respect the actual title field but ignore offscreen and subtitle limits',async t=>{
    const options={limit:title.length-1}
    const {deliver,log,url,check}=await publication(t,platform,options)
    const result=await deliver()
    assert.match(result.error||'',/标题/,JSON.stringify(result))
    assert.deepEqual(log.uploads,[])
    assert.equal(log.writes.length,0)
    options.limit=title.length
    const checked=await deliver()
    assert.equal(checked.url,url,JSON.stringify(checked))
    check()
  })
}

test('toutiao / two display URLs cannot share one media ID',async t=>{
  const {deliver,log}=await publication(t,'toutiao',{sameUri:true})
  const result=await deliver()
  assert.match(result.error||'',/重复/,JSON.stringify(result))
  assert.deepEqual(log.uploads,[0,1])
  assert.equal(log.writes.length,0)
})

test('toutiao / author changed before readback remains read-only on login recovery',async t=>{
  const options={changeAfter:true}
  const {deliver,client,url,check}=await publication(t,'toutiao',options)
  const result=await deliver()
  assert.match(result.error||'',/账号已切换/,JSON.stringify(result))
  await client.restart()
  options.changeAfter=false
  const checked=await deliver({verifyOnly:true})
  assert.equal(checked.url,url,JSON.stringify(checked))
  check()
})
