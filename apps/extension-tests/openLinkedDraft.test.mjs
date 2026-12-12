import assert from 'node:assert/strict'
import test from 'node:test'
import {openLinkedDraft} from '../extension/openLinkedDraft.js'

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
