export function documentLink(platform,id){
  if(platform==='notion'&&typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))return 'https://www.notion.so/'+id
  if(platform==='yuque'&&/^[1-9]\d{0,22}$/.test(id))return 'https://www.yuque.com/go/doc/'+id+'/edit'
  if(platform==='feishu'&&/^[a-zA-Z0-9]{10,80}$/.test(id))return 'https://www.feishu.cn/docx/'+id
  throw Error('未收到有效文档编号，请先核对保存结果')
}
export function checkedDocumentLink(platform,url){
  if(platform==='feishu'&&typeof url==='string'&&/^https:\/\/my\.feishu\.cn\/docx\/[a-zA-Z0-9]{10,80}$/.test(url))return url
  const match=typeof url==='string'&&url.match(platform==='notion'?/\/([a-f0-9]{32})$/:platform==='yuque'?/\/doc\/(\d+)\/edit$/:/\/docx\/([a-zA-Z0-9]+)$/)
  if(!match||documentLink(platform,match[1])!==url)throw Error('文档地址无效')
  return url
}
