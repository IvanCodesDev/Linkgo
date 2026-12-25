// The workbench and the opener must agree on what identifies one editable
// draft. Rebuild the URL from the ID, without incidental parameters or hashes.
const number=/^[1-9]\d*$/
const longId=/^[1-9]\d{0,24}$/
const invalid='任务记录中缺少这篇文章的编辑地址'

const tracked=new Set(['yuque','feishu','notion','weibo','bilibili','primebot','toutiao','baijiahao','tencent','juejin'])
export function usesBodyDigest(platform){return platform==='csdn'||platform==='huawei'||platform==='huaweidev'||platform==='googledev'||platform==='microsoft'||platform==='sohu'||platform==='netease'}
export const sohuWriter='https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle'
export const neteaseWriter='https://mp.163.com/subscribe_v4/index.html#/article-publish'
export function mediaManagement(platform){
  if(platform==='sohu')return 'https://mp.sohu.com/mpfe/v4/contentManagement/news'
  if(platform==='netease')return 'https://mp.163.com/subscribe_v4/index.html#/content-manage'
}
// Old workers relayed this Chromium error without recording whether it
// happened on the blank page or while reopening a newly saved draft.
export function browserErrorPage(message){
  return typeof message==='string'&&/^Frame with ID \d+ is showing error page\.?$/i.test(message.trim())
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
  if(platform==='sohu'||platform==='netease')return !!mediaEditor(platform,id)
  if(platform==='microsoft')return microsoftProof.test(id)
  if(platform==='googledev')return googleTopic.test(id)
  return (platform==='huaweidev'?huaweiDeveloperId:number).test(id)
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

// Only these complete, platform-specific messages were emitted with IDs
// before the extension stored the number separately from the diagnostic.
export function numberedReceipt(platform,message){
  if(typeof message!=='string')return
  let match
  switch(platform){
    case 'primebot':
      match=message.match(/^启元未确认保存结果，请先核对平台草稿箱。草稿编号 ([a-zA-Z0-9_-]{1,80})。(.*)$/s)
      break
    case 'toutiao':
      match=message.match(/^头条号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24}|LOCAL\d{13})。(.*)$/s)
      break
    case 'baijiahao':
      match=message.match(/^百家号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24})。(.*)$/s)
      break
  }
  if(match)return {id:match[1],detail:match[2]||'尚未完成内容核对'}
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
    case 'googledev':
      if(origin==='https://discuss.google.dev'&&path==='/my/activity/drafts'&&!url.search)
        return link(origin+path+'#new_topic_',url.hash.match(/^#new_topic_([1-9]\d{23})$/)?.[1])
      break
    case 'microsoft': {
      const board=microsoftBoard(address)
      if(board&&!url.search)return link(board+'#linkgo-',url.hash.match(/^#linkgo-([a-f0-9]{64})$/)?.[1])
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
