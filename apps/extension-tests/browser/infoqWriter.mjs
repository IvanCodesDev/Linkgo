import {browserWriter} from './browserHarness.mjs'

const origin='https://xie.infoq.cn'
const draft='/draft/31415'
export function infoqSite(options={}){
  let draftLoads=0
  return {origin,fixture:'./infoqFixture.js',options,pages:url=>{
    if(url.pathname==='/draftbox')return '<span>草稿箱</span> 暂无草稿 <button onclick="location.href=this.dataset.target" data-target="'+draft+'">立即创作</button>'
    if(url.pathname===draft){
      draftLoads++
      if(options.freezeFirst&&draftLoads===1)return '<main>准备写作页</main><script>console.log("writer:"+JSON.stringify({freeze:true}))</script>'
      return '<input placeholder="请输入标题"><main></main><button>保存草稿</button><script src="/writer.js"></script>'
    }
  }}
}
const writer=(t,options)=>browserWriter(t,infoqSite(options))

const article=(html,images)=>({platform:'infoq',title:'多图排版与代码',html,images})
const photo=i=>'<p><img src="picture-'+i+'"></p>'

export {origin,draft,article,photo,writer}
