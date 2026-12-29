import {sendExtensionMessage} from './extensionClient'
import {checkedDocumentLink} from '../../extension/documentLinks.mjs'
import type {DocumentPlatform} from './data'

export async function documentAccess(action='session',signal?:AbortSignal){
  if(globalThis.location?.protocol==='chrome-extension:')return undefined
  const timeout=AbortSignal.timeout(20000)
  const response=await fetch('/_linkgo/feishu/'+action,{method:'POST',headers:{'X-LinkGo-Document':'feishu'},
    signal:signal&&AbortSignal.any?AbortSignal.any([signal,timeout]):timeout})
  if(!response.headers.get('content-type')?.includes('application/json'))throw Error('请使用本机 LinkGo 文章编辑器连接飞书')
  const result=await response.json()
  if(action==='session'&&response.status===503)return undefined
  if(!response.ok||action==='session'&&!result.access)throw Error(result.error||'请登录飞书')
  return result.access as string
}

export type Folder={id:string,name:string}
export async function connectNotion(){
  const response=await sendExtensionMessage({type:'connectNotion'},'请更新并重新加载 LinkGo 扩展',
    {timeoutMs:4000,timeoutMessage:'未能打开 Notion 连接页'})
  if(!response.opened)throw Error('请重新加载新版扩展')
}

export async function listFolders(platform:DocumentPlatform,parent?:string,signal?:AbortSignal,drive?:{title:string,lookup?:true}){
  signal?.throwIfAborted()
  const access=platform==='feishu'?await documentAccess('session',signal):undefined
  const reply=await sendExtensionMessage({type:'documentFolders',platform,parent,access,...(platform==='dingtalk'||platform==='tencentdocs'?drive:{}),personal:platform==='feishu'&&!access},
    '请加载最新版 LinkGo 扩展后刷新',{signal,timeoutMs:60000,timeoutMessage:'读取保存位置超时，请刷新重试'}) as {account?:string,folders?:Folder[],duplicate?:boolean,existingUrl?:string}
  if(typeof reply.account!=='string'||!reply.account.trim()||!Array.isArray(reply.folders)||
    reply.folders.some(item=>typeof item?.id!=='string'||!item.id.trim()||typeof item.name!=='string'||!item.name.trim()))
    throw Error('未读取到保存位置，请刷新重试')
  if(drive?.lookup&&!reply.existingUrl)throw Error('没有找到可核对的同名文档，请在个人目录中查看')
  return {account:reply.account,folders:reply.folders,...(drive&&reply.duplicate?{duplicate:true}:{}),
    ...(drive?.lookup&&reply.existingUrl?{existingUrl:checkedDocumentLink(platform,reply.existingUrl)}:{})}
}
