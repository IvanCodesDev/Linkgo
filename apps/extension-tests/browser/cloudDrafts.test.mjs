import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {technicalPost,title,order,uploadNumber} from './technicalPost.mjs'

// Local API mocks plus the real packaged worker, including the extension's
// connection screen. None of the test credentials identify a live account.
async function destination(client,platform,extra={}){
  const result=await client.send({type:'documentFolders',platform,...extra})
  assert.ok(result.account,JSON.stringify(result))
  assert.ok(result.folders.length)
  return {id:result.folders.at(-1).id,account:result.account}
}

async function connectNotion(client,parent){
  const [page,response]=await Promise.all([
    client.context.waitForEvent('page',{timeout:8000}),
    client.send({type:'connectNotion'})
  ])
  try{
    assert.ok(response.opened,JSON.stringify(response))
    await page.waitForURL(/\/notionConnect\.html$/,{timeout:6000})
    await page.locator('#token').fill('isolated-notion-test')
    if(parent)await page.locator('#parent').fill('https://www.notion.so/team/Test-'+parent)
    await page.locator('button[type=submit]').click()
    await page.locator('#current').waitFor({timeout:6000})
    assert.equal(await page.locator('#token').inputValue(),'')
  }finally{
    await page.close()
    await client.page.bringToFront()
  }
  return destination(client,'notion')
}

for(const mode of ['private','shared','parent returned','duplicate upload','lost append','late page','wrong order','recheck','expired cover']){
  test('notion / '+mode+' through the extension connection screen',async t=>{
    const pageId='1'.repeat(32),owner='2'.repeat(32),parent=mode==='private'?'':'3'.repeat(32)
    const calls=[],uploads=[],blocks=[]
    let metadata,seq=0,damaged=mode==='recheck'
    const client=await browserWriter(t,{origin:'https://api.notion.com',pages:()=>'',api(req){
      const {url,method,body}=req
      assert.equal(req.headers.authorization,'Bearer isolated-notion-test')
      const path=url.pathname.slice(4)
      calls.push([method,path])
      if(path==='users/me')return {json:{id:owner,name:'本地测试'}}
      if(parent&&path==='pages/'+parent)return {json:{id:parent,properties:{}}}
      if(path==='file_uploads'){
        const id=String(4+(mode==='duplicate upload'?0:seq++)).repeat(32)
        return {json:{id,status:'pending'}}
      }
      if(path.endsWith('/send')){
        uploads.push(uploadNumber(req))
        return {json:{id:path.split('/')[1],status:'uploaded',expiry_time:new Date(Date.now()+3600000).toISOString()}}
      }
      if(path==='pages'){
        const data=JSON.parse(body)
        assert.equal(data.parent?.page_id,parent||undefined)
        assert.equal(data.children.length,100)
        assert.equal(data.cover.file_upload.id,'4'.repeat(32))
        metadata={object:'page',id:pageId,properties:data.properties,parent:data.parent||{type:'workspace',workspace:true},
          cover:{type:'file',file:{url:'https://example.org/image-0.png'}}}
        blocks.push(...data.children)
        if(mode==='parent returned')return {json:{id:parent}}
        return {json:mode==='late page'?{id:pageId}:metadata}
      }
      if(path==='pages/'+pageId){
        if(mode==='expired cover'&&calls.filter(([,p])=>p===path).length===1)
          return {json:{...metadata,cover:{type:'file',file:{...metadata.cover.file,expiry_time:'2020-01-01T00:00:00Z'}}}}
        return mode==='late page'?{status:404}:{json:metadata}
      }
      assert.equal(path,'blocks/'+pageId+'/children')
      if(method==='PATCH'){
        blocks.push(...JSON.parse(body).children)
        return mode==='lost append'?{partial:true}:{json:{}}
      }
      const offset=url.searchParams.get('start_cursor')?100:0
      const results=blocks.slice(offset,offset+100).map((item,index)=>{
        if(item.type!=='image')return item
        const n=Number(item.image.file_upload.id[0])-4
        const photo=damaged&&n===2?0:n
        return {type:'image',image:{type:'file',file:{url:'https://example.org/image-'+photo+'.png?signature='+index},caption:item.image.caption}}
      })
      return {json:{results,has_more:offset===0,next_cursor:offset?null:'more'}}
    }})
    const target=await connectNotion(client,parent)
    const article=technicalPost(client,'notion')
    const paragraph=i=>({type:'paragraph',paragraph:{rich_text:[{type:'text',text:{content:'段落 '+i}}]}})
    const request={...article,destination:target,integrityVersion:1,cover:article.images[0].marker,
      blocks:[...order.map(i=>({type:'image',image:{marker:article.images[i].marker,caption:[]}})),
        ...Array.from({length:101},(_,i)=>paragraph(i))]}
    if(mode!=='shared')request.markdown=''
    if(mode==='wrong order')[request.blocks[0],request.blocks[1]]=[request.blocks[1],request.blocks[0]]
    let result=await client.deliver(request)
    const count=method=>calls.filter(([m])=>m===method).length
    const creates=()=>calls.filter(([m,path])=>m==='POST'&&path==='pages').length
    client.assertHealthy()
    if(mode==='wrong order'){
      assert.match(result.error||'',/图片.*顺序/)
      assert.equal(creates(),0)
      assert.deepEqual(uploads,[])
      return
    }
    if(mode==='duplicate upload'){
      assert.match(result.error||'',/编号重复/,JSON.stringify(result))
      assert.deepEqual(uploads,[0])
      assert.equal(creates(),0)
      return
    }
    assert.equal(creates(),1,JSON.stringify(result))
    assert.deepEqual(uploads,[0,1,2])
    if(mode==='parent returned'||mode==='late page'){
      assert.match(result.error||'',/请核对页面/,JSON.stringify(result))
      assert.equal(count('PATCH'),0)
      assert.ok(!result.url)
      assert.ok(!result.hasDraftId)
      return
    }
    if(mode==='expired cover')assert.equal(calls.filter(([,p])=>p==='pages/'+pageId).length,2)
    if(mode==='recheck'){
      assert.ok(result.hasDraftId,JSON.stringify(result))
      assert.match(result.error,/引用位置/)
      await client.restart()
      await connectNotion(client,parent)
      const check=attempt=>client.deliver({...request,verifyOnly:true,requireDraftId:true,attempt,mediaDigest:'e'.repeat(64),
        images:request.images.map(({marker})=>({marker,source:''}))})
      assert.match((await check('two')).error||'',/引用位置/)
      damaged=false
      result=await check('three')
      assert.deepEqual(uploads,[0,1,2])
    }
    assert.equal(result.url,'https://www.notion.so/'+pageId,JSON.stringify(result))
    assert.equal(count('PATCH'),1)
    assert.equal(blocks.length,105)
    assert.deepEqual(blocks.slice(0,4).map(item=>Number(item.image.file_upload.id[0])-4),order)
    assert.deepEqual(blocks.at(-1),paragraph(100))
    await client.deliver(request)
    assert.equal(count('PATCH'),1)
    assert.equal(creates(),1)
  })
}

for(const mode of ['delayed','swapped','conflicting node','aliased media','partial','recheck']){
  test('feishu / '+mode+' with a private destination and shuffled image descriptors',async t=>{
    const id='LocalFeishuDocument'
    const doc={document_id:id,title,folder_token:'folder1'}
    const calls=[],uploads=[],writes=new Map()
    let damaged=mode==='recheck'
    const count=suffix=>calls.filter(path=>path.endsWith('/'+suffix)).length
    const client=await browserWriter(t,{origin:'https://open.feishu.cn',pages:()=>'',api(req){
      const path=req.url.pathname
      calls.push(path)
      assert.equal(req.headers.authorization,'Bearer fake-local-test')
      const ok=data=>({json:{code:0,data}})
      if(path.endsWith('/user_info'))return count('user_info')===1?{status:503}:ok({open_id:'offline_user'})
      if(path.endsWith('/files'))return ok({files:[{type:'folder',token:'folder1',name:'仅我可见'}]})
      if(path.endsWith('/blocks/convert')){
        const urls=JSON.parse(req.body).content.match(/https:\/\/linkgo\.invalid\/linkgoasset\w+\.png/g)
        assert.equal(urls.length,4)
        if(mode==='swapped')[urls[0],urls[1]]=[urls[1],urls[0]]
        return ok({first_level_block_ids:urls.map((_,i)=>'temp_'+i),
          blocks:urls.map((_,i)=>({block_id:'temp_'+i,block_type:27,image:{}})).reverse(),
          block_id_to_image_urls:urls.map((image_url,i)=>({block_id:'temp_'+i,image_url})).reverse()})
      }
      if(path.endsWith('/documents')){
        assert.equal(JSON.parse(req.body).folder_token,'folder1')
        return ok({document:doc})
      }
      if(path.endsWith('/descendant')){
        const nodes=JSON.parse(req.body).children_id
        assert.deepEqual(nodes,['temp_0','temp_1','temp_2','temp_3'])
        return ok({block_id_relations:nodes.map((key,i)=>({temporary_block_id:key,block_id:'image_'+(mode==='conflicting node'?0:i)}))})
      }
      if(path.endsWith('/upload_all')){
        const n=uploadNumber(req)
        uploads.push(n)
        const response=ok({file_token:'media_'+(mode==='aliased media'?0:n)})
        return mode==='partial'?{...response,status:206}:response
      }
      if(req.method==='PATCH'){
        const node=path.split('/').at(-1)
        assert.ok(!writes.has(node))
        writes.set(node,JSON.parse(req.body).replace_image.token)
        return ok({})
      }
      if(path.endsWith('/'+id))return ok({document:doc})
      assert.ok(path.endsWith('/blocks'),path)
      const items=order.map((_,i)=>({block_id:'image_'+i,block_type:27,image:{token:writes.get('image_'+i)}}))
      if(damaged)[items[0].image,items[1].image]=[items[1].image,items[0].image]
      if(mode==='delayed'&&count('blocks')===1)items.pop()
      return ok({items})
    }})
    const access='fake-local-test'
    const target=await destination(client,'feishu',{access})
    const article=technicalPost(client,'feishu')
    const input={...article,access,destination:target,integrityVersion:1}
    const result=await client.deliver(input)
    client.assertHealthy()
    if(mode==='recheck'){
      assert.ok(result.error&&result.hasDraftId,JSON.stringify(result))
      await client.restart()
      const check=attempt=>client.deliver({...input,attempt,requireDraftId:true,verifyOnly:true,mediaDigest:'a'.repeat(64)})
      assert.match((await check('two')).error||'',/核对|图片/)
      damaged=false
      assert.equal((await check('three')).url,'https://www.feishu.cn/docx/'+id)
      assert.equal(writes.size,4)
      assert.equal(uploads.length,4)
    }else if(mode==='delayed'){
      assert.equal(result.url,'https://www.feishu.cn/docx/'+id,JSON.stringify(result))
      assert.deepEqual(order.map((_,i)=>writes.get('image_'+i)),order.map(n=>'media_'+n))
      assert.equal(count('blocks'),2)
      assert.equal(uploads.length,4)
    }else{
      assert.match(result.error||'',/图片|核对/,JSON.stringify(result))
      assert.equal(writes.size,mode==='aliased media'?1:0)
      assert.equal(uploads.length,mode==='partial'?1:mode==='aliased media'?2:0)
    }
    assert.equal(count('documents'),mode==='swapped'?0:1)
    assert.equal(count('descendant'),mode==='swapped'?0:1)
  })
}

for(const mode of ['private','aliased','switch','public','retry','recheck']){
  test('yuque / '+mode+' keeps the original private document and image order',async t=>{
    const uploads=[],changes=[],doc={id:123,book_id:11,public:0,status:0,draft_version:0,title,body_asl_draft:''}
    let article,creates=0,uid=1
    const client=await browserWriter(t,{origin:'https://www.yuque.com',
      pages:()=>'<script>document.cookie="yuque_ctoken=local-test; path=/"</script><main>知识库</main>',
      api(req){
        const path=req.url.pathname,ok=data=>({json:{code:0,data}})
        if(path==='/api/mine')return ok({id:uid})
        if(path==='/api/books')return ok([{id:11,name:'工作笔记',public:0,user_id:1},{id:22,name:'公开',public:1,user_id:1}])
        if(path==='/api/docs'){
          const created=JSON.parse(req.body)
          assert.deepEqual([created.book_id,created.public,created.status],[11,0,0])
          creates++
          return ok(mode==='public'?{...doc,public:1}:doc)
        }
        if(path==='/api/docs/123')return ok(doc)
        if(path==='/api/upload/attach'){
          assert.equal(req.url.searchParams.get('attachable_id'),'123')
          const n=uploadNumber(req)
          uploads.push(n)
          if(mode==='retry'&&uploads.length===2)return {status:502}
          return ok({url:'https://cdn.nlark.com/image-'+(mode==='aliased'?0:n)+'.png'+(mode==='aliased'?'?signature='+n:'')})
        }
        if(path==='/api/docs/convert'){
          const content=JSON.parse(req.body).content
          assert.deepEqual([...content.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),order)
          if(mode==='switch')uid=2
          let html=article.html
          article.images.forEach(({marker},i)=>{html=html.replaceAll(marker,'https://cdn.nlark.com/image-'+i+'.png')})
          return ok({content:html})
        }
        if(path==='/api/docs/123/content'){
          assert.equal(req.method,'PUT')
          const body=JSON.parse(req.body)
          changes.push(body)
          doc.body_asl_draft=body.body_asl
          if(mode==='recheck')doc.body_asl_draft=body.body_asl.replace(/image-([01])\.png/g,(_,i)=>'image-'+(1-Number(i))+'.png')
          return ok({id:123})
        }
        if(path==='/api/catalog_nodes')return ok([])
      }})
    const target=await destination(client,'yuque')
    assert.equal(target.id,'11')
    article={...technicalPost(client,'yuque'),destination:target,integrityVersion:1}
    let result=await client.deliver(article)
    if(mode==='recheck'){
      assert.ok(result.error&&result.hasDraftId,JSON.stringify(result))
      await client.restart()
      const check=attempt=>client.deliver({...article,attempt,requireDraftId:true,verifyOnly:true,mediaDigest:'c'.repeat(64)})
      assert.match((await check('two')).error||'',/图片/)
      doc.body_asl_draft=changes[0].body_asl.replaceAll('.png','.png?signature=renewed')
      result=await check('three')
    }
    if(mode==='retry'){
      assert.equal(result.canResumeYuque,true,JSON.stringify(result))
      assert.deepEqual(uploads,[0,1])
      assert.equal(changes.length,0)
      await client.restart()
      result=await client.deliver({...article,repair:true,requireDraftId:true,attempt:'2'})
    }
    client.assertHealthy()
    assert.equal(creates,1,JSON.stringify(result))
    if(mode==='retry'||mode==='private'||mode==='recheck'){
      assert.equal(result.url,'https://www.yuque.com/go/doc/123/edit',JSON.stringify(result))
      assert.deepEqual(uploads,mode==='retry'?[0,1,1,2]:[0,1,2])
      assert.equal(changes.length,1)
      assert.deepEqual([...changes[0].body_asl.matchAll(/image-(\d+)\.png/g)].map(m=>Number(m[1])),order)
    }else{
      assert.match(result.error||'',/已变更|重复|不符/,JSON.stringify(result))
      assert.equal(changes.length,0)
      assert.equal(uploads.length,mode==='aliased'?2:mode==='public'?0:3)
    }
  })
}
