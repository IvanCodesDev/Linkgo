import {feishuWord} from '../../studio/src/feishuWord.ts'
import {prepareDriveReadback} from '../../studio/src/driveReadback.ts'

// Same serializer and read-only projection as the workbench.
window.wordDraft=async(html,images)=>{
  const root=document.createElement('template')
  root.innerHTML=html
  const word=await feishuWord(root.content,images)
  const driveHint=await prepareDriveReadback(root.content,false)
  const writable={word,html:root.innerHTML,driveHint}
  await prepareDriveReadback(root.content,true)
  return {writable,verify:{html:root.innerHTML,driveHint,verifyOnly:true}}
}
