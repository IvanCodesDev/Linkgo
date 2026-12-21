import type {ChangeDesc,Text} from '@codemirror/state'

type Range={from:number,to:number}
type Load<T>=(signal:AbortSignal,progress:(label:string)=>void)=>Promise<T>

const startsMarkdownBlock=/^ {0,3}(?:#{1,6}[ \t]+|\x60{3}|~{3}|<table\b|<details\b|>|[-*+][ \t]+|\d{1,9}[.)][ \t]+|\$\$|(?:-{3,}|\*{3,}|_{3,})[ \t]*$|(?:\|[ \t]*)?:?-{3,}:? *\|)/m
export const hasPasteDefinitions=(text:string)=>text.includes('<span id="lg-')||
  text.includes(']:')&&/^[ \t]*(?:>[ \t]*)*\[[^\n]{1,999}\]:/m.test(text)

// Read the live document after queued image imports. Two characters of
// context are insufficient for indented lines or trailing spaces.
export function separatePastedBlocks(doc:Text,{from,to}:Range,source:string){
  if(!startsMarkdownBlock.test(source)&&!/\r?\n[ \t]*\r?\n/.test(source)&&
    !(source.includes(']:')&&hasPasteDefinitions(source)))return source
  const first=doc.lineAt(from),last=doc.lineAt(to)
  const left=doc.sliceString(first.from,from)
  const right=doc.sliceString(to,last.to)
  const before=left.trim()?2:first.number>1&&doc.line(first.number-1).text.trim()?1:0
  const after=right.trim()?2:last.number<doc.lines&&doc.line(last.number+1).text.trim()?1:0
  const value=source.replace(/\r\n?/g,'\n')
  const prefix=Math.max(0,before-(value.startsWith('\n\n')?2:value.startsWith('\n')?1:0))
  const suffix=Math.max(0,after-(value.endsWith('\n\n')?2:value.endsWith('\n')?1:0))
  // Four spaces would turn the pasted heading into a code block.
  const indent=left&&!left.trim()&&/^(?: {4}|\t)/.test(left)
  return '\n'.repeat(Math.max(prefix,indent?1:0))+value+'\n'.repeat(suffix)
}

// Files and remote pastes share one insertion order. Positions belong to the
// document at paste time, so every intervening edit must move pending ranges.
export function createEditorImports(
  status:(label:string)=>void,
  notify:(message:string)=>void
){
  const pending=new Set<Range>()
  let controller=new AbortController()
  let tail=Promise.resolve()
  let label=''
  function report(){
    status(pending.size>1?label+' · 另有 '+(pending.size-1)+' 项等待中':label)
  }
  function enqueue<T>(range:Range,name:string,load:Load<T>,insert:(range:Range,source:T)=>void){
    const slot={from:range.from,to:range.to}
    const {signal}=controller
    pending.add(slot)
    if(pending.size===1)label=name
    report()
    function progress(value:string){
      if(signal.aborted)return
      label=value
      report()
    }
    tail=tail.then(async()=>{
      if(signal.aborted)return
      progress(name)
      try{
        const source=await load(signal,progress)
        if(!signal.aborted&&source)insert(slot,source)
      }catch(error){
        if(!signal.aborted)notify(error instanceof Error?error.message:'导入失败，请重试。')
      }finally{
        if(pending.delete(slot)&&!pending.size)progress('')
      }
    })
    return tail
  }
  function map(changes:ChangeDesc){
    for(const range of pending){
      // If the selection changed under us, never replace newly typed text.
      const touched=changes.touchesRange(range.from,range.to)
      const start=changes.mapPos(range.from,1)
      const end=Math.max(start,changes.mapPos(range.to,-1))
      range.from=touched?end:start
      range.to=end
    }
  }
  // A text-only import can finish before a picture-heavy paste at the same
  // cursor. Join the queue in that case so the second paste sees the first.
  function insertReady(range:Range,source:string,insert:(range:Range,source:string)=>void){
    if(pending.size)return enqueue(range,'正在插入粘贴内容…',async()=>source,insert)
    insert(range,source)
  }
  function cancel(){
    controller.abort()
    controller=new AbortController()
    pending.clear()
    tail=Promise.resolve()
    label=''
    report()
  }
  return {enqueue,insertReady,map,cancel,get busy(){return pending.size>0}}
}
