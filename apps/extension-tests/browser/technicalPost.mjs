import assert from 'node:assert/strict'

export const title='分发手记：核对原稿'
export const excerpt='一份技术稿的配图记录'
export const order=[0,1,2,1]
export const longOrder=[...order,3,4,5,6,7,8,9,10,11,1]
export const resumedUploads=[0,1,2,3,4,5,6,7,8,9,9,10,11]

export function technicalPost(client,platform,long=false){
  const images=client.pictures.slice(0,long?12:3).map(({source},i)=>({source,marker:'linkgoasset'+String(i+1).padStart(32,'0')}))
  const img=i=>'<img alt="" src="'+images[i].marker+'">'
  const md=i=>'![]('+images[i].marker+')'
  const rest=long?longOrder.slice(order.length):[]
  const paragraph=i=>'段落 '+(i+1)+'。'+'核对这篇技术稿的公式、配图和前后文字。'.repeat(60)
  const extraHTML=rest.map((n,i)=>'<p>'+paragraph(i)+'</p><p>'+img(n)+'</p>').join('')
  const extraMD=rest.map((n,i)=>paragraph(i)+'\n\n'+md(n)+'\n\n').join('')
  const html='<h2>步骤</h2><p>导入</p><table><tr><th>项目</th><th>说明</th></tr><tr><td>首图</td><td>'+
    img(0)+'</td></tr></table><h3>校对</h3><pre><code>if saved:\n    check()</code></pre><p>'+img(1)+img(2)+
    '</p><p><a href="https://example.org/reference">参考资料</a></p><p>'+img(1)+'</p>'+extraHTML+'<p>结束段落</p>'
  const markdown='## 步骤\n\n导入\n\n| 项目 | 说明 |\n| --- | --- |\n| 首图 | '+md(0)+' |\n\n### 校对\n\n~~~py\nif saved:\n    check()\n~~~\n\n'+
    md(1)+md(2)+'\n\n[参考资料](https://example.org/reference)\n\n'+md(1)+'\n\n'+extraMD+'结束段落'
  return {taskId:'tech-'+platform,platform,title,excerpt,images,markdown,html,...(['primebot','modelscope','aistudio'].includes(platform)?{cover:images[0].marker}:{})}
}
export function uploadNumber(req){
  const header=req.body.indexOf(Buffer.from('89504e470d0a1a0a','hex'))
  assert.ok(header>0)
  const i=req.body.readUInt32BE(header+16)-128
  assert.ok(i>=0&&i<16) // browserHarness generates 16 distinct PNGs
  return i
}

export function checkLongContent(body){
  assert.ok(body.length>10000)
  const indexes=[...body.matchAll(/段落 (\d+)。/g)].map(m=>Number(m[1]))
  assert.deepEqual(indexes,[1,2,3,4,5,6,7,8,9,10])
  assert.equal(body.match(/核对这篇技术稿/g)?.length,600)
}
