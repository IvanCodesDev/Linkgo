const editors={
  weibo:'https://card.weibo.com/article/v5/editor#/draft/',
  bilibili:'https://member.bilibili.com/platform/upload/text/edit?aid='
}

export function columnLink(platform,id){
  if(!Object.hasOwn(editors,platform)||!(/^[1-9]\d{0,24}$/).test(id))throw new Error('未收到有效草稿编号，请核对草稿箱')
  return editors[platform]+id
}

export function columnId(platform,address){
  const prefix=editors[platform]
  const id=typeof address==='string'&&address.startsWith(prefix)&&address.slice(prefix.length)
  if(id&&/^[1-9]\d{0,24}$/.test(id))return id
  throw new Error('任务记录中缺少这篇文章的编辑地址')
}
