import {browserWriter} from './browserHarness.mjs'

const origin='https://huaweicloud.atomgit.com'
const entry='/creator/post?type=article'
export const huaweiSite=(options={})=>({origin,fixture:'./huaweiFixture.js',options,pages:url=>{
  if(url.pathname==='/creator/post')return '<section class="editor-card"><input class="title-input">'+
    '<textarea maxlength="200"></textarea><div class="md-editor"></div><div class="cherry-previewer"></div>'+
    '<div class="upload-btn"><input type="file" accept=".png"></div><div class="cover-preview"></div>'+
    '<button class="cover-remove">移除</button><div class="editor-actions"><button class="publish">发布</button>'+
    '<button class="save">存草稿</button></div></section><script src="/writer.js"></script>'
}})
const writer=(t,options)=>browserWriter(t,huaweiSite(options))
const article={platform:'huawei',title:'华为云正文与封面',excerpt:'核对本地模拟稿件'}

export {origin,entry,article,writer}
