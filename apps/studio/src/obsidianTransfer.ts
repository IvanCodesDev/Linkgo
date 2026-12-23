import {inspectFolderMarkdown} from './obsidianImport'
import {importMarkdown,validatePicture} from './markdownImport'
import {isTarget} from './deliveryTargets'

function unpack(form:FormData,key:string,path:unknown){
  const file=form.get(key)
  if(!(file instanceof File)||typeof path!=='string'||path.length>2048||
    /[\\:\x00-\x1f]/.test(path)||path.split('/').some(part=>!part||part.startsWith('.')))
    throw Error('笔记或图片路径无效，请重新从 Obsidian 发送')
  const local=new File([file],path.split('/').at(-1)!,{type:file.type})
  Object.defineProperty(local,'webkitRelativePath',{value:'Vault/'+path})
  return local
}

export async function prepareObsidian(form:FormData,signal:AbortSignal){
  const info=JSON.parse(String(form.get('meta')))
  if(!info||!Array.isArray(info.images)||info.images.length>1000||
    !Array.isArray(info.targets)||info.targets.some((id:unknown)=>typeof id!=='string'||id==='obsidian'||!isTarget(id))||
    typeof info.excerpt!=='string'||new Set(info.targets).size!==info.targets.length)
    throw Error('笔记信息或目标平台无效，请更新 Obsidian 插件后重试')
  const note=unpack(form,'note',info.note)
  const images=info.images.map((path:unknown,i:number)=>unpack(form,'image'+i,path))
  const plan=await inspectFolderMarkdown(note,[note,...images],new Map(),signal,true)
  if(plan.missing.length)throw Error('缺少图片「'+plan.missing[0].split('/').pop()+'」，请在 Obsidian 检查引用后重新发送')
  if(info.cover){
    const cover=unpack(form,'cover',info.cover)
    validatePicture(cover,cover.name)
    if(!plan.obsidian)throw Error('无法读取笔记封面')
    plan.obsidian.cover=cover
  }
  plan.excerpt=info.excerpt.trim()||undefined
  return {plan,targets:info.targets as string[]}
}

export async function receiveObsidian(ticket:string,signal:AbortSignal,progress:(label:string)=>void){
  if(!/^[a-f0-9-]{36}$/.test(ticket))throw Error('请从 Obsidian 插件重新发送')
  const result=await fetch('/_linkgo/obsidian',{method:'POST',redirect:'error',signal,
    headers:{'X-LinkGo-Obsidian':'take','X-LinkGo-Ticket':ticket}})
  if(!result.ok||!result.headers.get('content-type')?.startsWith('multipart/form-data;'))
    throw Error('笔记已接收或已过期，请查看文章库或从 Obsidian 重新发送')
  const {plan,targets}=await prepareObsidian(await result.formData(),signal)
  const article=await importMarkdown(plan,signal,progress)
  return {...article,id:'source-'+ticket,targets}
}
