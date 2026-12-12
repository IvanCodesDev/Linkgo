import {memo,useEffect,useMemo,useState} from 'react'
import {cleanBody} from './data'
import {hasFormula} from './formulaSyntax'

export function useFormulaPreview(body:string){
  const html=useMemo(()=>cleanBody(body),[body])
  const math=useMemo(()=>hasFormula(html),[html])
  const [renderer,setRenderer]=useState<typeof import('./formulaBody')>()
  useEffect(()=>{
    if(!math||renderer)return
    let active=true
    void import('./formulaBody').then(module=>{
      if(active)setRenderer(module)
    }).catch(error=>console.error('公式引擎加载失败',error))
    return ()=>{active=false}
  },[math,renderer])
  return useMemo(()=>math&&renderer?renderer.formulaBody(html):html,[html,math,renderer])
}

export const ArticleBody=memo(function ArticleBody({body,className='',label}:{body:string,className?:string,label?:string}){
  const html=useFormulaPreview(body)
  return <div className={'article-body '+className} aria-label={label} dangerouslySetInnerHTML={{__html:html}}/>
})
