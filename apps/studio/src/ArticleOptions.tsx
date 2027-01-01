import {CoverUpload} from './CoverUpload'
import {Choice} from './Choice'
import {useEffect, useMemo, useRef, useState} from 'react'
import type {Draft} from './data'
import {createPictureCheck} from './preflight'
import {ExcerptField} from './ExcerptField'
import {canRestoreFile,canRestoreImage,filePath,repairFiles} from './articleFiles'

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
  function reportFailure(failed:string[]){
    checkPictures.invalidate(failed)
    setResult({sources,failed})
  }
  return {attempt,reportFailure,retry:()=>{setResult(undefined);setAttempt(n=>n+1)},checking:sources.length>0&&result?.sources!==sources,failed:result?.sources===sources?result.failed:[]}
}

export function ImageRepair({failed,retry,allowBackup=false,onBusy,showRetry=true}:{
  failed:string[],retry:()=>void,allowBackup?:boolean,onBusy?:(busy:boolean)=>void,showRetry?:boolean
}){
  const input=useRef<HTMLInputElement>(null)
  const backup=useRef<HTMLInputElement>(null)
  const pending=useRef<AbortController|null>(null)
  const [progress,setProgress]=useState('')
  const [error,setError]=useState('')
  const needed=[...new Set(failed.map(src=>filePath(src)??src).filter(allowBackup?canRestoreFile:canRestoreImage))]
  const count=needed.length
  const mixed=needed.some(path=>!canRestoreImage(path))
  useEffect(()=>()=>{pending.current?.abort();pending.current=null},[])
  async function repair(files:File[],fromBackup=false){
    if(!files.length||pending.current)return
    const controller=new AbortController()
    pending.current=controller
    onBusy?.(true)
    setError('')
    try{
      let matched:string[]
      if(allowBackup&&(fromBackup||!mixed&&files.some(file=>/\.zip$/i.test(file.name)))){
        if(files.length!==1)throw new Error('请单独选择一份文章库备份。')
        setProgress('正在检查备份…')
        const {repairFromBackup}=await import('./libraryBackup')
        matched=await repairFromBackup(files[0],needed,controller.signal,setProgress)
        if(!matched.length)throw new Error(mixed?'这份备份没有匹配的文件。':'这份备份没有匹配的原图。')
      }else{
        matched=await repairFiles(needed,files,controller.signal,n=>setProgress('正在匹配 '+n+'/'+files.length))
      }
      if(controller.signal.aborted)return
      if(matched.length)retry()
      else setError(mixed?'没有匹配的文件，请选择原文件并保留附件原名。':'没有匹配的原图，请选择最初使用的图片。')
    }catch(err){
      if(!controller.signal.aborted)setError(err instanceof Error?err.message:'无法补回文件，请重试。')
    }finally{
      if(pending.current===controller){
        pending.current=null
        onBusy?.(false)
        setProgress('')
        // A write already handed to Cache.put can still finish after cancel.
        // Recheck only when the in-flight operation has settled.
        if(controller.signal.aborted)retry()
      }
    }
  }
  return <div className="repair-actions">
    {count>0&&<>
      {allowBackup&&<span className="muted">{mixed?'只补回匹配的文件，普通附件需保留原名。':'可选择原图或一份文章库 ZIP，仅补回匹配的图片。'}</span>}
      <input ref={input} type="file" accept={mixed?undefined:allowBackup?'image/*,.zip':'image/*'} multiple hidden onChange={e=>{
        const files=Array.from(e.target.files??[])
        e.target.value=''
        void repair(files)
      }}/>
      <button className="text-action" disabled={!!progress} onClick={()=>input.current?.click()}>{progress||(mixed?'补回原文件（'+count+' 个）':'补回原图（'+count+' 张）')}</button>
      {mixed&&!progress&&<>
        <input ref={backup} type="file" accept=".zip" hidden onChange={e=>{
          const files=Array.from(e.target.files??[])
          e.target.value=''
          void repair(files,true)
        }}/>
        <button className="text-action" onClick={()=>backup.current?.click()}>从文章库备份补回</button>
      </>}
      {progress&&<button className="text-action" onClick={()=>pending.current?.abort()}>取消</button>}
    </>}
    {showRetry&&<button className="text-action" disabled={!!progress} onClick={retry}>重新检查</button>}
    {error&&<span role="alert">{error}</span>}
  </div>
}

export function ArticleOptions({article,images,update,onBusy,previewVersion}:{onBusy:(busy:boolean)=>void,article:Draft,images:ArticleImage[],update:(change:Partial<Draft>)=>void,previewVersion:number}){
  const covers=useMemo(()=>{
    const options=new Map<string,string>()
    images.forEach(({src,alt},index)=>{
      if(src&&!options.has(src))options.set(src,'正文第 '+(index+1)+' 张图'+(alt?' · '+alt:''))
    })
    return options
  },[images])
  return <details className="article-options">
    <summary>简介与封面<span className="muted">{article.excerpt?.trim()||article.cover?'已设置':'选填'}</span></summary>
    <div className="option-fields">
      <ExcerptField article={article} update={update}/>
      <div>文章封面<Choice label="文章封面" value={article.cover||''} onChange={value=>{if(value!==article.cover)update({cover:value||undefined,coverCrop:undefined})}} options={[
        ['','无封面'],...(article.cover&&!covers.has(article.cover)?[[article.cover,'当前封面']]:[]),
        ...covers
      ]}/></div>
      <CoverUpload previewVersion={previewVersion} cover={article.cover} crop={article.coverCrop} batch={{article,update}}
        onChange={(cover,coverCrop)=>update({cover,coverCrop})} onBusy={onBusy}/>
    </div>
  </details>
}
