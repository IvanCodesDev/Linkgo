export type FileKind='image'|'video'|'audio'|'file'
export const fileKinds:Record<FileKind,string>={image:'图片',video:'视频',audio:'音频',file:'附件'}
export function kindOf(file:File):FileKind{
  for(const kind of ['image','video','audio'] as const)if(file.type.startsWith(kind+'/'))return kind
  return 'file'
}
let starting:Promise<void>|undefined
async function start(){
  if(!navigator.serviceWorker)throw new Error('当前浏览器无法保存本地媒体，请使用 HTTPS 或本机预览地址。')
  await navigator.serviceWorker.register('/article-files.js')
  await navigator.serviceWorker.ready
  if(!navigator.serviceWorker.controller)await new Promise<void>((resolve,reject)=>{
    const done=()=>{clearTimeout(timer);navigator.serviceWorker.removeEventListener('controllerchange',done);resolve()}
    const timer=setTimeout(()=>{navigator.serviceWorker.removeEventListener('controllerchange',done);reject(new Error('本地文件服务未就绪，请刷新后重试。'))},8000)
    navigator.serviceWorker.addEventListener('controllerchange',done)
    if(navigator.serviceWorker.controller)done()
  })
}
export async function storeFile(file:File,byContent=false){
  starting??=start().catch(err=>{starting=undefined;throw err})
  await starting
  const kind=kindOf(file)
  // A second import of an unchanged image must produce the same snapshot.
  const digest=byContent&&kind==='image'?await crypto.subtle.digest('SHA-256',await file.arrayBuffer()):null
  const key=digest?Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join(''):crypto.randomUUID()
  const url='/_linkgo/files/'+kind+'/'+key
  const headers=new Headers({'Content-Type':kind==='file'?'application/octet-stream':file.type,'Accept-Ranges':'bytes',
    'Content-Length':String(file.size),'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"})
  if(kind==='file')headers.set('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name))
  const cache=await caches.open('linkgo-article-files-v1')
  if(digest&&await cache.match(url))return url
  await cache.put(url,new Response(file,{headers}))
  return url
}
export function fileMarkup(label:string,url:string,kind:FileKind){
  return (kind==='image'?'!':'')+'['+(label.replace(/[\[\]\\\n\r]/g,' ').trim()||fileKinds[kind])+']('+url+')'
}
export function articleResources(source:string){
  // Skip code samples. Their Markdown-like text is literal article content.
  const pattern=/^(?: {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*(?=\n|$)|(?![\s\S]))|(`+)[^`\n]*?\2|(!?)\[([^\]\n]*)\]\(([^\s)]+)\)/gm
  const items=[]
  for(const match of source.matchAll(pattern)){
    const [, , ,image,label,url]=match
    if(!url)continue
    const local=/^\/_linkgo\/files\/(image|video|audio|file)\/[\da-f-]+$/.exec(url)
    if(!image&&!local)continue
    items.push({from:match.index!,to:match.index!+match[0].length,markup:match[0],label,url,kind:(image?'image':local![1]) as FileKind})
  }
  return items
}
