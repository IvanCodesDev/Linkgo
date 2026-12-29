import {wordElements} from './wordParts'
import {wordChild,wordAttr,wordFlag} from './wordTableImport'

// Direct children only. Descendants in pPrChange and rPrChange describe
// old tracked formatting and should not affect today's visible document.
export const wordValue=(node:Element|undefined,key:string)=>wordAttr(wordChild(node,key),'val')

export function wordStyles(document:Document|undefined){
  const styles=new Map(wordElements(document,'style').map(n=>[wordAttr(n,'styleId'),n]))
  const chains=new Map<string,Element[]>()
  function inherited(id:string,kind:'paragraph'|'character',key:'pPr'|'rPr'){
    if(!id||!styles.has(id))return []
    const cache=kind+'/'+key+'/'+id
    const cached=chains.get(cache)
    if(cached)return cached
    const chain:Element[]=[],seen=new Set<string>()
    while(id&&!seen.has(id)&&seen.size<32){
      seen.add(id)
      const style=styles.get(id)
      if(!style||wordAttr(style,'type')&&wordAttr(style,'type')!==kind)break
      const props=wordChild(style,key)
      if(props)chain.push(props)
      id=wordValue(style,'basedOn')
    }
    chains.set(cache,chain)
    return chain
  }
  function runFormat(node:Element){
    const props=wordChild(node,'rPr')
    const style=wordValue(props,'rStyle')
    const chars=inherited(style,'character','rPr')
    let paragraph=node.parentElement
    while(paragraph&&paragraph.localName!=='p')paragraph=paragraph.parentElement
    const paraId=wordValue(wordChild(paragraph??undefined,'pPr'),'pStyle')
    const para=inherited(paraId,'paragraph','rPr')
    // Direct formatting takes priority, including an explicit false.
    // Only inherit visibility from a paragraph. Its font and emphasis
    // belong to the heading or paragraph, not to every individual word.
    function flag(name:string){
      const direct=wordChild(props,name)
      if(direct)return wordFlag(direct)
      for(const child of chars){
        const setting=wordChild(child,name)
        if(setting)return wordFlag(setting)
      }
      if(name==='vanish'||name==='webHidden')for(const child of para){
        const setting=wordChild(child,name)
        if(setting)return wordFlag(setting)
      }
      return false
    }
    return {style,flag,vertical:wordValue(props,'vertAlign')}
  }
  return {
    styleName:(id:string)=>wordValue(styles.get(id),'name')||id,
    paragraphStyles:(id:string)=>inherited(id,'paragraph','pPr'),
    runFormat
  }
}
