import extension from '../../extension/manifest.json' with {type:'json'}
import storage from './objectStorage.json' with {type:'json'}

// Keep the proxy limited to image CDNs, never article or login pages.
const hosts=new Set([
  'pbs.twimg.com','cdn.nlark.com','ucc.alicdn.com','ucc-original.alicdn.com','img.alicdn.com',
  'ask.qcloudimg.com','main.qcloudimg.com','developer.qcloudimg.com','cloudcache.tencent-cloud.com',
  'static001.geekbang.org','static001.infoq.cn','static.infoq.cn','xqimg.imedao.com',
  'oscimg.oschina.net','static.oschina.net','img.itc.cn','dingyue.ws.126.net','img.126.net',
  'nimg.ws.126.net','static.ws.126.net',
  'resources.modelscope.cn','ai-studio-static-online.cdn.bcebos.com',
  'pics0.baidu.com','baijiahao-image.cdn.bcebos.com','bjh-image.cdn.bcebos.com'
])
const numbered=[
  /^img(?:20\d{2})?\.cnblogs\.com$/,
  /^sns-web-i\d+\.rednotecdn\.com$/,
  /^p\d+-xtjj-sign\.byteimg\.com$/,
  /^p\d+-(?:juejin|volc-community)(?:-sign)?\.(?:byteimg\.com|juejin\.cn)$/,
  /^p\d+-(?:sign|itc|toutiao|douyin)[\w-]*\.(?:byteimg|toutiaoimg|douyinpic)\.com$/,
  /^pic(?:\d+|a|x)?\.zhimg\.com$/, /^i\d+\.hdslb\.com$/, /^(?:wx|ww|ws|tv|tva)\d+\.sinaimg\.cn$/,
  /^(?:sns-webpic|sns-img)(?:-[\w-]+)?\.xhscdn\.com$/, /^s\d+\.51cto\.com$/, /^(?:img|p|q)\d+\.itc\.cn$/
]
// Use the same public object endpoints as the packaged editor. A custom
// CDN or an unlisted region stays on the browser-only permission path.
const stores=new Map(Object.entries(storage).flatMap(([provider,sites])=>sites.map(site=>[site,provider])))
const cosRegions=new Set(extension.host_permissions.flatMap(site=>{
  const match=/^https:\/\/\*\.cos\.([a-z0-9-]+)\.myqcloud\.com\/\*$/.exec(site)
  return match?[match[1]]:[]
}))
export class ImageDenied extends Error{
  constructor(provider){
    super(provider?'拒绝读取，请检查原图权限或更新签名链接':'无法获取原图，图床拒绝访问，请检查防盗链设置或更新图片链接')
    this.provider=provider||'图床'
  }
}
const cosBucket=/^[a-z0-9][a-z0-9-]*-\d+$/
const bucket=/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
// DingTalk redirects expired attachments to a real PNG on OSS. It decodes
// successfully but must never replace the missing figure.
export function isDingTalkPlaceholder(url){
  return url.pathname==='/noAuth.png'&&(url.hostname==='alidocs2-zjk-cdn.dingtalk.com'||
    /^alidocs\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname))
}
export function storageProvider(url){
  if(url.protocol!=='https:'||url.username||url.password||url.port||!/^\/[^/]/.test(url.pathname)||isDingTalkPlaceholder(url))return
  // Only a single bucket label on an exact regional suffix, never the
  // service root, a bucket listing or an arbitrary vendor subdomain.
  const dot=url.hostname.indexOf('.')
  const provider=stores.get(url.hostname.slice(dot+1))
  if(provider&&bucket.test(url.hostname.slice(0,dot)))return provider
  const match=/^(?:([a-z0-9-]+)\.)?cos\.([a-z0-9-]+)\.myqcloud\.com$/.exec(url.hostname)
  if(!match||!cosRegions.has(match[2]))return
  if(match[1])return cosBucket.test(match[1])?'腾讯云 COS':undefined
  // Older path-style links use /bucket-appid/key on the regional host.
  const slash=url.pathname.indexOf('/',1)
  if(match[2]!=='accelerate'&&slash>1&&slash<url.pathname.length-1&&cosBucket.test(url.pathname.slice(1,slash)))return '腾讯云 COS'
}

// AliDocs embeds its images on the document origin, not a dedicated CDN.
// Allow only opaque image resource IDs through the anonymous image reader.
export function isDingTalkImage(url){
  if(url.protocol!=='https:'||url.username||url.password||url.port)return false
  // Expired copies redirect to an OSS /noAuth.png placeholder. Only
  // accept actual image paths on the document CDN, not that placeholder.
  return url.hostname==='alidocs.dingtalk.com'&&/^\/core\/api\/resources\/img\/[a-f\d]{32,512}$/i.test(url.pathname)||
    url.hostname==='alidocs2-zjk-cdn.dingtalk.com'&&/^\/res\/[\w-]+\/img\/[\w.-]+$/.test(url.pathname)
}
export function isClipboardCdn(url){
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    (hosts.has(url.hostname)||numbered.some(pattern=>pattern.test(url.hostname))||isDingTalkImage(url)||!!storageProvider(url))
}
