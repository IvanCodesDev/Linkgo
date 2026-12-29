import {wordAttr,wordChild} from './wordTableImport'

type Definition={format:string,start:number}
type Sequence={levels:Map<number,Definition>,counters:number[]}
const value=(node:Element|undefined,key:string)=>wordAttr(wordChild(node,key),'val')
function definition(node:Element|undefined,base?:Definition,override=''):Definition{
  const start=override||value(node,'start')
  return {format:value(node,'numFmt')||base?.format||'decimal',
    start:/^\d{1,9}$/.test(start)?Number(start):base?.start??1}
}

// IDs, not the order of XML elements, connect a paragraph to a list.
// Different instances of an abstract list can have independent restarts.
export function wordNumbering(document:Document|undefined){
  const formats=new Map<string,Map<number,Definition>>()
  const sequences=new Map<string,Sequence>()
  for(const node of document?.getElementsByTagNameNS('*','abstractNum')??[]){
    const levels=new Map<number,Definition>()
    for(const item of node.children){
      if(item.localName==='lvl')levels.set(Number(wordAttr(item,'ilvl')),definition(item))
    }
    formats.set(wordAttr(node,'abstractNumId'),levels)
  }
  for(const node of document?.getElementsByTagNameNS('*','num')??[]){
    const levels=new Map(formats.get(value(node,'abstractNumId')))
    for(const override of node.children){
      if(override.localName!=='lvlOverride')continue
      const index=Number(wordAttr(override,'ilvl'))
      levels.set(index,definition(wordChild(override,'lvl'),levels.get(index),value(override,'startOverride')))
    }
    sequences.set(wordAttr(node,'numId'),{levels,counters:[]})
  }
  // Keep counters separate from the DOM stack. Intervening prose ends
  // the HTML list but does not necessarily restart Word's numbering.
  return (props:Element|undefined,inherited:Element[]=[])=>{
    const numbering=wordChild(props,'numPr')
    let id=value(numbering,'numId')
    let level=value(numbering,'ilvl')
    for(const style of inherited){
      if(id&&level||id==='0')break
      const parent=wordChild(style,'numPr')
      id||=value(parent,'numId')
      level||=value(parent,'ilvl')
    }
    if(!id||id==='0')return
    const index=/^[0-8]$/.test(level)?Number(level):0
    const sequence=sequences.get(id)
    const item=sequence?.levels.get(index)
    if(item?.format==='none')return
    if(sequence)sequence.counters.length=index+1
    if(item?.format==='bullet')return {id,index}
    const number=sequence?.counters[index]??item?.start??1
    if(sequence)sequence.counters[index]=number+1
    return {id,index,number}
  }
}
