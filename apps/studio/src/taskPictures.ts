import {isLocalImage} from './articleFiles'
import type {TaskArticle} from './tasks'
import {coversFor} from './variants'
import {renderDraftBody} from './markdown'
import {checkPictures,distributionCover,imageProblems,inspectBody} from './preflight'

export type TaskPictureResult={failed:string[],problems:string[]}

// A task keeps its own immutable manuscript, even if the draft was edited
// or deleted. Share a concurrent scan, but never cache successful file reads.
export function createTaskPictureCheck(article:TaskArticle,check=checkPictures){
  const local=(src:string)=>article.savedPictures?.get(src)??src
  let pictures:string[]|undefined
  const pending=new WeakMap<AbortSignal,Map<string|undefined,Promise<TaskPictureResult>>>()
  async function scan(signal:AbortSignal,cover:string|undefined):Promise<TaskPictureResult>{
    signal.throwIfAborted()
    pictures??=inspectBody(renderDraftBody(article)).pictures.map(local)
    if(!cover){
      const local=[...new Set(pictures.filter(isLocalImage))]
      const failed=local.length?await check(local,signal):[]
      signal.throwIfAborted()
      return {failed,problems:imageProblems(pictures,undefined,failed)}
    }
    // A body-only retry and a full retry can run together. Do not make
    // Baijiahao wait for a separate cover or inherit its failure.
    const body=await request(signal,undefined)
    signal.throwIfAborted()
    const separate=isLocalImage(cover)&&!pictures.includes(cover)
    const failed=separate?[...body.failed,...await check([cover],signal)]:body.failed
    signal.throwIfAborted()
    return {failed,problems:imageProblems(pictures,cover,failed)}
  }
  function request(signal:AbortSignal,cover:string|undefined){
    let group=pending.get(signal)
    if(!group)pending.set(signal,group=new Map())
    let current=group.get(cover)
    if(!current){
      current=scan(signal,cover).finally(()=>group.delete(cover))
      group.set(cover,current)
    }
    return current
  }
  return (signal:AbortSignal,targets=article.targets)=>{
    if(!article.variants){
      const cover=distributionCover(article.cover,targets)
      return request(signal,cover&&local(cover))
    }
    const covers=coversFor(article,targets).map(local)
    if(covers.length<=1)return request(signal,covers[0])
    return Promise.all(covers.map(cover=>request(signal,cover))).then(results=>({
      failed:[...new Set(results.flatMap(r=>r.failed))],problems:[...new Set(results.flatMap(r=>r.problems))]
    }))
  }
}

// The permission to send applies to the requested subset, but the repair
// panel belongs to the entire task. A skipped cover has not been repaired.
export function pictureReport(article:TaskArticle,targets:readonly string[]|undefined,next:TaskPictureResult,previous?:TaskPictureResult){
  const local=(src:string)=>article.savedPictures?.get(src)??src
  if(article.variants){
    const checked=new Set(coversFor(article,targets??article.targets).map(local))
    const skipped=coversFor(article,article.targets).map(local).filter(src=>!checked.has(src)&&previous?.failed.includes(src))
    if(!skipped.length)return next
    const pictures=inspectBody(renderDraftBody(article)).pictures.map(local)
    const retain=skipped.filter(src=>!pictures.includes(src))
    return retain.length?{failed:[...next.failed,...retain],problems:[...new Set([...next.problems,'封面图片无法读取'])]}:next
  }
  const source=distributionCover(article.cover,article.targets)
  const cover=source&&local(source)
  if(!cover||distributionCover(cover,targets)||!previous?.failed.includes(cover))return next
  const pictures=inspectBody(renderDraftBody(article)).pictures.map(local)
  const failed=pictures.includes(cover)?next.failed:[...next.failed,cover]
  return {failed,problems:imageProblems(pictures,cover,failed)}
}
