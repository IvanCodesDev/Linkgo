// Only the public media hosts used by CSDN and WeChat may use the local reader.
export function isArticleCdn(url){
  return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
    (url.hostname.endsWith('.csdnimg.cn')||['csdnimg.cn','img-blog.csdn.net','mmbiz.qpic.cn','mmbiz.qlogo.cn','mmbiz.qpic.com'].includes(url.hostname))
}
