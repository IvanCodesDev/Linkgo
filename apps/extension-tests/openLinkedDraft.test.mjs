import assert from 'node:assert/strict'
import test from 'node:test'
import {openCreatorDraft} from '../extension/creatorDraft.js'
import {openRedDraft} from '../extension/socialDraft.js'
import {openLinkedDraft} from '../extension/openLinkedDraft.js'
import {draftLink} from '../extension/draftLinks.mjs'

test('community receipts round-trip through a specific editor without incidental query parameters',()=>{
  const links={
    oschina:'https://my.oschina.net/u/23/blog/ai-write/draft/167',
    baijiahao:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=1880000000000000001',
    toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=LOCAL1234567890123',
    volcengine:'https://developer.volcengine.com/articles/draft/23',
    primebot:'https://dev.primebot.com/submit/article?source=learn&edit=a_17-3',
    huawei:'https://huaweicloud.atomgit.com/creator/post?type=article&id=314',
    aliyun:'https://developer.aliyun.com/article/new?edit=22',
    csdn:'https://editor.csdn.net/md/?articleId=42',
    juejin:'https://juejin.cn/editor/drafts/1234567890123456789',
    tencent:'https://cloud.tencent.com/developer/article/write-new?draftId=xyz_1-2',
    '51cto':'https://blog.51cto.com/blogger/publish?did=123',
    infoq:'https://xie.infoq.cn/draft/123',
    zhihu:'https://zhuanlan.zhihu.com/p/12/edit'
  }
  for(const [platform,url] of Object.entries(links)){
    const suffix=(url.includes('?')?'&':'?')+'extra=unused#fragment'
    const {id,url:canonical}=draftLink(platform,url+suffix)
    assert.equal(canonical,url)
    assert.equal(draftLink(platform,canonical).id,id)
    assert.throws(()=>draftLink(platform,url.replace('https://','https://alice@')))
    assert.throws(()=>draftLink(platform,new URL(url).origin+'/login'))
    assert.throws(()=>draftLink(platform,'blob:'+url))
  }
  assert.equal(draftLink('tencent','https://developer.cloud.tencent.com/article/write-new/?draftId=xyz_1-2').url,links.tencent)
  assert.equal(draftLink('51cto','https://blog.51cto.com/blogger/draft/123').id,'123')
  assert.equal(draftLink('oschina',links.oschina.replace('ai-write','write')).url,links.oschina)
  assert.throws(()=>draftLink('csdn',links.csdn+'&articleId=2'))
  assert.throws(()=>draftLink('tencent',links.tencent+'&draftId=2'))
  assert.throws(()=>draftLink('juejin','https://juejin.cn/editor/drafts/0'))
  assert.throws(()=>draftLink('baijiahao',links.baijiahao.replace('news','video')))
})

test('Primebot opens one permanent foreground tab without waiting for editor initialization',async t=>{
  const tabs=[]
  globalThis.chrome={tabs:{create:async opts=>tabs.push(opts)}}
  t.after(()=>{delete globalThis.chrome})
  const url='https://dev.primebot.com/submit/article?source=learn&edit=a_17-3'
  assert.deepEqual(await openLinkedDraft('primebot',url+'&extra=unused',12),{opened:true})
  assert.deepEqual(tabs,[{windowId:12,url,active:true}])
  for(const invalid of [url.replace('dev.','other.'),url.split('&')[0],url+'/child',url.replace('dev.','alice@dev.')]){
    await assert.rejects(openLinkedDraft('primebot',invalid,12),/编辑地址/)
  }
  assert.equal(tabs.length,1)
})

test('summary results travel through all linked, column and local openers after the editor is visible',async t=>{
  const addresses={
    csdn:'https://editor.csdn.net/md/?articleId=123',
    tencent:'https://cloud.tencent.com/developer/article/write-new?draftId=abc',
    juejin:'https://juejin.cn/editor/drafts/123',
    primebot:'https://dev.primebot.com/submit/article?source=learn&edit=a_1',
    oschina:'https://my.oschina.net/u/23/blog/ai-write/draft/4',
    volcengine:'https://developer.volcengine.com/articles/draft/123',
    weibo:'https://card.weibo.com/article/v5/editor#/draft/123',
    bilibili:'https://member.bilibili.com/platform/upload/text/edit?aid=123',
    toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=123',
    huawei:'https://huaweicloud.atomgit.com/creator/post?type=article&id=123',
    aliyun:'https://developer.aliyun.com/article/new?edit=123',
    infoq:'https://xie.infoq.cn/draft/123',
    zhihu:'https://zhuanlan.zhihu.com/p/123/edit',
    douyin:'https://creator.douyin.com/creator-micro/content/post/article?creation_id=abc',
    xiaohongshu:'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
  }
  const title='多平台核对',excerpt='测试简介'
  const tabs=[],checks=[],removed=[]
  globalThis.chrome={
    storage:{local:{get:async key=>({[key]:{verified:true,title,url:addresses.douyin}})}},
    tabs:{
      create:async opts=>{
        const tab={id:tabs.length+1,windowId:5,status:'complete',...opts}
        tabs.push(tab)
        return tab
      },
      query:async()=>[],get:async id=>tabs[id-1],
      update:async(id,opts)=>Object.assign(tabs[id-1],opts),
      remove:async id=>removed.push(id)
    },
    scripting:{executeScript:async({func,target,args})=>{
      const tab=tabs[target.tabId-1]
      if(func.name==='watchExcerpt'){
        checks.push([tab.active,tab.url,...args])
        return [{result:{matches:false}}]
      }
      if(func.name==='editRich'){
        assert.equal(args[1],'open')
        return [{result:{opened:true}}]
      }
      assert.match(func.toString(),/document.querySelector/)
      return [{result:true}]
    }}
  }
  t.after(()=>{delete globalThis.chrome})
  await Promise.all(Object.entries(addresses).map(async([platform,url])=>{
    const result=platform==='douyin'?await openCreatorDraft(platform,'douyin-123',5,excerpt,'review'):
      platform==='xiaohongshu'?await openRedDraft('local-123',title,5,excerpt,'review'):
      await openLinkedDraft(platform,url,5,title,excerpt,'review')
    assert.equal(result.opened,true,platform)
    assert.equal(result.excerptMatches,false,platform)
  }))
  assert.deepEqual(removed,[])
  assert.equal(tabs.length,Object.keys(addresses).length)
  assert.equal(checks.length,tabs.length)
  for(const url of Object.values(addresses)){
    assert.deepEqual(checks.find(row=>row[1]===url),[true,url,url,title,excerpt,false,'review'])
  }
})

test('saved community drafts open directly and never inherit untrusted extra parameters',async t=>{
  const addresses={
    csdn:'https://editor.csdn.net/md/?articleId=42',
    tencent:'https://cloud.tencent.com/developer/article/write-new?draftId=xyz',
    juejin:'https://juejin.cn/editor/drafts/1234567890123456789'
  }
  const tabs=[]
  globalThis.chrome={tabs:{create:async opts=>tabs.push(opts)}}
  t.after(()=>{delete globalThis.chrome})
  for(const [platform,url] of Object.entries(addresses)){
    await openLinkedDraft(platform,url+(url.includes('?')?'&':'?')+'extra=unused',12)
    assert.deepEqual(tabs.pop(),{windowId:12,url,active:true})
  }
})
