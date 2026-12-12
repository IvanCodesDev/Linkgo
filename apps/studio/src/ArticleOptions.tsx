import {CoverUpload} from './CoverUpload'
import {Choice} from './Choice'
import {useEffect, useMemo, useState} from 'react'
import type {Draft} from './data'
import {createPictureCheck} from './preflight'

export type ArticleImage = {src:string, alt:string}

type CheckResult = {sources:string[], failed:string[]}
export function useImageCheck(sources:string[]) {
  const [checkPictures]=useState(()=>createPictureCheck())
  const [attempt,setAttempt]=useState(0)
  const [result,setResult]=useState<CheckResult>()
  useEffect(()=>{
    const controller=new AbortController()
    checkPictures(sources,controller.signal).then(failed=>{
      if(!controller.signal.aborted)setResult({sources,failed})
    }).catch(()=>{
      if(!controller.signal.aborted)setResult({sources,failed:sources})
    })
    return ()=>controller.abort()
  },[sources,attempt,checkPictures])
  return {retry:()=>{setResult(undefined);setAttempt(n=>n+1)},checking:sources.length>0&&result?.sources!==sources,failed:result?.sources===sources?result.failed:[]}
}

export function ArticleOptions({article,images,update,onBusy}:{onBusy:(busy:boolean)=>void,article:Draft,images:ArticleImage[],update:(change:Partial<Draft>)=>void}){
  const covers=useMemo(()=>{
    const options=new Map<string,string>()
    images.forEach(({src,alt},index)=>{
      if(src&&!options.has(src))options.set(src,'正文第 '+(index+1)+' 张图'+(alt?' · '+alt:''))
    })
    return options
  },[images])
  return <details className="article-options">
    <summary>摘要与封面<span className="muted">{article.excerpt||article.cover?'已设置':'选填'}</span></summary>
    <div className="option-fields">
      <label>文章摘要<textarea rows={3} placeholder="填写文章摘要" value={article.excerpt||''} onChange={e=>update({excerpt:e.target.value})}/></label>
      <div>文章封面<Choice label="文章封面" value={article.cover||''} onChange={value=>update({cover:value||undefined})} options={[
        ['','无封面'],...(article.cover&&!covers.has(article.cover)?[[article.cover,'当前封面']]:[]),
        ...covers
      ]}/></div>
      <CoverUpload key={article.id} cover={article.cover} onChange={cover=>update({cover})} onBusy={onBusy}/>
    </div>
  </details>
}
