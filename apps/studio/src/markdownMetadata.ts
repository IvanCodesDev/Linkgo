export const markdownBytes=5*1024*1024
export const pictureBytes=24*1024*1024
export const archiveAssets=10000

// A narrow YAML front matter subset shared by plain Markdown and ZIP exports.
// Only consume our complete header. Other front matter belongs to the author.
export function markdownHeader(excerpt?:string,untitled=false){
  if(!excerpt?.trim()&&!untitled)return ''
  if(excerpt?.includes('\0'))throw new Error('文章简介含无效字符，请移除空字符后导出。')
  const quoted=JSON.stringify(excerpt??'').replace(/[\u007f-\u009f\u2028\u2029<>&]/g,
    char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))
  return '---\nlinkgo: 1\n'+(untitled?'title: ""\n':'')+(excerpt?.trim()?'description: '+quoted+'\n':'')+'---\n\n'
}

export function readMarkdownHeader(source:string):{source:string,excerpt?:string,untitled?:boolean}{
  const header=/^---\nlinkgo: 1\n(title: ""\n)?(?:description: ("[^\n]*")\n)?---(?:\n\n?|$)/.exec(source)
  if(header&&(header[1]||header[2])){
    try{
      const excerpt:unknown=header[2]?JSON.parse(header[2]):undefined
      if(excerpt===undefined||typeof excerpt==='string'&&!excerpt.includes('\0')){
        return {source:source.slice(header[0].length),...(header[1]?{untitled:true}:{}),...(typeof excerpt==='string'?{excerpt}:{})}
      }
    }catch{/* Preserve malformed metadata as part of the original document. */}
  }
  return {source}
}
