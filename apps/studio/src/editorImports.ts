import type {ChangeDesc} from '@codemirror/state'

type Range={from:number,to:number}
type Load=(signal:AbortSignal,progress:(label:string)=>void)=>Promise<string>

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
  function enqueue(range:Range,name:string,load:Load,insert:(range:Range,source:string)=>void){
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
  function cancel(){
    controller.abort()
    controller=new AbortController()
    pending.clear()
    tail=Promise.resolve()
    label=''
    report()
  }
  return {enqueue,map,cancel}
}
