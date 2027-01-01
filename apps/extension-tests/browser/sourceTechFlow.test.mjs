import test from 'node:test'
import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'
import {articleSite,importArticle,chooseTargets,title,positions,names} from './articleFlow.mjs'
import {infoqSite} from './infoqWriter.mjs'
import {huaweiSite} from './huaweiWriter.mjs'

const excerpt='原文导入后分发至两个不同的社区'
const platforms=['infoq','huawei']
function inspect(body,expected){
  assert.match(body,/图注0.*开头段落.*图注1.*图注2.*运行流程.*if ready:.*write\(\).*finish\(\).*图注3.*图间说明.*图注4.*图注5.*图注6.*收尾段落/s)
  assert.doesNotMatch(body,/blob:|data:image|_linkgo\/files|linkgoasset|qpic\.cn|csdnimg\.cn|复制代码|spm=tracking/)
  assert.deepEqual([...body.matchAll(/\/image-(\d+)\.png/g)].map(m=>Number(m[1])),expected)
}

for(const platform of ['csdn','wechat'])test(platform+' / from popup to concurrent InfoQ and Huawei Cloud drafts, including receipt reload',async t=>{
  const order=platform==='wechat'?[0,1,2,3,0,1,0]:positions
  const app=await browserWriter(t,{...articleSite(platform,{order}),options:{bundled:true,throttle:platform==='wechat'},
    otherSites:[infoqSite({nestedAction:true,needsFrame:true,rewrite:'renew'}),huaweiSite({mode:'late picker',sized:true})]})
  const editor=await importArticle(app,platform)
  editor.setDefaultTimeout(10000)
  await editor.getByLabel('文章简介',{exact:true}).fill(excerpt)
  await chooseTargets(editor,platforms)
  async function verify(){
    const states=editor.locator('.delivery-status')
    try{
      await states.filter({hasText:/^(已建稿|保存待确认|需要处理|需登录|平台拒绝|编辑器未就绪|简介待核对)$/}).nth(1).waitFor({timeout:150000})
      app.assertHealthy()
      assert.deepEqual(await states.allTextContents(),['已建稿','已建稿'])
    }catch(error){
      t.diagnostic(JSON.stringify({text:(await editor.locator('.delivery-list').innerText()).slice(0,600),
        pages:app.visits.slice(-12),uploads:app.events.filter(e=>'upload' in e),saves:app.events.filter(e=>e.saved).length}))
      throw error
    }
    for(const id of platforms){
      const row=editor.locator('.delivery-row').filter({hasText:names[id]})
      assert.equal(await row.getByText('打开草稿编辑页',{exact:true}).count(),1)
    }
    const saves=app.events.map(e=>e.saved).filter(Boolean)
    assert.equal(saves.length,2)
    const html=saves.find(item=>typeof item==='string')
    const article=saves.find(item=>typeof item==='object')
    assert.equal(article.title,title)
    assert.equal(article.excerpt,excerpt)
    inspect(html,order)
    inspect(article.markdown,order)
  }
  await verify()
  const count=app.events.filter(e=>'upload' in e).length
  await editor.reload()
  await verify()
  assert.equal(app.events.filter(e=>'upload' in e).length,count)
})
