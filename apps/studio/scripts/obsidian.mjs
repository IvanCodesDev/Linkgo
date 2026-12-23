import {randomUUID} from 'node:crypto'

// The desktop plugin posts a bounded snapshot, never a directory handle or
// filesystem path to look up. Only the local Studio can claim the ticket.
export const endpoint='/_linkgo/obsidian'
const limit=128*1024*1024
export function obsidianInbox(){
  const tickets=new Map()
  let used=0
  return async(req,res)=>{
    const finish=(code,body='')=>{res.statusCode=code;res.end(body)}
    res.setHeader('Cache-Control','no-store')
    const {host,origin}=req.headers
    if(host!=='127.0.0.1:'+req.socket.localPort)return finish(403)
    const action=req.headers['x-linkgo-obsidian']
    if(req.method!=='POST'||!action)return finish(403)
    if(action==='take'){
      if(origin!=='http://'+host)return finish(403)
      const key=req.headers['x-linkgo-ticket']
      const item=tickets.get(key)
      if(!item)return finish(410)
      item.release()
      res.setHeader('Content-Type',item.type)
      return finish(200,item.data)
    }
    // Browser requests have an Origin or Fetch Metadata. Only the desktop
    // Node client creates tickets. Reject preflights and cross-site forms.
    if(origin!==undefined||req.headers['sec-fetch-site']!==undefined)return finish(403)
    if(action==='ping')return finish(200,'LinkGo Obsidian 1')
    const type=req.headers['content-type']||''
    const size=Number(req.headers['content-length'])
    if(action!=='put'||!/^multipart\/form-data;\s*boundary=[\w-]{1,70}$/.test(type)||!Number.isSafeInteger(size)||size<1)return finish(400)
    if(size>limit)return finish(413)
    if(used+size>limit||tickets.size>=8)return finish(429)
    used+=size
    let reserved=true
    try{
      const data=Buffer.alloc(size)
      let offset=0
      for await(const chunk of req){
        if(offset+chunk.length>size)return finish(413)
        offset+=chunk.copy(data,offset)
      }
      if(offset!==size)return finish(400)
      const key=randomUUID()
      const release=()=>{
        clearTimeout(timer)
        if(tickets.delete(key))used-=size
      }
      const timer=setTimeout(release,120000)
      timer.unref()
      tickets.set(key,{data,type,release})
      reserved=false
      finish(201,key)
    }catch{finish(400)}
    finally{if(reserved)used-=size}
  }
}
export default {
  name:'linkgo-obsidian',
  configureServer(server){server.middlewares.use(endpoint,obsidianInbox())}
}
