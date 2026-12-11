import test from 'node:test'
import assert from 'node:assert/strict'
import {baijiahaoReceipt} from '../studio/src/tasks.ts'

test('restores only numbered Baijiahao receipts from historical task records',()=>{
  const prefix='百家号未确认保存，请先核对平台草稿箱。草稿编号 '
  const id='1880000000000000001'
  assert.deepEqual(baijiahaoReceipt(prefix+id+'。标题尚未加载','cover'),{
    state:'created',
    url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id,
    verificationWarning:'标题尚未加载',coverPlacement:'firstImage'
  })
  for(const message of ['未收到有效草稿编号','请求失败。草稿编号 '+id+'。',prefix+'0。',prefix+id+'0000000000。',prefix+id+'?bad=1。']){
    assert.equal(baijiahaoReceipt(message),undefined)
  }
})
