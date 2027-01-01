import {techSites} from './techSites.mjs'

// The workbench and the opener must agree on what identifies one editable
// draft. Rebuild the URL from the ID, without incidental parameters or hashes.
const number=/^[1-9]\d*$/
const longId=/^[1-9]\d{0,24}$/
const invalid='任务记录中缺少这篇文章的编辑地址'

const tracked=new Set(['dingtalk','tencentdocs','yuque','feishu','notion','weibo','bilibili','primebot','toutiao','baijiahao','tencent','juejin','volcengine'])
export function usesBodyDigest(platform){return Object.hasOwn(techSites,platform)||platform==='reddit'||platform==='stackoverflow'||platform==='csdn'||platform==='huawei'||platform==='huaweidev'||platform==='googledev'||platform==='microsoft'||platform==='sohu'||platform==='netease'}
export const sohuWriter='https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle'
export const neteaseWriter='https://mp.163.com/subscribe_v4/index.html#/article-publish'
export function mediaManagement(platform){
  if(platform==='sohu')return 'https://mp.sohu.com/mpfe/v4/contentManagement/news'
  if(platform==='netease')return 'https://mp.163.com/subscribe_v4/index.html#/content-manage'
}
const neteaseId=/^(?:id|docId|docid|articleId|articleid|draftId|draftid|postId)=(?!0+$)[A-Za-z0-9_-]{1,64}$/
export function mediaEditor(platform,id){
  if(typeof id!=='string')return
  if(platform==='sohu'&&longId.test(id))return sohuWriter+'?contentStatus=2&id='+id
  if(platform==='netease'&&neteaseId.test(id))return neteaseWriter+'?'+id
}
const huaweiDeveloperId=/^(?!0+$)\d{1,32}$/
const googleTopic=/^[1-9]\d{23}$/
const microsoftProof=/^[a-f0-9]{64}$/
export function validDigestId(platform,id){
  if(typeof id!=='string')return false
  if(Object.hasOwn(techSites,platform))return /^[1-9]\d{0,19}$/.test(id)
  if(platform==='sohu'||platform==='netease')return !!mediaEditor(platform,id)
  if(platform==='reddit'||platform==='stackoverflow'||platform==='microsoft')return microsoftProof.test(id)
  if(platform==='googledev')return googleTopic.test(id)
  return (platform==='huaweidev'?huaweiDeveloperId:number).test(id)
}
// Only a community name reaches the composer URL. Profile posts are an
// explicit choice and resolved from the signed-in account in the browser.
export function redditBoard(value){
  if(typeof value!=='string'||value.length>128)return
  const name=value.trim().match(/^(?:(?:https:\/\/www\.reddit\.com)?\/?r\/)?([a-z0-9][a-z0-9_]{1,20})\/?$/i)?.[1]
  if(name&&!/^(?:u_|all$|popular$|friends$|mod$|random$|randnsfw$)/i.test(name))return name.toLowerCase()
}
// Forum drafts have no private media storage shared with LinkGo. Never
// paste local paths, signed query strings or credential-bearing links.
// This checks syntax only. The user still decides which URLs are public.
export function postImageLink(value){
  if(typeof value!=='string'||value.length>2048||!/^https:\/\/[^\s?#@<>\\\u0000-\u001f]+$/i.test(value))return ''
  try{
    const url=new URL(value),host=url.hostname
    if(url.username||url.password||url.port||!host.includes('.')||host.startsWith('[')||
      /(?:^|\.)(?:localhost|local|internal|lan|home|localdomain|corp|onion)\.?$/i.test(host)||
      /^[\d.]+$/.test(host)||host.endsWith('.'))return ''
    return url.href
  }catch{return ''}
}

// A title can change after the user edits a draft. Keep the canonical
// community draft URL only after the re-opened post has passed verification.
export function redditDraftPage(value){
  if(typeof value!=='string'||value.length>240)return
  const route=value.match(/^https:\/\/www\.reddit\.com\/r\/([a-z0-9_]+)\/submit\/\?draft=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i)
  const community=route&&redditBoard(route[1])
  if(community)return 'https://www.reddit.com/r/'+community+'/submit/?draft='+route[2].toLowerCase()
}
export function microsoftBoard(value){
  if(typeof value!=='string'||value.length>1024)return
  try{
    const url=new URL(value)
    if(url.origin==='https://techcommunity.microsoft.com'&&!url.username&&!url.password&&
      /^\/category\/[\w-]+\/discussions\/[\w-]+\/?$/i.test(url.pathname))
      return url.origin+url.pathname.replace(/\/$/,'')
  }catch{/* Not a board. */}
}
export function tracksDraftId(platform){return tracked.has(platform)||usesBodyDigest(platform)}

// A conflicting echo is not a successful save. The exact ID is still a
// reason to open that draft for review instead of replaying a create.
export function aliyunConflictEditor(message){
  if(typeof message!=='string')return
  const match=/^阿里云(?:返回的标题或正文与原稿不符|保存结果不一致)（草稿编号 ([1-9]\d*)），请核对平台草稿箱$/.exec(message)
  if(match)return 'https://developer.aliyun.com/article/new?edit='+match[1]
}

export function baijiahaoEditor(id){
  if(typeof id==='string'&&longId.test(id))
    return 'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+id
}

// A pasted preview is a lookup hint, never a receipt or navigation URL.
export function baijiahaoCandidate(value){
  if(typeof value!=='string')return
  const input=value.trim()
  if(longId.test(input))return input
  try{
    const url=new URL(input)
    if(url.origin!=='https://baijiahao.baidu.com'||url.username||url.password)return
    if(url.pathname==='/builder/rc/edit')return draftLink('baijiahao',input).id
    if(!/^\/(?:builder\/(?:[\w-]+\/)*)?preview\/s$/.test(url.pathname))return
    const ids=url.searchParams.getAll('id')
    if(ids.length===1&&longId.test(ids[0]))return ids[0]
  }catch{/* Reject incomplete and malformed links. */}
}

export function draftLink(platform,address){
  if(typeof address!=='string')throw new Error(invalid)
  let url
  try{url=new URL(address)}catch{throw new Error(invalid)}
  if(url.protocol!=='https:'||url.username||url.password)throw new Error(invalid)
  const {origin,pathname:path,searchParams}=url
  function param(key,pattern){
    const values=searchParams.getAll(key)
    if(values.length!==1||!pattern.test(values[0]))throw new Error(invalid)
    return values[0]
  }
  function link(prefix,id,direct=false){
    if(!id)throw new Error(invalid)
    return {id,url:prefix+id,direct}
  }
  switch(platform){
    case 'sohu':{
      if(origin+path.replace(/\/$/,'')!==sohuWriter||url.hash||searchParams.getAll('contentStatus').length!==1||searchParams.get('contentStatus')!=='2')break
      const id=param('id',longId)
      return {id,url:mediaEditor(platform,id),direct:false}
    }
    case 'netease':{
      const [route,...query]=url.hash.split('?')
      if(origin+path+route.replace(/\/$/,'')!==neteaseWriter||query.length!==1)break
      const identifiesDoc=key=>/^(?:id|(?:doc|article|draft|post|content|news)_?id)$/i.test(key)
      if([...searchParams.keys()].some(identifiesDoc))break
      const candidates=[...new URLSearchParams(query[0])].filter(([key])=>identifiesDoc(key))
      if(candidates.length!==1)break
      const id=candidates[0].join('=')
      const editor=mediaEditor(platform,id)
      if(editor)return {id,url:editor,direct:false}
      break
    }
    case 'reddit':
    case 'stackoverflow':{
      const composer=platform==='reddit'?'https://www.reddit.com/submit/':'https://stackoverflow.com/questions/ask'
      const id=url.hash.match(/^#linkgo-([a-f0-9]{64})$/)?.[1]
      if(origin+path===composer&&!url.search)return link(composer+'#linkgo-',id)
      if(platform==='reddit'){
        const draft=redditDraftPage(address.split('#')[0])
        if(draft)return link(draft+'#linkgo-',id,true)
      }
      break
    }
    case 'googledev':
      if(origin==='https://discuss.google.dev'&&path==='/my/activity/drafts'&&!url.search)
        return link(origin+path+'#new_topic_',url.hash.match(/^#new_topic_([1-9]\d{23})$/)?.[1])
      break
    case 'microsoft': {
      const board=microsoftBoard(address)
      if(board&&!url.search)return link(board+'#linkgo-',url.hash.match(/^#linkgo-([a-f0-9]{64})$/)?.[1])
      break
    }
    case 'cnblogs':
    case 'modelscope':
    case 'aistudio': {
      const {origin:site,editor:root}=techSites[platform]
      if(origin===site&&path.startsWith(root)&&!url.search&&!url.hash)
        return link(site+root,path.slice(root.length).match(/^([1-9]\d{0,19})\/?$/)?.[1],true)
      break
    }
    case 'oschina': {
      const match=path.match(/^\/u\/([1-9]\d{0,19})\/blog\/(?:ai-)?write\/draft\/([1-9]\d{0,19})\/?$/)
      if(origin==='https://my.oschina.net'&&match)return link(origin+'/u/',match[1]+'/blog/ai-write/draft/'+match[2],true)
      break
    }
    case 'baijiahao':
      if(origin==='https://baijiahao.baidu.com'&&path==='/builder/rc/edit'&&param('type',/^news$/))
        return link(origin+path+'?type=news&article_id=',param('article_id',longId))
      break
    case 'toutiao':
      if(origin==='https://mp.toutiao.com'&&path==='/profile_v4/graphic/publish')
        return link(origin+path+'?pgc_id=',param('pgc_id',/^(?:[1-9]\d{0,24}|LOCAL\d{13})$/))
      break
    case 'volcengine':
      if(origin==='https://developer.volcengine.com')return link(origin+'/articles/draft/',path.match(/^\/articles\/draft\/([1-9]\d{0,24})\/?$/)?.[1],true)
      break
    case 'primebot':
      if(origin==='https://dev.primebot.com'&&path==='/submit/article')
        return link(origin+path+'?source=learn&edit=',param('edit',/^[a-zA-Z0-9_-]{1,80}$/),true)
      break
    case 'huaweidev':
      if(origin==='https://developer.huawei.com'&&path==='/consumer/cn/blog/edit'&&!searchParams.has('bid')&&param('editorType',/^2$/)){
        const id=param('did',huaweiDeveloperId)
        return {id,url:origin+path+'?did='+id+'&editorType=2',direct:true}
      }
      break
    case 'huawei':
      if(origin==='https://huaweicloud.atomgit.com'&&path==='/creator/post'&&param('type',/^article$/))
        return link(origin+path+'?type=article&id=',param('id',number))
      break
    case 'aliyun':
      if(origin==='https://developer.aliyun.com'&&path==='/article/new')return link(origin+path+'?edit=',param('edit',number))
      break
    case 'csdn':
      if(origin==='https://editor.csdn.net'&&/^\/md\/?$/.test(path))return link(origin+'/md/?articleId=',param('articleId',number),true)
      break
    case 'juejin':
      if(origin==='https://juejin.cn')return link(origin+'/editor/drafts/',path.match(/^\/editor\/drafts\/([1-9]\d*)\/?$/)?.[1],true)
      break
    case 'tencent':
      if(['https://cloud.tencent.com','https://developer.cloud.tencent.com'].includes(origin)&&/^(?:\/developer)?\/article\/write-new\/?$/.test(path))
        return link('https://cloud.tencent.com/developer/article/write-new?draftId=',param('draftId',/^[\w-]+$/),true)
      break
    case '51cto':
      if(origin!=='https://blog.51cto.com')break
      if(path==='/blogger/publish')return link(origin+path+'?did=',param('did',number))
      return link(origin+'/blogger/draft/',path.match(/^\/blogger\/draft\/([1-9]\d*)\/?$/)?.[1])
    case 'infoq':
      if(origin==='https://xie.infoq.cn')return link(origin+'/draft/',path.match(/^\/draft\/([1-9]\d*)\/?$/)?.[1])
      break
    case 'zhihu': {
      const id=path.match(/^\/p\/([1-9]\d*)\/edit\/?$/)?.[1]
      if(origin==='https://zhuanlan.zhihu.com'&&id)return {id,url:origin+'/p/'+id+'/edit',direct:false}
      break
    }
  }
  throw new Error(invalid)
}
