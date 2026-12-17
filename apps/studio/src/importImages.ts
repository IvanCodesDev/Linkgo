// Keep four reads in flight without waiting for the slowest image in a group.
// A cancelled import or fatal storage error stops all remaining work, including
// progress updates and late writes to the caller's retry cache.
export async function importImages<T>(items:readonly T[],signal:AbortSignal,
  save:(item:T,signal:AbortSignal)=>Promise<void>,progress:(done:number,total:number)=>void){
  signal.throwIfAborted()
  if(!items.length)return
  const group=new AbortController()
  const cancel=()=>group.abort(signal.reason)
  let done=0,cursor=0
  async function consume(){
    while(cursor<items.length){
      group.signal.throwIfAborted()
      try{
        await save(items[cursor++],group.signal)
        group.signal.throwIfAborted()
        progress(++done,items.length)
      }catch(error){
        group.abort(error)
        throw group.signal.reason
      }
    }
  }
  signal.addEventListener('abort',cancel,{once:true})
  try{
    progress(0,items.length)
    await Promise.all(Array.from({length:Math.min(items.length,4)},consume))
    signal.throwIfAborted()
  }finally{signal.removeEventListener('abort',cancel)}
}
