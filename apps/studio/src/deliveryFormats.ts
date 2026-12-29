import type {Draft} from './data'
import type {Target} from './tasks'

// Use the same conversion plan in preparation and in the task report. This
// describes the outgoing representation, never a site's rendering result.
export function deliveryFormat(article:Draft,platform:Target){
  const personal=platform==='feishu'&&article.destinations?.feishu?.id==='personal-drive'
  const mathMarkdown=platform==='oschina'||platform==='huaweidev'||platform==='googledev'
  const cloudDrive=platform==='dingtalk'||platform==='tencentdocs'
  const textPost=platform==='reddit'||platform==='stackoverflow'
  const renderMath=platform==='modelscope'||cloudDrive||platform==='sohu'||platform==='netease'||personal||mathMarkdown||platform==='microsoft'||platform==='bilibili'||platform==='weibo'||platform==='douyin'||platform==='x'||platform==='wechat'||platform==='primebot'||platform==='toutiao'||platform==='baijiahao'||platform==='infoq'||platform==='xiaohongshu'
  const formulaTarget=renderMath?platform:platform==='notion'||textPost?undefined:'markdown'
  const destination=cloudDrive||platform==='notion'||platform==='feishu'||platform==='yuque'||platform==='microsoft'||platform==='reddit'?
    article.destinations?.[platform]:undefined
  return {destination,personal,mathMarkdown,cloudDrive,textPost,renderMath,formulaTarget} as const
}

const nativeCovers=new Set<Target>(['modelscope','aistudio','obsidian','notion','weibo','wechat','juejin','primebot','huawei','huaweidev','toutiao','douyin','x'])
export function usesNativeCover(platform:Target,zhihuCover=false){
  return nativeCovers.has(platform)||platform==='zhihu'&&zhihuCover
}

const pipeTableTargets=new Set<Target>(['cnblogs','aistudio','reddit','stackoverflow','csdn','juejin','tencent','aliyun','volcengine','huawei','huaweidev','oschina'])
export function usesPipeTables(platform:Target){return pipeTableTargets.has(platform)}
