import assert from 'node:assert/strict'

export const title='七张配图与一个代码示例'
export const sourceOrigins={wechat:'https://mp.weixin.qq.com',csdn:'https://blog.csdn.net'}
const paths={wechat:'/s/local-test',csdn:'/writer/article/details/2839401'}
export const names={csdn:'CSDN',wechat:'微信公众号',juejin:'稀土掘金',zhihu:'知乎',infoq:'InfoQ',huawei:'华为云开发者社区',
  '51cto':'51CTO',oschina:'开源中国',tencent:'腾讯云开发者社区'}
export const paragraphs=['开头段落','图间说明','收尾段落']
export const positions=[0,1,2,3,4,5,6]
export const code='if ready:\n    write()\n\n    finish()'
export const reference='https://example.org/doc?a=1&b=2#step'

// Both public pages render the same article, with different code rows and
// lazy image attributes. The seven PNGs each have a different pixel width.
export function articleSite(platform,{stale=false,order=positions}={}){
  const wx=platform==='wechat'
  const imageHost=wx?'mmbiz.qpic.cn':'i-blog.csdnimg.cn'
  const heading=wx?'activity-name':'articleContentId'
  const root=wx?'js_content':'content_views'
  const snippet=wx?'<pre class="code-snippet__python"><code>if ready:</code><code>&nbsp;&nbsp;&nbsp;&nbsp;write()</code><code><br></code><code>&nbsp;&nbsp;&nbsp;&nbsp;finish()</code></pre>':
    '<pre><code class="language-python"><span class="token keyword">if</span> ready:\n    write()\n\n    finish()</code><span class="hljs-button">复制代码</span></pre>'
  function photo(index){
    const src='https://'+imageHost+'/image-'+order[index]+'.png?wx_fmt=png&amp;k='+order[index]
    const attrs=stale&&index===0?'data-original="#" src="'+src+'"':
      (wx?'data-src':'data-original')+'="'+src+'" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="'
    return '<figure><img alt="照片'+index+'" '+attrs+'><figcaption>图注'+index+'</figcaption></figure>'
  }
  return {origin:sourceOrigins[platform],imageHosts:[imageHost],pages:url=>{
    if(url.pathname!==paths[platform])return
    return '<h1 id="'+heading+'">'+title+'</h1><div id="'+root+'">'+
      photo(0)+'<p>'+paragraphs[0]+'，<a href="'+reference.replace('&','&amp;')+'">参考链接</a>。</p>'+
      photo(1)+photo(2)+'<h2>运行流程</h2>'+snippet+photo(3)+'<p>'+paragraphs[1]+'</p>'+
      photo(4)+photo(5)+photo(6)+'<p>'+paragraphs[2]+'</p></div>'
  }}
}

// Load the actual popup in a background test tab. Its activeTab query must
// see the public article. No test hook or direct workspace insertion.
export async function importArticle(app,platform){
  const popup=await app.context.newPage()
  const original=await app.context.newPage()
  const url=sourceOrigins[platform]+paths[platform]+'?scene=5&spm=tracking'
  await original.goto(url)
  await original.bringToFront()
  const before=await original.locator('body').innerHTML()
  await popup.goto(new URL('popup.html',app.page.url()).href)
  await popup.locator('#open:not([hidden]):enabled').waitFor({timeout:7000})
  assert.equal(await popup.locator('#open').textContent(),'导入到文章编辑器',await popup.locator('#summary').textContent())
  assert.equal(await popup.locator('#summary').textContent(),names[platform]+' · 7 张图片')
  const [editor]=await Promise.all([app.context.waitForEvent('page',{timeout:8000}),popup.locator('#open').evaluate(el=>el.click())])
  await editor.waitForURL(/#(?:import|editor)\//,{timeout:7000})
  assert.equal(await original.locator('body').innerHTML(),before)
  await original.close()
  await popup.close()
  const field=editor.getByLabel('文章标题')
  await field.waitFor({timeout:14000}).catch(async error=>{
    throw new Error((await editor.locator('body').innerText()).slice(0,450),{cause:error})
  })
  assert.match(editor.url(),/#editor\/source-/)
  assert.equal(await field.inputValue(),title)
  // CodeMirror virtualizes off-screen lines. Fit this short fixture in the
  // viewport while inspecting its visible Markdown, then use a laptop size.
  await editor.setViewportSize({width:1600,height:2300})
  await editor.locator('.md-source .cm-content').getByText('收尾段落').waitFor({timeout:5000})
  const markdown=await editor.locator('.md-source .cm-line').evaluateAll(rows=>rows.map(n=>n.textContent).join('\n'))
  await editor.setViewportSize({width:1480,height:960})
  assert.match(markdown,/图注0.*开头段落.*参考链接.*图注1.*图注2.*运行流程.*图注3.*图间说明.*图注4.*图注5.*图注6.*收尾段落/s)
  assert.ok(markdown.includes(code),markdown)
  assert.equal((markdown.match(/\/_linkgo\/files\/image\//g)||[]).length,7)
  assert.ok(markdown.includes(reference),markdown)
  assert.doesNotMatch(markdown,/tracking|复制代码|data:image|[?&]scene=5|qpic\.cn|csdnimg\.cn/)
  return editor
}

export async function pasteMarkdown(page,markdown,onAccess){
  page.setDefaultTimeout(12000)
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill(title)
  const field=page.locator('.md-source .cm-content')
  await field.click()
  await field.evaluate((el,source)=>{
    const data=new DataTransfer()
    data.setData('text/plain',source)
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))
  },markdown)
  if(onAccess)await onAccess()
  await field.getByText('末段核对',{exact:false}).first().waitFor()
}

export async function chooseTargets(editor,targets){
  for(const name of targets.map(id=>names[id]))await editor.locator('aside label.platform').getByText(name,{exact:true}).click()
  await editor.locator('aside .inspect-delivery').click()
  const review=editor.locator('dialog.review[open]')
  await review.waitFor()
  const submit=review.getByRole('button',{name:new RegExp('^(分发到 '+targets.length+' 个平台|确认转换并分发)$')})
  await submit.waitFor({timeout:5000}).catch(async e=>{throw Error(await review.innerText(),{cause:e})})
  await submit.click()
  await editor.locator('.delivery-status').nth(targets.length-1).waitFor()
}
