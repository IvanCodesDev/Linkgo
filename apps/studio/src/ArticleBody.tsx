import {memo,useEffect,useMemo,useState} from 'react'
import {cleanBody} from './data'
import {followArticleLink} from './articleAnchors'
import {GlyphsRequired} from './formulaGlyphs'
import {hasFormula} from './formulaSyntax'

const loadFormulaEngine=()=>import('./formulaBody')
type Engine=Pick<Awaited<ReturnType<typeof loadFormulaEngine>>,'createFormulaRenderer'>

export function useFormulaPreview(body:string,load:()=>Promise<Engine>=loadFormulaEngine){
  const [renderer,setRenderer]=useState<(body:string)=>string>()
  const {html,extra}=useMemo(()=>{
    try{return {html:renderer?renderer(body):cleanBody(body)}}
    catch(error){
      if(!(error instanceof GlyphsRequired))throw error
      return {html:cleanBody(body),extra:error.load}
    }
  },[body,renderer])
  const math=useMemo(()=>!renderer&&hasFormula(html),[html,renderer])
  useEffect(()=>{
    if(!math&&!extra)return
    let active=true
    let timer:ReturnType<typeof setTimeout>|undefined
    let attempts=0
    const retry=()=>{
      clearTimeout(timer)
      window.removeEventListener('online',retry)
      attempts++
      void (extra?extra().then(load):load()).then(module=>{
        if(active)setRenderer(()=>module.createFormulaRenderer())
      }).catch(()=>{
        if(!active)return
        // Retry a transient chunk error once. After that wait for an
        // actual reconnection instead of polling or remounting the editor.
        if(attempts===1)timer=setTimeout(retry,2000)
        window.addEventListener('online',retry,{once:true})
      })
    }
    retry()
    return ()=>{
      active=false
      clearTimeout(timer)
      window.removeEventListener('online',retry)
    }
  },[math,extra,load])
  return html
}

export const ArticleBody=memo(function ArticleBody({body,className='',label}:{body:string,className?:string,label?:string}){
  const html=useFormulaPreview(body)
  return <div className={'article-body '+className} aria-label={label} onClick={followArticleLink} dangerouslySetInnerHTML={{__html:html}}/>
})
