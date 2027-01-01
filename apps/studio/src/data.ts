import DOMPurify from 'dompurify'
import {normalizeListStarts} from './orderedLists.ts'
import {normalizeTableSections} from './tableSections.ts'
import type {Variants} from './variants'
import type {SavedCrop} from './coverGeometry'

export const platforms = [
  ['wechat','微信公众号','wechat.svg'],
  ['csdn','CSDN','csdn.svg'],
  ['juejin','稀土掘金','juejin.svg'],
  ['tencent','腾讯云开发者社区','tencent.svg'],
  ['51cto','51CTO','51cto.png'],
  ['infoq','InfoQ','infoq.png'],
  ['xiaohongshu','小红书','xiaohongshu.png'],
  ['zhihu','知乎','zhihu.png'],
  ['douyin','抖音','douyin.svg'],
  ['x','X','x.svg'],
  ['weibo','微博','weibo.png'],
  ['aliyun','阿里云开发者社区','aliyun.svg'],
  ['huawei','华为云开发者社区','huawei.png'],
  ['huaweidev','华为开发者社区','huaweidev.ico'],
  ['googledev','谷歌开发者社区','googledev.png'],
  ['microsoft','微软开发者社区','microsoft.ico'],
  ['reddit','Reddit','reddit.png'],
  ['stackoverflow','Stack Overflow','stackoverflow.ico'],
  ['volcengine','火山引擎开发者社区','volcengine.png'],
  ['primebot','启元机器人开发者社区','primebot.png'],
  ['bilibili','哔哩哔哩','bilibili.svg'],
  ['toutiao','头条号','toutiao.png'],
  ['baijiahao','百家号','baijiahao.png'],
  ['sohu','搜狐号','sohu.png'],
  ['netease','网易号','netease.png'],
  ['cnblogs','博客园','cnblogs.svg'],
  ['modelscope','魔搭社区','modelscope.ico'],
  ['aistudio','飞桨 AI Studio','aistudio.png'],
  ['oschina','开源中国','oschina.svg'],
  ['feishu','飞书','feishu.png'],
  ['yuque','语雀','yuque.svg'],
  ['dingtalk','钉钉文档','dingtalk.png'],
  ['tencentdocs','腾讯文档','tencentdocs.ico'],
  ['notion','Notion','notion.svg'],
  ['obsidian','Obsidian','obsidian.svg']
] as const
export type ArticleSource = {platform:'csdn'|'wechat'|'notion',url:string}
export type DocumentPlatform='dingtalk'|'tencentdocs'|'yuque'|'feishu'|'notion'
export type Destination={account:string,id:string,label:string,parent?:string}
export type Draft = { variants?:Variants, destinations?:Partial<Record<DocumentPlatform|'microsoft'|'reddit'|'obsidian',Destination>>, id: string, title: string, body: string, markdown?: string, targets: string[], modified?: number, excerpt?: string, cover?: string, coverCrop?:SavedCrop, source?:ArticleSource|{platform:'markdown'}|{platform:'obsidian',noteId?:string}, recovered?:boolean }
const bodyPolicy={ALLOWED_TAGS:['p','div','br','strong','b','em','i','u','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','del','s','hr','pre','code','details','summary','figure','figcaption','table','thead','tbody','tr','th','td','a','img','span','video','audio','mark','sup','sub'], ALLOWED_ATTR:['href','src','alt','class','align','start','colspan','rowspan','data-local-image','controls','preload','download']}
const tableParts=/<(?:caption|tfoot|thead)\b|\browspan\s*=/i
const sizedTableImages=(html:string)=>/<table[\s>]/i.test(html)&&/<img\b[^<>]*\s(?:width|height)\s*=/i.test(html)
// Temporarily retain captions and footers during sanitization. Removing
// their tags first lets the HTML parser move their content out of order.
// Old rich drafts can bypass clipboard conversion. Keep the source numbers
// long enough to normalize them, without allowing arbitrary value attributes.
const customLists=/<(?:ol\b[^>]*\sreversed\b|li\b[^>]*\svalue\s*=)/i
export function cleanBodyElement(value:string){
  const normalize=tableParts.test(value)
  const sized=sizedTableImages(value),numbered=customLists.test(value)
  const root=DOMPurify.sanitize(value,{...bodyPolicy,...(normalize?{ADD_TAGS:['caption','tfoot']}:{}),
    ...(sized||numbered?{ADD_ATTR:[...(sized?['width','height']:[]),...(numbered?['reversed','value']:[])]}:{}),
    RETURN_DOM:true})??document.createElement('div')
  if(numbered){
    normalizeListStarts(root)
    for(const el of root.querySelectorAll('[reversed],[value]')){
      el.removeAttribute('reversed')
      el.removeAttribute('value')
    }
  }
  // Keep explicit pixel sizes in imported cells without accepting layout
  // attributes elsewhere. Only the formula renderer may size math markers.
  if(sized)for(const node of root.querySelectorAll('[width],[height]')){
    const photo=node.matches('img:not(.math-inline,.math-display)')&&node.closest('td,th')
    for(const side of ['width','height']){
      if(!photo||!/^[1-9]\d{0,3}$/.test(node.getAttribute(side)||''))node.removeAttribute(side)
    }
  }
  if(normalize)for(const table of root.querySelectorAll('table'))normalizeTableSections(table)
  return root
}
export const cleanBody = (value:string) => tableParts.test(value)||sizedTableImages(value)||customLists.test(value)?cleanBodyElement(value).innerHTML:DOMPurify.sanitize(value,bodyPolicy)
export const freshDraft = (): Draft => ({ id: crypto.randomUUID(), title: '', body: '', targets: [] })
const sample: Draft = {id:'city-walk',title:'城市散步指南',targets:['wechat','csdn'],body:`<p>在快节奏的城市里，散步是一种温柔的抵达方式。它让我们放慢脚步，用更细腻的视角重新观察熟悉的街区，发现日常中被忽略的建筑、光影与生活细节。</p><p><img src="/assets/city-walk.webp" alt="树影洒落在街边的拱廊与路灯上"></p><p>这份城市散步指南，精选了几条适合步行的路线，串联起老建筑、街角小店与城市公园。无需刻意规划，只需一双舒适的鞋，就能在城市中遇见意料之外的风景。</p>`}
export function legacyWorkspace(): { drafts: Draft[], active: string } {
  const old=localStorage.getItem('linkgo.studio.drafts.v1')
  if(old===null)return {drafts:[sample],active:sample.id}
  const data=JSON.parse(old)
  if(!Array.isArray(data?.drafts)||!data.drafts.every((d:Draft)=>d&&typeof d.id==='string'&&typeof d.title==='string'&&typeof d.body==='string'&&Array.isArray(d.targets))){
    throw new Error('无法读取旧版文章编辑器草稿')
  }
  return {drafts:data.drafts.map(({category:_obsolete,...d}:Draft & {category?:string})=>d),
    active:typeof data.active==='string'?data.active:data.drafts[0]?.id??''}
}
