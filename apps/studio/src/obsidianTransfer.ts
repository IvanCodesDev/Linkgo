import {inspectFolderMarkdown} from './obsidianImport'
import {importMarkdown,validatePicture,type MarkdownPlan} from './markdownImport'
import {attachmentSuffix,formats,isObsidianNoteId,noteAsset} from './markdownMetadata'
import {isTarget} from './deliveryTargets'

const mediaExtensions=new Set(Object.entries(formats).filter(([mime])=>/^(audio|video)\//.test(mime)).map(([,ext])=>ext))
export class ObsidianFolderRequired extends Error {}
// The desktop packet contains only embedded pictures and a selected cover.
// Never follow a local link or assume a file exists in the Studio origin.
function checkLocalLinks(links:Set<string>,plan:MarkdownPlan,note:File){
  if(!links.size)return
  const delivered=note.webkitRelativePath.split('/').at(-2)==='LinkGo'
  for(const {href} of plan.pictureLinks??[]){
    links.delete(href)
    links.delete(encodeURI(href).replace(/%25([\da-f]{2})/gi,'%$1'))
  }
  for(const picture of plan.pictures)if(picture.preserve?.address)links.delete(picture.src)
  for(const href of links){
    let path=href.split(/[?#]/,1)[0]
    try{path=decodeURIComponent(path)}catch{/* Literal percent in a filename. */}
    path=path.replaceAll('\\','/').replace(/^(\.\/)+/,'')
    if(delivered&&noteAsset.test(path))throw new ObsidianFolderRequired('插件未携带笔记中的附件，本次未分发。请导入完整的 LinkGo 文件夹或保留该文件夹的 ZIP，再核对简介、封面和目标平台。')
    const suffix=attachmentSuffix(path)
    const extension=/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase()
    // Ordinary note and picture links can refer to a different vault page.
    // Preserve those references without trying to open their targets.
    if((suffix&&suffix!=='md')||(extension&&mediaExtensions.has(extension))){
      throw Error('插件无法携带本地附件「'+path.split('/').at(-1)+'」，请改用公开网址，或移除链接后在文章编辑器中添加附件。')
    }
  }
}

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
  if(!info||(info.noteId!==undefined&&!isObsidianNoteId(info.noteId))||!Array.isArray(info.images)||info.images.length>1000||
    !Array.isArray(info.targets)||info.targets.some((id:unknown)=>typeof id!=='string'||id==='obsidian'||!isTarget(id))||
    typeof info.excerpt!=='string'||new Set(info.targets).size!==info.targets.length)
    throw Error('笔记信息或目标平台无效，请更新 Obsidian 插件后重试')
  const note=unpack(form,'note',info.note)
  const images:File[]=info.images.map((path:unknown,i:number)=>unpack(form,'image'+i,path))
  const links=new Set<string>()
  const plan=await inspectFolderMarkdown(note,[note,...images],new Map(),signal,{onLink(href){
    if(href&&!/^(?:[a-z][\w+.-]*:|[/?#])/i.test(href))links.add(href)
  }})
  if(plan.missing.length)throw Error('缺少图片「'+plan.missing[0].split('/').pop()+'」，请在 Obsidian 检查引用后重新发送')
  checkLocalLinks(links,plan,note)
  if(info.cover||info.coverIndex!==undefined){
    const index=info.coverIndex
    const cover=index===undefined?unpack(form,'cover',info.cover):
      Number.isSafeInteger(index)&&index>=0?images[index]:undefined
    if(!cover||cover.name!==info.cover)throw Error('封面引用不正确，请在 Obsidian 中重新选择封面')
    validatePicture(cover,cover.name)
    if(!plan.obsidian)throw Error('无法读取笔记封面')
    plan.obsidian.cover=cover
  }
  plan.excerpt=info.excerpt.trim()||undefined
  return {plan,targets:info.targets as string[],noteId:info.noteId as string|undefined}
}

export type ObsidianPackage=Awaited<ReturnType<typeof prepareObsidian>>

export async function readObsidian(ticket:string,signal:AbortSignal){
  if(!/^[a-f0-9-]{36}$/.test(ticket))throw Error('请从 Obsidian 插件重新发送')
  const result=await fetch('/_linkgo/obsidian',{method:'POST',redirect:'error',signal,
    headers:{'X-LinkGo-Obsidian':'take','X-LinkGo-Ticket':ticket}})
  if(result.status===410)
    throw Error('笔记已接收或已过期，请查看文章库或从 Obsidian 重新发送')
  if(!result.ok||!result.headers.get('content-type')?.startsWith('multipart/form-data;'))
    throw Error('无法接收笔记，请确认本机 LinkGo 已更新并启动')
  return prepareObsidian(await result.formData(),signal)
}

export async function importObsidian(ticket:string,{plan,targets,noteId}:ObsidianPackage,
                                     signal:AbortSignal,progress:(label:string)=>void){
  const article=await importMarkdown(plan,signal,progress)
  return {...article,id:'source-'+ticket,targets,...(noteId?{source:{platform:'obsidian' as const,noteId}}:{})}
}
