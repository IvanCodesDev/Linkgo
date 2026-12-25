import DOMPurify from 'dompurify'
import type {Variants} from './variants'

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
  ['volcengine','火山引擎开发者社区','volcengine.png'],
  ['primebot','启元机器人开发者社区','primebot.png'],
  ['bilibili','哔哩哔哩','bilibili.svg'],
  ['toutiao','头条号','toutiao.png'],
  ['baijiahao','百家号','baijiahao.png'],
  ['sohu','搜狐号','sohu.png'],
  ['netease','网易号','netease.png'],
  ['oschina','开源中国','oschina.svg'],
  ['feishu','飞书','feishu.png'],
  ['yuque','语雀','yuque.svg'],
  ['notion','Notion','notion.svg'],
  ['obsidian','Obsidian','obsidian.svg']
] as const
export type ArticleSource = {platform:'csdn'|'wechat'|'notion',url:string}
export type DocumentPlatform='yuque'|'feishu'|'notion'
export type Destination={account:string,id:string,label:string,parent?:string}
export type Draft = { variants?:Variants, destinations?:Partial<Record<DocumentPlatform|'microsoft'|'obsidian',Destination>>, id: string, title: string, body: string, markdown?: string, targets: string[], modified?: number, excerpt?: string, cover?: string, source?:ArticleSource|{platform:'markdown'}|{platform:'obsidian',noteId?:string}, recovered?:boolean }
const bodyPolicy={ALLOWED_TAGS:['p','div','br','strong','b','em','i','u','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','del','s','hr','pre','code','details','summary','table','thead','tbody','tr','th','td','a','img','span','video','audio','mark','sup','sub'], ALLOWED_ATTR:['href','src','alt','class','align','start','colspan','rowspan','data-local-image','controls','preload','download']}
export const cleanBody = (value: string) => DOMPurify.sanitize(value,bodyPolicy)
// Consumers that need to inspect or rewrite markup can use the sanitized,
// detached body directly instead of parsing the serialized HTML a second time.
export const cleanBodyElement = (value:string) => DOMPurify.sanitize(value,{...bodyPolicy,RETURN_DOM:true})??document.createElement('div')
export const freshDraft = (): Draft => ({ id: crypto.randomUUID(), title: '', body: '', targets: [] })
const sample: Draft = {id:'city-walk',title:'城市散步指南',targets:['wechat','csdn'],body:`<p>在快节奏的城市里，散步是一种温柔的抵达方式。它让我们放慢脚步，用更细腻的视角重新观察熟悉的街区，发现日常中被忽略的建筑、光影与生活细节。</p><p><img src="/assets/city-walk.webp" alt="树影洒落在街边的拱廊与路灯上"></p><p>这份城市散步指南，精选了几条适合步行的路线，串联起老建筑、街角小店与城市公园。无需刻意规划，只需一双舒适的鞋，就能在城市中遇见意料之外的风景。</p>`}
export function legacyWorkspace(): { drafts: Draft[], active: string } {
  const old=localStorage.getItem('linkgo.studio.drafts.v1')
  if(old===null)return {drafts:[sample],active:sample.id}
  const data=JSON.parse(old)
  if(!Array.isArray(data?.drafts)||!data.drafts.every((d:Draft)=>d&&typeof d.id==='string'&&typeof d.title==='string'&&typeof d.body==='string'&&Array.isArray(d.targets))){
    throw new Error('无法读取旧版文章编辑器草稿')
  }
  return {drafts:data.drafts.map(({category:_obsolete,...d}:Draft & {category?:string})=>({...d,targets:d.targets.filter(id=>id!=='cnblogs')})),
    active:typeof data.active==='string'?data.active:data.drafts[0]?.id??''}
}
