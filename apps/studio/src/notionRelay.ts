import {extensionId,runtimeApi} from './extensionClient'
import type {Target} from './tasks'

type Row={id:Target,open:boolean,label:string}
type Update={message:string,rows?:Row[],running?:boolean,percent?:number,review?:boolean}
type Port={
  postMessage:(update:Update)=>void
  onMessage:{addListener:(receive:(message:{platform:Target})=>void)=>void}
  onDisconnect:{addListener:(callback:()=>void)=>void}
  disconnect:()=>void
}

// Per-tab ephemeral channel. A reconnect can resend progress, never the article
// or a command to create a draft. The Notion page receives no editor URLs.
type Relay={taskId:string,open?:((platform:Target)=>void),update:(value:Update)=>void,close:()=>void}
export function notionRelay(ticket:string):Relay{
  let port:Port|undefined,closed=false,last='',retries=0
  const relay:Relay={
    taskId:'',
    update(value:Update){
      const data=JSON.stringify(value)
      if(data===last)return
      last=data
      try{port?.postMessage(value)}catch{ /* Task details remain authoritative. */ }
    },
    close(){
      closed=true
      relay.open=undefined
      port?.disconnect()
      if(active===relay)active=undefined
    }
  }
  function connect(){
    if(closed)return
    try{
      const runtime=runtimeApi()
      port=runtime?.connect?.(extensionId,{name:'linkgo-notion:'+ticket}) as unknown as Port|undefined
      port?.onMessage.addListener(({platform})=>relay.open?.(platform))
      port?.onDisconnect.addListener(()=>{
        void runtime?.lastError
        port=undefined
        if(!closed&&retries++<5)window.setTimeout(connect,1000)
      })
      if(last)port?.postMessage(JSON.parse(last))
    }catch{ /* Closing the extension must not interrupt a running task. */ }
  }
  active?.close()
  active=relay
  connect()
  return relay
}
let active:Relay|undefined
export function taskRelay(id:string){
  return id&&active?.taskId===id?active:undefined
}
