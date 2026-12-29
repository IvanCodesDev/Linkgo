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
    (hosts.has(url.hostname)||numbered.some(pattern=>pattern.test(url.hostname))||isDingTalkImage(url))
}
