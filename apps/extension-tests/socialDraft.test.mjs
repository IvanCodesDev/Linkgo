import assert from 'node:assert/strict'
import test from 'node:test'
import {socialDraft} from '../extension/socialDraft.js'

const zhihuUrl='https://zhuanlan.zhihu.com/p/34567/edit'
function zhihuWriter(t,store={},timer=fn=>queueMicrotask(fn)){
  const opened=[],modes=[],tabs=new Map()
  let redirect,writeError,receipt=zhihuUrl
  t.mock.method(globalThis,'setTimeout',timer)
  globalThis.chrome={
    tabs:{
      query:async()=>[],
      create:async({url,active})=>{
        assert.equal(active,false)
        const id=opened.push(url)
        tabs.set(id,redirect||url)
        return {id}
      },
      get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)
    },
    storage:{local:{get:async key=>key==null?{...store}:Object.fromEntries([key].flat().map(k=>[k,store[k]])),
      set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='zhihuSaveReceipt')return [{result:{url:receipt}}]
      assert.equal(func.name,'editRich')
      modes.push(args[1])
      if(args[1]==='verify'){
        assert.equal(args[4].url,zhihuUrl)
        return [{result:{ok:true}}]
      }
      return [{result:writeError?{error:writeError,pasted:true}:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'zhihu',taskId:'zhihu-photo',integrityVersion:1,title:'图文',html:'<p>原稿</p><img src="marker">',
    images:[{marker:'marker',source:'data:image/png;base64,AA=='}]}
  return {article,store,opened,modes,tabs,redirect:url=>{redirect=url},fail:message=>{writeError=message},receipt:url=>{receipt=url}}
}

const png='data:image/png;base64,AA=='
const second='data:image/png;base64,AQ=='
const pictures=[{marker:'aa',source:png},{marker:'bb',source:second}]
const tag='<img src="aa">'
for(const platform of ['infoq','zhihu']){
  function scenario(t){
    const writer=zhihuWriter(t,{},(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
    const script=chrome.scripting.executeScript
    const writes=[]
    chrome.scripting.executeScript=async options=>{
      const {func,args,target}=options
      if(func.name==='enterInfoq'){
        writer.tabs.set(target.tabId,'https://xie.infoq.cn/draft/442')
        return [{result:{ok:true}}]
      }
      if(func.name==='prepareToutiaoHtml')return [{result:writer.transform(args[0])}]
      if(func.name==='editRich'&&['write','repair'].includes(args[1]))writes.push(args)
      if(platform==='infoq')return [{result:{ok:true}}]
      return script(options)
    }
    writer.transform=text=>text
    const send=(html,images,extra={})=>socialDraft({...writer.article,platform,html,images,...extra},()=>{})
    return Object.assign(writer,{send,writes})
  }
  for(const [mode,html,images] of [
    ['missing',tag,[]],
    ['orphan',tag+'<p>bb</p>',pictures],
    ['comment',tag+'<!-- <img src="bb"> -->',pictures],
    ['duplicate markers',tag,[pictures[0],{...pictures[1],marker:'aa'}]],
    ['duplicate attributes','<img src="aa" src="bb">',pictures],
    ['nested attributes',"<p title=' src=\"bb\"'>aa</p>"+tag,pictures],
    ['unused image',tag,pictures],
    ['empty source','<img src="">',[]]
  ])test(platform+' do not paste '+mode,async t=>{
    const ctx=scenario(t)
    await assert.rejects(ctx.send(html,images),/图|标记/)
    assert.deepEqual(ctx.opened,[])
    assert.deepEqual(ctx.writes,[])
  })
  for(const [mode,html] of [
    ['normal',tag],
    ['comment','<!-- '+tag+' -->'+tag],
    ['single quote',"<img src='aa'>"],
    ['unquoted','<img src=aa>'],
    ['uppercase','<IMG SRC="aa">'],
    ['space around src','<img src = "aa">'],
    ['nested attribute',"<p title=' src=\"aa\"'>aa</p>"+tag],
    ['other element','<p src="aa">aa</p>'+tag],
  ])test(platform+' attach only to real image in '+mode,async t=>{
    const ctx=scenario(t)
    assert.ok((await ctx.send(html,[pictures[0]])).url)
    assert.equal(ctx.writes.length,1)
    const args=ctx.writes[0]
    assert.equal(args[3],html.replace(/(<img )src\s*=\s*(?:["']?aa["']?)>$/i,'$1src="'+png+'">'))
    assert.equal(args[5],undefined)
  })
  test(platform+' groups exclude quoted markers in HTML',async t=>{
    const ctx=scenario(t)
    const html="<p title=' src=\"aa\"'>aa</p>"+tag+'<img src="bb">'
    assert.ok((await ctx.send(html,pictures)).url)
    assert.deepEqual(ctx.writes[0][4]?.fileGroups,[0,1])
  })
  if(platform==='infoq'){
    for(const legacy of [false,true])test('InfoQ repairs only missing slots and skips the saved tail, legacy='+legacy,async t=>{
      const ctx=scenario(t)
      ctx.store['editor:infoq:zhihu-photo']='https://xie.infoq.cn/draft/442'
      const html=tag+'<p>说明</p><img src="bb">'+tag
      const before='<img src="aa"><p>说明</p><img><img>'
      ctx.transform=()=>before
      const files=legacy?[pictures[0],{marker:'bb',source:'expired'}]:[pictures[0]]
      const result=await ctx.send(html,files,{repair:true,imagesOnly:true,suffix:2})
      assert.ok(result.url)
      assert.equal(ctx.writes.length,1)
      assert.equal(ctx.writes[0][3],before.replace('aa',png))
      assert.equal(ctx.writes[0][5],undefined)
    })
    test('InfoQ refuses a changed picture sequence during heading conversion',async t=>{
      const ctx=scenario(t)
      const other='<img src="bb">'
      ctx.transform=()=>other+tag
      await assert.rejects(ctx.send(tag+other,pictures),/配图位置/)
      assert.deepEqual(ctx.writes,[])
    })
  }else{
    test('Zhihu does not fetch a standalone native cover mentioned only as text',async t=>{
      const ctx=scenario(t)
      const files=[pictures[0],{marker:'bb',source:'expired'}]
      assert.ok((await ctx.send(tag+'<p>bb</p>',files,{cover:'bb'})).url)
      assert.equal(ctx.writes[0][3],'<img src="'+png+'"><p>bb</p>')
    })
  }
}

test('Zhihu rechecks the original editor after a partial paste without a new write or local images',async t=>{
  const writer=zhihuWriter(t)
  const {article,store,opened,modes,tabs}=writer
  const origin='http://localhost:5176'
  const error='平台已接收部分内容，正文第 91 字起不符（P → FIGCAPTION，差异区间 2041 → 2437 字），请核对草稿箱'
  let receive
  const noop={addListener(){}}
  Object.assign(chrome.tabs,{onRemoved:noop,onUpdated:noop})
  chrome.windows={onRemoved:noop}
  chrome.runtime={onMessage:noop,onConnectExternal:noop,onMessageExternal:{addListener:fn=>{receive=fn}}}
  await import('../extension/worker.js?zhihuReadback')
  const send=(type,params=article)=>new Promise(resolve=>receive({...params,type},{origin,frameId:0},resolve))
  const run=async params=>{
    assert.deepEqual(await send('deliveryStart',params),{accepted:true})
    for(let i=0;i<20;i++){
      const {result}=await send('deliveryStatus')
      if(result)return result
      await new Promise(resolve=>setImmediate(resolve))
    }
    assert.fail('No terminal receipt')
  }
  writer.fail(error)
  assert.deepEqual(await run(article),{error,canCheckZhihu:true})
  assert.equal(store['editor:zhihu:zhihu-photo'],zhihuUrl)
  delete store['editor:zhihu:zhihu-photo']
  assert.deepEqual((await send('deliveryStatus')).result,{error,canCheckZhihu:false})
  store['editor:zhihu:zhihu-photo']=zhihuUrl
  const check={...article,verifyOnly:true,images:[{marker:'marker',source:''}]}
  const verified=await run(check)
  assert.equal(verified.url,zhihuUrl)
  assert.equal(verified.integrity.images,'positions')
  assert.deepEqual(opened,['https://zhuanlan.zhihu.com/write',zhihuUrl])
  assert.deepEqual(modes,['write','verify'])
  assert.equal(tabs.size,0)
})

for(const stage of ['pasted','assigned','detached','no order','normal']){
  test('Zhihu binds file equality to the actual private draft on '+stage,async t=>{
    const {article,store,tabs,redirect,fail}=zhihuWriter(t)
    const receipt='zhihu-order:'+article.taskId
    const order='a'.repeat(64)+'.'+'b'.repeat(64)+'.0,1,2'
    const calls=[]
    article.images=['A','A','B'].map((key,i)=>({marker:'input-'+i,source:'data:image/png;base64,'+btoa(key)}))
    article.html='<p>正文</p>'+article.images.map(img=>'<img src="'+img.marker+'">').join('')
    const execute=chrome.scripting.executeScript
    if(stage==='assigned')redirect(zhihuUrl)
    if(stage==='pasted'||stage==='assigned')fail('第 1、3 张配图指向同一地址，请核对草稿箱')
    chrome.scripting.executeScript=async options=>{
      const {args,func,target}=options
      if(func.name!=='editRich')return execute(options)
      calls.push(args[1])
      if(args[1]==='write'){
        if(stage==='detached'){
          tabs.set(target.tabId,zhihuUrl)
          throw Error('Frame was removed')
        }
        if(stage==='normal')return [{result:{ok:true,photoOrder:order}}]
      }else{
        assert.deepEqual(args[4].fileGroups,[0,0,2])
        assert.equal(args[4].photoOrder,stage==='normal'?order:undefined)
      }
      return execute(options)
    }
    const send=()=>socialDraft(article,()=>{})
    if(stage==='pasted'||stage==='assigned')await assert.rejects(send(),/配图指向同一地址/)
    else assert.equal((await send()).url,zhihuUrl)
    assert.equal(store[receipt]?.url,zhihuUrl)
    assert.deepEqual(store[receipt].fileGroups,[0,0,2])
    assert.doesNotMatch(JSON.stringify(store[receipt]),/data:image|base64|input-/)
    assert.equal((await socialDraft({...article,images:[],verifyOnly:true},()=>{})).url,zhihuUrl)
    assert.equal(calls.filter(mode=>mode==='write').length,1)
    assert.equal(calls.at(-1),'verify')
    assert.equal(tabs.size,0)
  })
}

test('Zhihu never records an unrelated origin as a recoverable editor after paste',async t=>{
  const writer=zhihuWriter(t)
  writer.fail('平台已接收部分内容，请核对草稿箱')
  writer.receipt('https://example.org/p/34567/edit')
  await assert.rejects(socialDraft(writer.article,()=>{}),/核对草稿箱/)
  assert.equal(writer.store['editor:zhihu:zhihu-photo'],undefined)
  await assert.rejects(socialDraft({...writer.article,verifyOnly:true},()=>{}),/地址/)
  assert.deepEqual(writer.opened,['https://zhuanlan.zhihu.com/write'])
})

for(const stage of ['write','receipt','detached','read','read twice','unrelated','pending','no id','changed']){
  test('Zhihu restores only a committed private draft on a missing reply: '+stage,async t=>{
    expirePage(t)
    const {article,opened,store,tabs}=zhihuWriter(t)
    const key='editor:zhihu:'+article.taskId
    const read=stage.startsWith('read')
    const write=stage!=='receipt'&&!read
    let writes=0,reads=0
    const get=chrome.tabs.get
    chrome.tabs.get=async id=>({...await get(id),...(stage==='pending'&&writes?{pendingUrl:zhihuUrl+'/other'}:{})})
    const original=chrome.scripting.executeScript
    if(read)store[key]=zhihuUrl
    chrome.scripting.executeScript=async options=>{
      const {target,args,func}=options
      if(func.name==='zhihuSaveReceipt')return stage==='receipt'?new Promise(()=>{}):original(options)
      if(args[1]==='verify'){
        reads++
        if(read&&(reads===1||stage==='read twice'))return new Promise(()=>{})
        if(stage==='changed')return [{result:{error:'知乎重开后内容不符，请核对草稿箱'}}]
        return original(options)
      }
      assert.equal(args[1],'write')
      writes++
      if(stage!=='no id')tabs.set(target.tabId,stage==='unrelated'?zhihuUrl.replace('zhihu.com','example.org'):zhihuUrl)
      if(stage==='detached')throw Error('Frame was removed')
      return write?new Promise(()=>{}):original(options)
    }
    const attempt=socialDraft({...article,verifyOnly:read},()=>{})
    if(['unrelated','pending','no id'].includes(stage)){
      await assert.rejects(attempt,/核对草稿箱/)
      assert.equal(store[key],undefined)
      assert.equal(reads,0)
    }else{
      if(stage==='read twice')await assert.rejects(attempt,/核对草稿箱/)
      else if(stage==='changed')await assert.rejects(attempt,/内容不符/)
      else assert.equal((await attempt).url,zhihuUrl)
      assert.equal(store[key],zhihuUrl)
      assert.equal(reads,read?2:1)
      assert.ok(opened.slice(read?0:1).every(url=>url===zhihuUrl))
    }
    assert.equal(writes,read?0:1)
    assert.equal(tabs.size,0)
  })
}

test('Zhihu ignores frozen and off-domain prerequisite tabs and tolerates a stalled unrelated check',async t=>{
  expirePage(t)
  const {article}=zhihuWriter(t)
  chrome.tabs.query=async()=>[{id:11,url:zhihuUrl,frozen:true},{id:12,url:zhihuUrl,discarded:true},
    {id:13,url:'https://example.org/write'},{id:14,url:zhihuUrl,pendingUrl:zhihuUrl},{id:15,url:zhihuUrl}]
  const script=chrome.scripting.executeScript,probes=[]
  chrome.scripting.executeScript=async options=>{
    if(options.target.tabId>=11){probes.push(options.target.tabId);return new Promise(()=>{})}
    return script(options)
  }
  assert.equal((await socialDraft(article,()=>{})).url,zhihuUrl)
  assert.deepEqual(probes,[15])
})

test('Zhihu verifies a fresh draft on a second page and keeps subsequent retries read-only',async t=>{
  const {article,opened,modes}=zhihuWriter(t)
  assert.deepEqual(await socialDraft(article,()=>{}),{url:zhihuUrl})
  assert.deepEqual(await socialDraft({...article,confirmedNoDraft:true},()=>{}),{url:zhihuUrl})
  assert.deepEqual(opened,['https://zhuanlan.zhihu.com/write',zhihuUrl,zhihuUrl])
  assert.deepEqual(modes,['write','verify','verify'])
})

test('Zhihu refuses missing, unrelated and redirected editor addresses on readback',async t=>{
  const {article,store,opened,modes,redirect}=zhihuWriter(t)
  const check=()=>socialDraft({...article,verifyOnly:true},()=>{})
  await assert.rejects(check(),/地址/)
  store['editor:zhihu:zhihu-photo']='https://example.org/p/34567/edit'
  await assert.rejects(check(),/地址/)
  assert.deepEqual(opened,[])
  delete store['editor:zhihu:zhihu-photo']
  store['draft:zhihu:zhihu-photo']='34567'
  redirect(zhihuUrl.replace('34567','99999'))
  await assert.rejects(check(),/指定草稿/)
  assert.deepEqual(modes,[])
  assert.equal(store['editor:zhihu:zhihu-photo'],undefined)
  redirect(null)
  assert.deepEqual(await check(),{url:zhihuUrl})
  assert.deepEqual(modes,['verify'])
})

for(const lost of ['missing','removed','redirect','same','readRedirect'])test('InfoQ preserves a single creation click when navigation loses the return value: '+lost,async t=>{
  const url='https://xie.infoq.cn/draft/915'
  const tabs=new Map(),calls=[],store={}
  let id=0,prepared=0,checks=0
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
  globalThis.chrome={
    tabs:{create:async options=>{tabs.set(++id,options.url);return {id}},get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)},
    storage:{local:{get:async()=>store,set:async patch=>Object.assign(store,patch)}},
    scripting:{executeScript:async({target,func,args})=>{
      if(func.name==='enterInfoq'){
        calls.push('create')
        if(lost!=='same')tabs.set(target.tabId,lost==='redirect'?'https://example.org/draft/915':url)
        if(lost==='removed')throw Error('Frame with ID 0 was removed.')
        return [{}]
      }
      assert.equal(tabs.get(target.tabId),url)
      if(func.name==='prepareToutiaoHtml'){
        if(!prepared++)throw Error('Document was unloaded')
        return [{result:args[0]}]
      }
      assert.equal(func.name,'editRich')
      calls.push(args[1])
      if(args[1]==='verify'&&!checks++){
        if(lost==='readRedirect')tabs.set(target.tabId,url+'0')
        return [{}]
      }
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const run=socialDraft({platform:'infoq',taskId:'nav',title:'示例',html:'<p>正文</p>',images:[]},()=>{})
  if(lost==='redirect'||lost==='same'){
    await assert.rejects(run,/未收到编辑器确认/)
    assert.deepEqual(calls,['create'])
    assert.deepEqual(store,{})
  }else{
    assert.deepEqual(await run,{url})
    assert.deepEqual(calls,['create','write','verify','verify'])
    assert.equal(store['editor:infoq:nav'],url)
    assert.equal(prepared,2)
  }
  assert.equal(tabs.size,0)
})

test('InfoQ reports slow readback and retries the same URL without repeating the write',async t=>{
  const url='https://xie.infoq.cn/draft/442'
  const tabs=new Map(),modes=[],labels=[]
  let id=0,probe
  t.mock.method(globalThis,'setTimeout',(cb,ms)=>{
    if(ms===2000)probe=cb
    else if(ms>=100000)return
    else queueMicrotask(cb)
  })
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml'){
        assert.equal(args[0],article.html)
        return [{result:args[0]}]
      }
      assert.equal(tabs.get(target.tabId),url)
      if(func.name==='uploadedPictureCount')return [{result:1}]
      assert.equal(func.name,'editRich')
      if(args[1]==='write')assert.match(args[3],/data:image\/png;base64,AA==/)
      else assert.equal(args[3],article.html)
      modes.push(args[1])
      await probe()
      return [{result:modes.length===2?{error:'图片还未就绪'}:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'slow',title:'配图',html:'<img src="abc"><p>段落</p>',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  assert.deepEqual(await socialDraft(article,(_,label)=>labels.push(label)),{url})
  assert.deepEqual(modes,['write','verify','verify'])
  assert.ok(labels.includes('载入正文图片 1/1'))
  assert.ok(labels.includes('第 1 次核对 InfoQ 草稿，已载入配图 1/1'))
  assert.ok(labels.includes('重开并核对 InfoQ 草稿（2/3）'))
  assert.equal(tabs.size,0)
})

test('InfoQ preserves only file equality across a lost response, suffix repair and a file-free restart',async t=>{
  const url='https://xie.infoq.cn/draft/778',key='infoq-order:grouped'
  const tabs=new Map(),store={},calls=[]
  let id=0
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
  const proof={count:1,digest:'f'.repeat(64)}
  const order='a'.repeat(64)+'.'+'b'.repeat(64)+'.0,0,2'
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>store,set:async patch=>Object.assign(store,structuredClone(patch))}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      calls.push(args[1])
      assert.deepEqual(store[key]?.fileGroups,[0,0,2])
      assert.doesNotMatch(JSON.stringify(store),/base64|picture-|data:image/)
      if(args[1]==='write')throw Error('Frame with ID 0 was removed.')
      assert.deepEqual(args[4].fileGroups,[0,0,2])
      if(calls.length===2)return [{result:{error:'重开草稿后已确认尾部配图（1/3），请核对草稿箱',suffixProof:proof}}]
      if(args[1]==='repair'){
        assert.deepEqual(args[4].suffixProof,proof)
        return [{result:{ok:true,photoOrder:order}}]
      }
      assert.equal(args[4].photoOrder,order)
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const images=['A','A','B'].map((s,i)=>({marker:'picture-'+i,source:'data:image/png;base64,'+btoa(s)}))
  const html=images.map(img=>'<p>图</p><img src="'+img.marker+'">').join('')
  const article={platform:'infoq',taskId:'grouped',title:'三张图',html,images}
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(await socialDraft({...article,verifyOnly:true,images:[]},()=>{}),{url})
  assert.deepEqual(calls,['write','verify','repair','verify','verify'])
  assert.equal(tabs.size,0)
})

for(const failure of ['frozen','detached','partial','redirect','verifyTimeout','incomplete','queue','blur','caret']){
  test('InfoQ lost response reopens only the exact draft and never posts again: '+failure,async t=>{
    const url='https://xie.infoq.cn/draft/773'
    const tabs=new Map(),store={},calls=[],opened=[]
    let timeout,probe
    t.mock.method(globalThis,'setTimeout',(fn,ms)=>{
      if(ms===2000)probe=fn
      else if(ms>=100000)timeout=fn
      else queueMicrotask(fn)
    })
    globalThis.chrome={
      tabs:{
        create:async opts=>{
          assert.equal(tabs.size,0)
          const id=opened.push(opts.url)
          tabs.set(id,opts.url)
          return {id}
        },
        get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)
      },
      storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
      scripting:{executeScript:async({func,args,target})=>{
        if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
        if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
        if(func.name==='uploadedPictureCount')return [{result:1}]
        assert.equal(func.name,'editRich')
        calls.push(args[1])
        if(args[1]==='write'){
          if(failure==='redirect')store['editor:infoq:lost']=url+'9'
          if(failure==='frozen'){
            const first=timeout
            await probe()
            assert.notEqual(first,timeout)
            const second=timeout
            await probe()
            assert.equal(second,timeout)
            timeout()
            return new Promise(()=>{})
          }
          if(failure==='detached')throw new Error('Frame with ID 0 was removed.')
          if(failure==='blur')return [{result:{error:'InfoQ 保存时编辑器正在重载，请核对草稿箱'}}]
          if(failure==='caret')return [{result:{error:'InfoQ 第 1/2 张图片插入前光标已移动，已停止插图，请核对草稿箱'}}]
          if(failure==='queue')return [{result:{error:'InfoQ 仍在上传图片（7/9），尚未确认保存，请核对草稿箱'}}]
          return [{}]
        }
        if(failure==='incomplete')return [{result:{ok:false}}]
        if(failure==='verifyTimeout'){timeout();return new Promise(()=>{})}
        if(failure==='partial'||failure==='caret')return [{result:{error:'重开草稿后已确认尾部配图（1/2），请核对草稿箱'}}]
        return [{result:{ok:true}}]
      }}
    }
    t.after(()=>delete globalThis.chrome)
    const article={platform:'infoq',taskId:'lost',title:'多图',html:'<p>段落</p><img src="abc">'.repeat(2),
      images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
    const run=socialDraft(article,()=>{})
    if(failure==='redirect')await assert.rejects(run,/原稿地址已变化/)
    else if(failure==='partial'||failure==='caret')await assert.rejects(run,/已确认尾部配图/)
    else if(failure==='verifyTimeout')await assert.rejects(run,/核对超时/)
    else if(failure==='incomplete')await assert.rejects(run,/未收到编辑器确认/)
    else assert.deepEqual(await run,{url})
    assert.deepEqual(calls,failure==='redirect'?['write']:['write','verify'])
    assert.deepEqual(opened,['https://xie.infoq.cn/draftbox',...failure==='redirect'?[]:[url]])
    assert.equal(tabs.size,0)
  })
}

for(const condition of ['before write','twice','verify','moved tab','moved receipt','different draft','creation','no address','summary']){
  test('InfoQ bounds a frozen page and keeps the original address on '+condition,async t=>{
    const box='https://xie.infoq.cn/draftbox',url='https://xie.infoq.cn/draft/902'
    const key='editor:infoq:paused'
    const store=condition==='verify'?{[key]:url}:{}
    const opened=[],calls=[],tabs=new Map()
    let prepared=0
    const native=setTimeout,clocks=[]
    t.mock.method(globalThis,'setTimeout',(fn,ms)=>{if(ms<2000)queueMicrotask(fn)})
    t.mock.method(AbortSignal,'timeout',ms=>{
      const signal=new AbortController()
      clocks.push(ms)
      native(()=>signal.abort(),1)
      return signal.signal
    })
    const frozen=()=>new Promise(()=>{})
    globalThis.chrome={
      tabs:{
        create:async opts=>{
          assert.equal(opts.active,false)
          // The successful writer stays open during its fresh readback.
          // Only its frozen predecessor must have been closed first.
          assert.equal(tabs.size,Number(calls.includes('write')))
          const id=opened.push(opts.url)
          assert.ok(id<=3)
          tabs.set(id,condition==='different draft'&&id===2?url+'9':opts.url)
          return {id}
        },
        get:async id=>({url:tabs.get(id)}),remove:async id=>tabs.delete(id)
      },
      storage:{local:{get:async()=>store,set:async patch=>Object.assign(store,patch)}},
      scripting:{executeScript:async({target,func,args})=>{
        if(func.name==='enterInfoq'){
          calls.push('create')
          if(condition==='no address')return frozen()
          tabs.set(target.tabId,url)
          return condition==='creation'?frozen():[{result:{started:true}}]
        }
        assert.equal(tabs.get(target.tabId),url)
        if(func.name==='prepareToutiaoHtml'){
          assert.equal(args[3],true)
          if(condition==='moved tab')tabs.set(target.tabId,url+'1')
          if(condition==='moved receipt')store[key]=url+'1'
          if(condition==='twice'||!['creation','summary'].includes(condition)&&!prepared++)return frozen()
          return [{result:args[0]}]
        }
        if(func.name==='watchExcerpt'){
          calls.push('summary')
          return frozen()
        }
        assert.equal(func.name,'editRich')
        calls.push(args[1])
        return [{result:{ok:true}}]
      }}
    }
    t.after(()=>delete globalThis.chrome)
    const run=socialDraft({platform:'infoq',taskId:'paused',title:'多图',html:'<p>原始正文</p>',images:[],
      verifyOnly:condition==='verify',excerpt:condition==='summary'?'测试简介':''},()=>{})
    if(['before write','verify','creation'].includes(condition)){
      assert.deepEqual(await run,{url})
      assert.deepEqual(calls,condition==='verify'?['verify']:['create','write','verify'])
    }else{
      await assert.rejects(run,/原稿地址|指定草稿|尚未响应|未收到编辑器确认|未响应/)
      assert.deepEqual(calls,condition==='summary'?['create','summary']:['create'])
    }
    assert.equal(tabs.size,0)
    assert.equal(opened.filter(v=>v===box).length,Number(condition!=='verify'))
    const repeats={'before write':2,verify:2,creation:1,twice:1,'different draft':1}
    assert.equal(opened.filter(v=>v===url).length,repeats[condition]||0)
    assert.ok(clocks.length)
  })
}

for(const slash of [true,false])test('InfoQ retains the bound photo order across a trailing slash redirect, stored='+slash,async t=>{
  const address='https://xie.infoq.cn/draft/405',saved=address+(slash?'/':''),redirect=address+(slash?'':'/')
  const order='a'.repeat(64)+'.'+'b'.repeat(64)
  const store={'editor:infoq:slash':saved,'infoq-order:slash':order}
  const html='<img src="a"><img src="b"><p>结尾</p>'
  const reads=[]
  globalThis.chrome={
    tabs:{create:async opts=>{assert.equal(opts.url,saved);return {id:1}},get:async()=>({url:redirect}),remove:async()=>{}},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      reads.push(args)
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const request={platform:'infoq',taskId:'slash',title:'图文',html,images:[],verifyOnly:true}
  assert.equal((await socialDraft(request,()=>{})).url,saved)
  assert.deepEqual(reads,[['infoq','verify','图文',html,{url:saved,photoOrder:order}]])
  assert.equal(store['editor:infoq:slash'],saved)
  chrome.tabs.get=async()=>({url:redirect.replace('405','406')})
  await assert.rejects(socialDraft(request,()=>{}),/未打开指定草稿/)
  assert.equal(reads.length,1)
})

test('InfoQ readback uses one existing draft and no source files',async t=>{
  const url='https://xie.infoq.cn/draft/33'
  const store={'editor:infoq:old':url}
  const html='<img src="marker"><p>末段</p>'
  const calls=[]
  globalThis.chrome={
    tabs:{create:async opts=>{assert.deepEqual(opts,{url,active:false});calls.push('open');return {id:1}},
      get:async()=>({url}),remove:async()=>{calls.push('close')}},
    storage:{local:{get:async()=>store,set:async v=>assert.deepEqual(v,store)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      assert.deepEqual(args,['infoq','verify','示例',html,{url}])
      calls.push(args[1])
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'old',title:'示例',html,images:[{marker:'marker',source:''}],verifyOnly:true}
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(calls,['open','verify','close'])
})

test('InfoQ retries read the recorded draft before any write, even after a no-draft confirmation',async t=>{
  const url='https://xie.infoq.cn/draft/42'
  const store={'editor:infoq:partial':url}
  const modes=[]
  let error
  globalThis.chrome={
    tabs:{create:async opts=>{assert.equal(opts.url,url);return {id:1}},get:async()=>({url}),remove:async()=>{}},
    storage:{local:{get:async()=>store,set:async values=>assert.deepEqual(values,store)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      modes.push(args[1])
      assert.equal(args[4].url,url)
      return [{result:error?{error}:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'partial',title:'原稿',html:'<p>段落</p><img src="abc">'.repeat(12),
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  error='重开草稿后已确认尾部配图（9/12），请核对草稿箱'
  await assert.rejects(socialDraft(article,()=>{}),{message:error})
  error='InfoQ 重开后文章标题不符，请核对草稿箱'
  await assert.rejects(socialDraft({...article,confirmedNoDraft:true},()=>{}),{message:error})
  error='InfoQ 重开后标题和正文均为空，未确认保存，请核对草稿箱'
  await assert.rejects(socialDraft({...article,verifyOnly:true},()=>{}),{message:error})
  error=undefined
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(modes,['verify','verify','verify','verify'])
  article.images[0].source=''
  assert.deepEqual(await socialDraft({...article,confirmedNoDraft:true},()=>{}),{url})
  store['editor:infoq:partial']='https://example.org/draft/42'
  await assert.rejects(socialDraft(article,()=>{}),/原稿地址无效/)
  assert.deepEqual(modes,['verify','verify','verify','verify','verify'])
})

function longArticle(t,read,imageCount=2){
  const store={},modes=[],events=[]
  const url='https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
  globalThis.chrome={
    tabs:{create:async()=>({id:events.push('create')}),get:async()=>({url}),remove:async()=>{events.push('close')}},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args})=>{
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      if(func.name==='saveLongArticle'){events.push('stage');return [{result:{staged:true}}]}
      if(func.name!=='editRich')return [{result:0}]
      const [,mode,,html,saved]=args
      modes.push(mode)
      events.push(mode)
      if(html&&mode==='recover')assert.equal(html.match(/<img /g).length,imageCount)
      else if(html)assert.equal(html.match(/data:image/g).length,imageCount)
      else assert.equal(mode,'recover')
      return [{result:read(mode,saved)}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'xiaohongshu',taskId:'red1',title:'两处用图',html:'<img src="abc"><p>中间</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  return {article,store,modes,events,send:(verifyOnly,repair=false)=>socialDraft({...article,verifyOnly,repair},()=>{})}
}

function expirePage(t){
  t.mock.method(AbortSignal,'timeout',()=>{
    const controller=new AbortController()
    setImmediate(()=>controller.abort())
    return controller.signal
  })
}

test('XHS rechecks a saved article on ordinary retry even after the source picture is unavailable',async t=>{
  const receipt={uid:'same',hash:'v2:sample',imageCount:2}
  const run=longArticle(t,(mode,saved)=>{
    assert.equal(mode,'recover')
    assert.deepEqual(saved,receipt)
    return {opened:true,...receipt}
  })
  run.store['red-editor:red1']=receipt
  run.article.images[0].source=''
  assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
  assert.deepEqual(run.events,['create','recover','close'])
})
for(const situation of ['frozen','read frozen','detached','card missing','denied','switched']){
  test('XHS reopens only the recorded private draft on '+situation,async t=>{
    expirePage(t)
    const receipt={uid:'same',hash:'v2:sample',imageCount:2}
    const run=longArticle(t,(mode,saved)=>{
      if(mode==='write')return {ready:true,...receipt}
      assert.equal(mode,'recover')
      assert.equal(saved.hash,receipt.hash)
      return {opened:true,...receipt,...(situation==='switched'?{uid:'other'}:{})}
    })
    const call=chrome.scripting.executeScript
    let stages=0,reads=0
    chrome.scripting.executeScript=async options=>{
      if(options.func.name==='saveLongArticle'){
        stages++
        if(situation==='detached')throw Error('Frame was removed')
        if(situation==='card missing')return [{result:{error:'小红书已执行暂存，未收到草稿卡片，请核对草稿箱'}}]
        if(situation==='denied')return [{result:{error:'小红书暂存按钮用途不明确，已停止暂存，请核对草稿箱'}}]
        if(situation!=='read frozen')return new Promise(()=>{})
      }
      if(options.args?.[1]==='recover'&&++reads===1&&situation==='read frozen')return new Promise(()=>{})
      return call(options)
    }
    if(situation==='denied'||situation==='switched'){
      await assert.rejects(run.send(false),situation==='denied'?/用途不明确/:/未确认草稿正文/)
      assert.equal(run.store['red-editor:red1'].pending,true)
    }else{
      assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
      assert.deepEqual(run.store['red-editor:red1'],receipt)
    }
    assert.equal(stages,1)
    assert.equal(reads,situation==='denied'?0:situation==='read frozen'?2:1)
    assert.equal(run.modes.filter(m=>m==='write').length,1)
    if(situation!=='denied')assert.ok(run.events.indexOf('recover')>run.events.indexOf('close'))
  })
}

test('XHS continues a stalled fresh paste once from its own pending receipt',async t=>{
  const receipt={uid:'same',hash:'v2:sample',imageCount:2}
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write')return {...receipt,interrupted:true,message:'平台仍在上传',inserted:1}
    if(mode==='repair'){
      assert.deepEqual(saved,{...receipt,inserted:1,pending:true})
      return {...receipt,ready:true,insertedNow:1}
    }
    return {...receipt,opened:true}
  })
  assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
  assert.deepEqual(run.modes,['write','repair','recover'])
})

for(const stalled of [true,false])test('XHS only continues an increasing image suffix on the same article, stalled='+stalled,async t=>{
  const receipt={uid:'same',hash:'v2:test',imageCount:4}
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='recover')return {...receipt,opened:true}
    if(saved?.inserted===3)return {...receipt,ready:true,insertedNow:1}
    const inserted=saved&&!stalled?saved.inserted+1:1
    return {...receipt,interrupted:true,message:'平台提示图片上传失败',inserted}
  },4)
  run.article.html=run.article.html.repeat(2)
  if(stalled){
    await assert.rejects(run.send(false),/可继续补齐配图/)
    assert.deepEqual(run.modes,['write','repair'])
    assert.ok(!run.events.includes('stage'))
  }else{
    assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
    assert.deepEqual(run.modes,['write','repair','repair','repair','recover'])
    assert.equal(run.events.filter(e=>e==='stage').length,1)
  }
})

for(const state of ['图片状态未稳定','平台仍在上传 0/1','仍为临时预览'])
test('InfoQ continues only the verified suffix after '+state+' without pasting twice',async t=>{
  const store={},tabs=new Map(),calls=[],url='https://xie.infoq.cn/draft/42'
  let id=0
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(func.name,'editRich')
      assert.equal(tabs.get(target.tabId),url)
      calls.push(args[1])
      if(args[1]==='write')return [{result:{error:'InfoQ 第 1/2 张图片未确认上传或位置（'+state+'），请核对草稿箱'}}]
      const suffixProof={count:1,digest:'1'.repeat(64)}
      if(calls.length===2)return [{result:{error:'重开草稿后已确认尾部配图（1/2），请核对草稿箱',suffixProof}}]
      if(args[1]==='repair')assert.deepEqual(args[4],{url,imagesOnly:true,suffix:1,suffixProof})
      return [{result:{ok:true}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'info1',title:'两图',html:'<img src="abc"><p>中段</p><img src="abc">',
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  assert.deepEqual(await socialDraft(article,()=>{}),{url})
  assert.deepEqual(calls,['write','verify','repair','verify'])
  assert.equal(tabs.size,0)
})

for(const stalled of [false,true])test('InfoQ rechecks the same draft after a second stall, no progress='+stalled,async t=>{
  const store={},tabs=new Map(),calls=[],url='https://xie.infoq.cn/draft/514'
  let id=0,checks=0
  globalThis.chrome={
    tabs:{create:async opts=>{tabs.set(++id,opts.url);return {id}},get:async i=>({url:tabs.get(i)}),remove:async i=>tabs.delete(i)},
    storage:{local:{get:async()=>store,set:async values=>Object.assign(store,values)}},
    scripting:{executeScript:async({func,args,target})=>{
      if(func.name==='enterInfoq'){tabs.set(target.tabId,url);return [{result:{ok:true}}]}
      if(func.name==='prepareToutiaoHtml')return [{result:args[0]}]
      assert.equal(tabs.get(target.tabId),url)
      const mode=args[1]
      calls.push(mode)
      if(mode==='verify'){
        if(++checks>2)return [{result:{ok:true}}]
        const count=checks===1||stalled?6:10
        return [{result:{error:'重开草稿后已确认尾部配图（'+count+'/13），请核对草稿箱',suffixProof:{count,digest:'a'.repeat(64)}}}]
      }
      if(mode==='repair'){
        const count=checks===1?6:10
        assert.deepEqual(args[4],{url,imagesOnly:true,suffix:count,suffixProof:{count,digest:'a'.repeat(64)}})
        if(checks===2)return [{result:{ok:true}}]
      }
      return [{result:{error:'InfoQ 第 2/13 张图片未确认上传或位置（平台仍在上传 0/1），请核对草稿箱'}}]
    }}
  }
  t.after(()=>delete globalThis.chrome)
  const article={platform:'infoq',taskId:'info2',title:'多次暂停',html:'<p>段落</p><img src="abc">'.repeat(13),
    images:[{marker:'abc',source:'data:image/png;base64,AA=='}]}
  const result=socialDraft(article,()=>{})
  if(stalled)await assert.rejects(result,/尾部配图/)
  else assert.deepEqual(await result,{url})
  assert.deepEqual(calls,['write','verify','repair','verify',...stalled?[]:['repair','verify']])
  assert.equal(tabs.size,0)
})

test('XHS checks expired image slots without source files and never repairs without a receipt',async t=>{
  const run=longArticle(t,mode=>{
    assert.equal(mode,'recover')
    return {error:'小红书重开后图片仍未载入，请核对草稿箱'}
  })
  await assert.rejects(run.send(false,true),/缺少小红书原稿配图回执/)
  assert.deepEqual(run.events,[])
  run.article.images[0].source=''
  await assert.rejects(run.send(true),/图片仍未载入/)
  assert.deepEqual(run.events,['create','recover','close'])
  assert.deepEqual(run.store,{})
})

test('long article requires a re-opened matching draft and recovers without another write',async t=>{
  const receipt={uid:'user',hash:'verified',imageCount:2}
  const run=longArticle(t,(mode,saved)=>{
    assert.deepEqual(saved,mode==='write'?null:receipt)
    return {opened:true,...receipt}
  })
  assert.deepEqual(await run.send(false),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  await run.send(false)
  assert.deepEqual(run.modes,['write','recover'])
})

test('long article closes the original tab before readback and only repairs the same receipt',async t=>{
  const receipt={uid:'user',hash:'verified',imageCount:13}
  let broken=true
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write'||mode==='repair')return {ready:true,...receipt}
    assert.equal(saved.uid,receipt.uid)
    return broken?{error:'小红书重开后图片仍未载入（已加载 0/13 张），请核对草稿箱'}:{opened:true,...receipt}
  })
  await assert.rejects(run.send(false),/0\/13/)
  assert.deepEqual(run.events,['create','write','stage','close','create','recover','close'])
  assert.deepEqual(run.store['red-editor:red1'],{...receipt,pending:true})
  await assert.rejects(run.send(false),/0\/13/)
  await assert.rejects(run.send(true,true),/指定草稿/)
  broken=false
  assert.deepEqual(await run.send(false,true),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  assert.deepEqual(run.modes,['write','recover','recover','repair','recover'])
})

test('a different account or missing pictures after staging are not proof of save',async t=>{
  const run=longArticle(t,mode=>mode==='write'?{ready:true,uid:'one',hash:'expected',imageCount:2}:
    {opened:true,uid:'two',hash:'expected',imageCount:1})
  await assert.rejects(run.send(false),/未确认草稿正文/)
  assert.equal(run.store['red-editor:red1'].pending,true)
})

test('an interrupted long article keeps a minimal checkpoint until explicit repair and fresh readback',async t=>{
  const receipt={uid:'one',hash:'v2:expected',imageCount:2}
  const checkpoint={...receipt,inserted:1,pending:true}
  let repaired=false
  const run=longArticle(t,(mode,saved)=>{
    if(mode==='write')return {...receipt,interrupted:true,message:'第 1 张图片上传超时',inserted:1,html:'not persisted'}
    if(mode==='repair'){
      assert.deepEqual(saved,checkpoint)
      repaired=true
      return {ready:true,...receipt}
    }
    if(!repaired)return {error:'部分图片未加载，请核对草稿箱'}
    return {opened:true,...receipt}
  })
  await assert.rejects(run.send(false),/可继续补齐配图/)
  assert.deepEqual(run.store['red-editor:red1'],checkpoint)
  assert.ok(!run.events.includes('stage'))
  await assert.rejects(run.send(false),/部分图片未加载/)
  assert.deepEqual(run.store['red-editor:red1'],checkpoint)
  assert.deepEqual(await run.send(false,true),{mediaId:'local-red1'})
  assert.deepEqual(run.store['red-editor:red1'],receipt)
  assert.deepEqual(run.modes,['write','recover','repair','recover'])
  assert.equal(run.events.filter(e=>e==='stage').length,1)
})

test('long article never claims an interrupted image upload or an unconfirmed save',async t=>{
  const run=longArticle(t,mode=>mode==='write'?{error:'图片加载失败，请核对草稿箱'}:{opened:true})
  await assert.rejects(run.send(false),/图片加载失败/)
  await assert.rejects(run.send(true),/未确认草稿正文/)
  assert.deepEqual(run.modes,['write','recover'])
  assert.deepEqual(run.store,{})
})
