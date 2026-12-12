import {wechatDraft,uncertain} from './wechat.js'

import {enqueueDelivery} from './deliveryQueue.js'
const active=new Map()
function receiptKey(origin,id){
  if(typeof id!=='string'||!/^[-\w]{1,80}$/.test(id))throw new Error('公众号任务编号无效')
  return 'wechat:'+origin+':'+id
}
async function receipt(key){
  return (await chrome.storage.local.get(key))[key]
}
export function startWechatJob(message,origin){
  const key=receiptKey(origin,message.taskId)
  if(active.has(key))return
  const job={progress:{percent:30,label:'准备公众号分发'}}
  active.set(key,job)
  async function run(){
    const saved=await receipt(key)
    if(saved?.mediaId || (saved?.uncertain && message.confirmedNoDraft!==true))return
    if(saved)await chrome.storage.local.remove(key)
    let submitting=false
    try{
      const report=(percent,label)=>{job.progress={percent,label}}
      const result=await enqueueDelivery('wechat',report,()=>wechatDraft(message,report,async()=>{
        await chrome.storage.local.set({[key]:{uncertain:true,error:uncertain}})
        submitting=true
      },async()=>{submitting=false}))
      await chrome.storage.local.set({[key]:result})
    }catch(error){
      await chrome.storage.local.set({[key]:submitting?{uncertain:true,error:uncertain}:{error:error.message}})
    }
  }
  run().then(()=>active.delete(key),()=>{job.error='无法保存公众号任务回执，请核对草稿箱';delete job.progress})
}
export async function wechatJobStatus(taskId,origin){
  const key=receiptKey(origin,taskId)
  const job=active.get(key)
  if(job)return job.progress?{progress:job.progress}:{result:{error:job.error}}
  const saved=await receipt(key)
  return saved?{result:saved}:{unknown:true}
}
