// Keep the route as part of the ID. An online document and an Office file
// can have distinct editors. Never follow a sharing redirect or a drive URL.
const personalEditors={
  dingtalk:['https://alidocs.dingtalk.com',/^\/i\/(?:nodes|p\/[\w-]{6,90}\/docs)\/[\w-]{8,100}$/],
  tencentdocs:['https://docs.qq.com',/^\/(?:doc|docx|a\/doc|a\/docx)\/[\w-]{8,90}$/]
}
export function documentLink(platform,id){
  if(Object.hasOwn(personalEditors,platform)&&typeof id==='string'&&personalEditors[platform][1].test(id))
    return personalEditors[platform][0]+id
  if(platform==='notion'&&typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))return 'https://www.notion.so/'+id
  if(platform==='yuque'&&/^[1-9]\d{0,22}$/.test(id))return 'https://www.yuque.com/go/doc/'+id+'/edit'
  if(platform==='feishu'&&/^[a-zA-Z0-9]{10,80}$/.test(id))return 'https://www.feishu.cn/docx/'+id
  throw Error('未收到有效文档编号，请先核对保存结果')
}
export function checkedDocumentLink(platform,url){
  if(Object.hasOwn(personalEditors,platform)){
    const [origin,route]=personalEditors[platform]
    if(typeof url==='string'&&url.startsWith(origin)&&route.test(url.slice(origin.length)))return url
    throw Error('文档地址无效')
  }
  if(platform==='feishu'&&typeof url==='string'&&/^https:\/\/my\.feishu\.cn\/docx\/[a-zA-Z0-9]{10,80}$/.test(url))return url
  const match=typeof url==='string'&&url.match(platform==='notion'?/\/([a-f0-9]{32})$/:platform==='yuque'?/\/doc\/(\d+)\/edit$/:/\/docx\/([a-zA-Z0-9]+)$/)
  if(!match||documentLink(platform,match[1])!==url)throw Error('文档地址无效')
  return url
}
