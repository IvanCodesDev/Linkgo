import {wechatDraft,uncertain} from './wechat.js'

import {attemptOf,enqueueDelivery,readJobRecord,saveConfirmed} from './deliveryQueue.js'
const active=new Map()
function receiptKey(origin,id){
  if(typeof id!=='string'||!/^[-\w]{1,80}$/.test(id))throw new Error('公众号任务编号无效')
  return 'wechat:'+origin+':'+id
}
export function startWechatJob(message,origin,expand){
  const key=receiptKey(origin,message.taskId)
  const existing=active.get(key)
  if(existing&&!(existing.error&&message.confirmedNoDraft===true))return
  const attempt=attemptOf(message)
  const job={...attempt,progress:{percent:30,label:'准备公众号分发'}}
  active.set(key,job)
  async function run(){
    const saved=await readJobRecord(key)
    if(saved?.mediaId || (saved?.uncertain && message.confirmedNoDraft!==true))return
    if(saved)await chrome.storage.local.remove(key)
    let submitting=false
    try{
      const report=(percent,label)=>{job.progress={percent,label}}
      await enqueueDelivery('wechat',report,async()=>wechatDraft(expand?await expand(message):message,report,async()=>{
        await chrome.storage.local.set({[key]:{...attempt,uncertain:true,error:uncertain}})
        submitting=true
      },async()=>{submitting=false},async result=>{
        await saveConfirmed(key,{...attempt,...result})
        job.result=result
        delete job.progress
      }))
    }catch(error){
      if(job.result)return
      await chrome.storage.local.set({[key]:{...attempt,...(submitting?{uncertain:true,error:uncertain}:{error:error.message})}})
    }
  }
  run().then(()=>active.delete(key),()=>{job.error='无法保存公众号任务回执，请核对草稿箱';delete job.progress})
}
export async function wechatJobStatus(taskId,origin){
  const key=receiptKey(origin,taskId)
  const job=active.get(key)
  if(job?.result)return {...attemptOf(job),result:job.result}
  if(job)return {...attemptOf(job),...(job.progress?{progress:job.progress}:{result:{error:job.error}})}
  const saved=await readJobRecord(key)
  if(!saved)return {unknown:true}
  const {attempt,...result}=saved
  return {...attemptOf(saved),result}
}
