import type {Ref} from 'react'
import {Settings2,UserRound} from 'lucide-react'
import type {Draft} from './data'
import type {BackupSnapshot} from './workspace'
import {isTarget} from './deliveryTargets'
import {PlatformPicker} from './PlatformPicker'
import {useDistribution} from './useDistribution'

// Keep the picker, preflight state and dialogs together. Leaving the editor
// cancels its pending checks without loading them on library/history visits.
export function EditorTargets({draft,snapshot,update,coverBusy,importBusy,submit,onRepair,onPanel,validate}:{
  draft:Draft,snapshot:BackupSnapshot,update:(change:Partial<Draft>)=>void,
  coverBusy:boolean,importBusy:boolean,submit:Ref<HTMLButtonElement>,
  onRepair:(checks:Map<string,boolean>)=>void,onPanel:(panel:'accounts'|'platforms')=>void,validate:()=>boolean
}){
  const mediaBusy=coverBusy||importBusy
  const {start,inspect,busy,error,dialog}=useDistribution(draft,undefined,mediaBusy,{
    saved:{snapshot,draft},onRepair
  })
  const count=draft.targets.filter(isTarget).length
  function distribute(){
    if(!validate())return
    if(count)void start(draft)
    else location.hash='content/'+draft.id
  }
  return <>
    <aside><div className="platform-title"><h2>目标平台</h2>
      <div className="platform-tools">
        <button aria-label="检测账号状态" onClick={()=>onPanel('accounts')}><UserRound/>账号</button>
        <button aria-label="平台组合与单独设置" disabled={mediaBusy||busy} onClick={()=>onPanel('platforms')}><Settings2/>设置</button>
      </div></div>
      <PlatformPicker targets={draft.targets} update={update}/>
      {count>0&&<button className="inspect-delivery" disabled={busy||mediaBusy}
        onClick={()=>inspect(draft)}>分发前检查 · 已选 {count} 个平台</button>}
      {error&&<p role="alert">{error}</p>}
      <button ref={submit} className="primary" disabled={busy||mediaBusy} onClick={distribute}>{importBusy?'正在导入正文…':coverBusy?'正在保存封面…':busy?'正在检查稿件…':'一键分发'}</button>
    </aside>
    {dialog}
  </>
}
