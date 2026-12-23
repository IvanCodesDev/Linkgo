import {useEffect,useState} from 'react'
import type {Destination} from './data'
import {chooseVault,forgetVault,lastVault,supportsVault,vaultLocation,writable,type Vault} from './obsidianVault'

export function ObsidianPicker({choose}:{choose:(value?:Destination)=>void}){
  const [vault,setVault]=useState<Vault>()
  const [ready,setReady]=useState(false)
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const supported=supportsVault()
  function show(value?:Vault,allowed=false){
    setVault(value)
    setReady(allowed)
    choose(value&&allowed?vaultLocation(value):undefined)
  }
  useEffect(()=>{
    let live=true
    if(supported)void lastVault().then(async saved=>{
      const granted=saved&&await writable(saved)
      if(live)show(saved,granted)
    }).catch(()=>{if(live)setError('上次选择的仓库不可用，请重新选择')})
      .finally(()=>{if(live)setBusy(false)})
    return ()=>{live=false}
  },[])
  async function change(action:'choose'|'allow'|'forget'){
    setBusy(true)
    setError('')
    choose()
    try{
      if(action==='forget'){await forgetVault();show()}
      else if(action==='allow'&&vault){
        if(!await writable(vault,true))throw Error('需要读写权限才能保存到该仓库')
        show(vault,true)
      }else show(await chooseVault(),true)
    }catch(e){
      show(vault,ready)
      if(!(e instanceof Error&&e.name==='AbortError'))setError(e instanceof Error&&e.name==='Error'?e.message:'无法访问仓库，请检查目录和读写权限')
    }finally{setBusy(false)}
  }
  return <section className="doc-place">
    <div className="doc-name"><strong>Obsidian</strong>
      {supported&&<>
        {vault&&!ready&&<button disabled={busy} onClick={()=>change('allow')}>允许写入</button>}
        <button disabled={busy} onClick={()=>change('choose')}>{vault?'更换仓库':'选择仓库'}</button>
        {vault&&<button disabled={busy} onClick={()=>change('forget')}>忘记仓库</button>}
      </>}
    </div>
    {!supported?<p role="alert">请使用桌面版 Chrome 或 Edge 打开本机文章编辑器。</p>:
      <p>{vault?vaultLocation(vault).label+' · 同名笔记自动编号':'选择包含 .obsidian 的仓库根目录，笔记和附件将存入 LinkGo 文件夹。'}</p>}
    {error&&<p role="alert">{error}</p>}
  </section>
}
