import {ImageBackoff} from '../../extension/imageMetadata.mjs'

// One limiter per user action. Finish reads already in flight, but do not
// probe another size or another queued file on a rate-limited origin.
// Cached bytes, independent mirrors and the next explicit retry still work.
export function imageBatchReader<Args extends unknown[],Result>(read:(url:string,...args:Args)=>Promise<Result>){
  const blocked=new Set<string>()
  return async(url:string,...args:Args)=>{
    let site=''
    if(/^https:\/\//i.test(url)){
      try{site=new URL(url).origin}catch{ /* Leave address validation to the reader. */ }
    }else if(url.startsWith('attachment:'))site='notion:attachment'
    if(site&&blocked.has(site))throw new ImageBackoff()
    try{return await read(url,...args)}
    catch(error){
      if(site&&error instanceof ImageBackoff)blocked.add(site)
      throw error
    }
  }
}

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
