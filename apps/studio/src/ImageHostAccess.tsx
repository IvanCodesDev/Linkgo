import {useEffect,useRef,useState} from 'react'
import {requestImageAccess} from './imageAccess'

// Do not show a path, query string or server error in a permission prompt.
export function ImageHostAccess({hosts,finish,disabled=false}:{
  hosts:string[],finish:(granted:string[])=>void,disabled?:boolean
}){
  const [busy,setBusy]=useState(false)
  const [denied,setDenied]=useState(false)
  const [excluded,setExcluded]=useState<string[]>([])
  const selected=hosts.length===1?hosts:hosts.filter(host=>!excluded.includes(host))
  const active=useRef(false)
  useEffect(()=>{
    active.current=true
    return ()=>{active.current=false}
  },[])
  async function request(){
    setBusy(true)
    const granted=await requestImageAccess(selected)
    if(!active.current)return
    setBusy(false)
    setDenied(!granted)
    finish(granted?selected:[])
  }
  return <div className="image-host-access">
    {hosts.length===1?<span>{hosts[0]}</span>:<div className="image-hosts" role="group" aria-label="选择信任的图床">
      {hosts.map(host=><label key={host}><input type="checkbox" checked={!excluded.includes(host)} disabled={disabled||busy}
        onChange={event=>setExcluded(event.currentTarget.checked?excluded.filter(item=>item!==host):[...excluded,host])}/>{host}</label>)}
    </div>}
    <button type="button" className="text-action" disabled={disabled||busy||!selected.length} onClick={request}>允许读取图床</button>
    {denied&&<span role="status">未获得访问权限，可改用本地原图。</span>}
  </div>
}

type Access={hosts:string[],finish:(granted:string[])=>void}
export function usePasteAccess(){
  const [access,setAccess]=useState<Access>()
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(access)dialog.current?.showModal()},[access])
  function ask(hosts:string[],signal:AbortSignal){
    signal.throwIfAborted()
    return new Promise<string[]>(resolve=>{
      const cancel=()=>finish([])
      function finish(granted:string[]){
        signal.removeEventListener('abort',cancel)
        setAccess(undefined)
        resolve(granted)
      }
      signal.addEventListener('abort',cancel,{once:true})
      setAccess({hosts,finish})
    })
  }
  const prompt=access&&<dialog ref={dialog} className="duplicate" aria-labelledby="paste-access"
    onCancel={()=>access.finish([])}>
    <div className="modal-head"><h2 id="paste-access">图床原图未能读取</h2></div>
    <p>{access.hosts.length>1?'只勾选你信任的域名。':'确认信任该域名后，可允许扩展访问并重试。'}跳过会保留公开链接，临时签名图片需手动补图。</p>
    <ImageHostAccess {...access}/>
    <button className="text-action" onClick={()=>access.finish([])}>跳过并继续粘贴</button>
  </dialog>
  return {ask,prompt}
}
