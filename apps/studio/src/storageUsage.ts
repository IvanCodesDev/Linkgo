import {canRestoreFile,canRestoreImage,completeCachedFile,digest,existingFileCache,filePath,matchesAsset,originalName,validCacheHeaders} from './articleFiles'
import type {Draft} from './data'
import {renderDraftBody} from './markdown'
import {openTasks,type TaskArticle} from './tasks'
import {openWorkspaceDatabase} from './workspace'

type Problem={href:string,title:string,count:number}
type Group={count:number,bytes:number,unknown:number}
function group():Group{return {count:0,bytes:0,unknown:0}}
function add(total:Group,bytes:number|undefined){
  total.count++
  if(bytes===undefined)total.unknown++
  else total.bytes+=bytes
}

// Only count local files served by the article worker. Never follow a link,
// load an external image or treat a code sample as a file reference.
export function references(article:TaskArticle){
  const paths=new Set<string>()
  if(article.savedPictures instanceof Map)
    for(const path of article.savedPictures.values())if(canRestoreImage(path))paths.add(path)
  for(const variant of [article,...Object.values(article.variants??{})]){
    const path=filePath(variant.cover)
    if(path)paths.add(path)
    const original=filePath(variant.coverCrop?.original)
    if(original)paths.add(original)
  }
  function collect(body:string){
    if(!body.includes('/_linkgo/files/'))return
    const content=document.createElement('template')
    content.innerHTML=body
    for(const el of content.content.querySelectorAll('img[src],video[src],audio[src],a[href]')){
      const path=filePath(el.getAttribute(el.tagName==='A'?'href':'src'))
      if(path)paths.add(path)
    }
  }
  collect(article.body)
  // A crash can leave the preview behind the Markdown. Only pay the cost
  // of a fresh render when the source mentions an unaccounted-for path.
  for(const [path] of article.markdown?.matchAll(/\/_linkgo\/files\/(?:image|file|audio|video)\/[\w-]+/g)??[]){
    if(!paths.has(path)){collect(renderDraftBody(article));break}
  }
  return paths
}

// Read a bounded number of articles in each transaction. No getAll(), no
// long-lived read lock in front of saves from a second window.
async function visitArticles(db:IDBDatabase,store:'drafts'|'articles'|'meta',signal:AbortSignal,
  visit:(article:Draft,id:string)=>void){
  try{
    let after:IDBValidKey|undefined
    do{
      signal.throwIfAborted()
      const range=after===undefined?undefined:IDBKeyRange.lowerBound(after,true)
      after=undefined
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(store,'readonly')
        const request=tx.objectStore(store).openCursor(range)
        let count=0
        tx.onabort=()=>reject(signal.reason??tx.error)
        tx.oncomplete=()=>resolve()
        request.onsuccess=()=>{
          if(signal.aborted){tx.abort();return}
          const cursor=request.result
          if(!cursor)return
          try{
            if(store==='meta'){
              if(Array.isArray(cursor.key)&&cursor.key[0]==='version')visit(cursor.value,String(cursor.key[1]))
            }else visit(store==='drafts'?cursor.value.draft:cursor.value,String(cursor.primaryKey))
            if(++count===32)after=cursor.key
            else cursor.continue()
          }catch(error){reject(error);tx.abort()}
        }
      })
    }while(after!==undefined)
  }finally{db.close()}
}

export async function inspectStorage(signal:AbortSignal,verify?:(index:number,total:number)=>void){
  signal.throwIfAborted()
  const cache=await existingFileCache()
  const files=new Map<string,number|undefined>()
  const unreadable=new Set<string>()
  const incomplete=new Set<string>()
  if(cache){
    const requests=(await cache.keys()).values()
    async function measure(){
      for(const request of requests){
        signal.throwIfAborted()
        const path=filePath(request.url)
        if(!path)continue
        let response:Response|undefined
        try{
          response=await cache!.match(request)
        }catch{
          signal.throwIfAborted()
          // Cache.keys() found this entry but its metadata cannot be read.
          // Don't count it as a zero-byte file or lose the remaining rows.
          files.set(path,undefined)
          unreadable.add(path)
          continue
        }
        if(!response||response.ok===false)continue
        if(!validCacheHeaders(response)){
          files.set(path,undefined)
          incomplete.add(path)
          continue
        }
        // The file service writes Content-Length. Avoid materializing large
        // video bodies just to count bytes on legacy entries without it.
        const raw=response.headers.get('Content-Length')
        const bytes=raw===null?undefined:Number(raw)
        if(bytes!==0)files.set(path,bytes!==undefined&&Number.isSafeInteger(bytes)&&bytes>0?bytes:undefined)
      }
    }
    await Promise.all(Array.from({length:4},measure))
  }
  const library=new Set<string>(),history=new Set<string>()
  const records:{title:string,href:string,refs:Set<string>}[]=[]
  const scan=(paths:Set<string>,route:string)=>(article:Draft,id:string)=>{
    const refs=references(article)
    for(const path of refs)paths.add(path)
    if(refs.size)records.push({title:article.title.trim()||'未命名文章',href:'#'+route+'/'+id,refs})
  }
  signal.throwIfAborted()
  await visitArticles(await openWorkspaceDatabase(),'drafts',signal,scan(library,'content'))
  await visitArticles(await openWorkspaceDatabase(),'meta',signal,scan(library,'editor'))
  signal.throwIfAborted()
  await visitArticles(await openTasks(),'articles',signal,scan(history,'task'))
  signal.throwIfAborted()
  const referenced=new Set([...library,...history])
  for(const path of unreadable)if(!referenced.has(path))unreadable.delete(path)
  const candidates=[...referenced].filter(path=>files.has(path)&&canRestoreFile(path))
  const damaged=new Set<string>(),missing=new Set<string>()
  let checked=0,images=0
  if(cache&&verify){
    // Only explicit verification reads file bodies, one unique reference at
    // a time. One unreadable file must not hide the rest of the report.
    for(const [index,path] of candidates.entries()){
      verify(index+1,candidates.length)
      signal.throwIfAborted()
      try{
        const response=await cache.match(path)
        signal.throwIfAborted()
        unreadable.delete(path)
        incomplete.delete(path)
        if(!response?.ok){files.delete(path);continue}
        const blob=await response.blob()
        files.set(path,blob.size)
        const hash=await digest(blob,signal)
        const type=blob.type.split(';')[0]||'application/octet-stream'
        if(!completeCachedFile(response,blob)||!await matchesAsset(path,type,originalName(response),hash,signal))damaged.add(path)
        checked++
        if(canRestoreImage(path))images++
      }catch{
        signal.throwIfAborted()
        unreadable.add(path)
      }
      signal.throwIfAborted()
    }
  }
  const problems:Problem[]=[]
  for(const {title,href,refs} of records){
    let count=0
    for(const path of refs)if(!files.has(path)||damaged.has(path)||unreadable.has(path)||incomplete.has(path)){
      missing.add(path)
      count++
    }
    if(count)problems.push({title,href,count})
  }
  const total=group(),current=group(),archived=group(),unused=group()
  for(const [path,bytes] of files){
    add(total,bytes)
    add(library.has(path)?current:history.has(path)?archived:unused,bytes)
  }
  // This is an observation across separate stores, never permission to delete.
  return {total,current,archived,unused,missing:[...missing],problems,
    incomplete:[...incomplete].filter(path=>referenced.has(path)).length,
    images:verify?images:candidates.filter(canRestoreImage).length,verifiable:verify?checked:candidates.length,
    damaged:damaged.size,unreadable:unreadable.size,legacy:[...referenced].filter(path=>!canRestoreFile(path)).length}
}
export type StorageReport=Awaited<ReturnType<typeof inspectStorage>>
