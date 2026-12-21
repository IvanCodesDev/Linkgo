// One animation frame coalesces trackpad events. Ignore the scroll we caused,
// but allow the user to take over either side before its next event.
export function pairScroll(source:HTMLElement,preview:HTMLElement){
  let leader=source,frame=0
  const applied=new WeakMap<HTMLElement,number>()
  const schedule=()=>{
    if(frame)return
    frame=requestAnimationFrame(()=>{
      frame=0
      const target=leader===source?preview:source
      const range=leader.scrollHeight-leader.clientHeight
      const limit=target.scrollHeight-target.clientHeight
      if(range<=0||limit<=0)return
      const offset=Math.min(limit,Math.max(0,leader.scrollTop*limit/range))
      if(Math.abs(target.scrollTop-offset)<0.5)return
      target.scrollTop=offset
      applied.set(target,target.scrollTop)
    })
  }
  function onScroll(event:Event){
    const node=event.currentTarget as HTMLElement
    const last=applied.get(node)
    applied.delete(node)
    if(last!==undefined&&Math.abs(node.scrollTop-last)<0.5)return
    leader=node
    schedule()
  }
  for(const node of [source,preview])node.addEventListener('scroll',onScroll,{passive:true})
  preview.addEventListener('load',schedule,true)
  schedule()
  return ()=>{
    if(frame)cancelAnimationFrame(frame)
    for(const node of [source,preview])node.removeEventListener('scroll',onScroll)
    preview.removeEventListener('load',schedule,true)
  }
}
