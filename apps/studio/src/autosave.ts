// The workspace already serializes transactions and resolves cross-tab edits.
// Retry only the latest still-mounted snapshot, never a superseded draft.
export function startAutosave<T>(
  save:()=>Promise<T>,saved:(value:T)=>void,failed:(message:string)=>void,
  delays:readonly number[]=[800,2400,6000]
){
  let active=true,attempt=0
  let timer:ReturnType<typeof setTimeout>|undefined
  async function write(){
    timer=undefined
    if(!active)return
    let value:T
    try{
      value=await save()
    }catch(error){
      if(!active)return
      const name=error instanceof Error||error instanceof DOMException?error.name:''
      if(name==='QuotaExceededError'){
        failed('本机存储空间不足，修改尚未保存。请先导出稿件。')
      }else if(name==='InvalidStateError'||name==='VersionError'||name==='SecurityError'){
        failed('本地存储不可用，请先导出稿件，再检查浏览器设置。')
      }else if((!error||['UnknownError','AbortError','TimeoutError','NotReadableError'].includes(name))&&attempt<delays.length){
        timer=setTimeout(write,delays[attempt++])
        failed('本地保存暂时中断，正在自动重试（'+attempt+'/'+delays.length+'）')
      }else failed('本地保存失败，请先导出稿件，检查浏览器存储后再试。')
      return
    }
    if(active)saved(value)
  }
  // A background page can have its timers throttled. Flush a pending retry
  // before suspension, without racing an in-flight IndexedDB transaction.
  function flush(){
    if(timer===undefined)return
    clearTimeout(timer)
    void write()
  }
  function visibility(){if(document.visibilityState==='hidden')flush()}
  window.addEventListener('pagehide',flush)
  document.addEventListener('visibilitychange',visibility)
  void write()
  return ()=>{
    active=false
    clearTimeout(timer)
    window.removeEventListener('pagehide',flush)
    document.removeEventListener('visibilitychange',visibility)
  }
}
