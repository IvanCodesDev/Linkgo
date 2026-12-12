// Keep the extension responsible for the queue even if Studio is refreshed.
// The same platform must not race itself in a shared editor session.
export function createDeliveryQueue(limit){
  const waiting=[], running=new Set()
  function next(){
    while(running.size<limit){
      const i=waiting.findIndex(item=>!running.has(item.platform))
      if(i<0)return
      const [item]=waiting.splice(i,1)
      running.add(item.platform)
      item.start()
    }
  }
  return async (platform,report,work)=>{
    await new Promise(start=>{
      waiting.push({platform,start})
      next()
      if(waiting.some(item=>item.start===start))report(30,'等待可用的编辑器')
    })
    try{return await work()}
    finally{running.delete(platform);next()}
  }
}

export const enqueueDelivery=createDeliveryQueue(3)
