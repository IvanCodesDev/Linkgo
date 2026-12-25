import {randomUUID} from 'node:crypto'

// The desktop plugin posts a bounded snapshot, never a directory handle or
// filesystem path to look up. Only the local Studio can claim the ticket.
export const endpoint='/_linkgo/obsidian'
const limit=128*1024*1024
export function obsidianInbox(){
  const tickets=new Map()
  // Volatile, bounded receipts. No note paths, document text or editor URLs.
  const receipts=new Map()
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
  let used=0
  return async(req,res)=>{
    const finish=(code,body='')=>{res.statusCode=code;res.end(body)}
    res.setHeader('Cache-Control','no-store')
    const {host,origin}=req.headers
    if(host!=='127.0.0.1:'+req.socket.localPort)return finish(403)
    const action=req.headers['x-linkgo-obsidian']
    if(req.method!=='POST'||!action)return finish(403)
    const note=req.headers['x-linkgo-note']
    if(action==='progress'){
      if(origin!=='http://'+host||!uuid.test(note))return finish(403)
      const size=Number(req.headers['content-length'])
      if(!Number.isInteger(size)||size<1||size>4096)return finish(400)
      try{
        const data=Buffer.alloc(size)
        let offset=0
        for await(const chunk of req){
          if(offset+chunk.length>size)return finish(400)
          offset+=chunk.copy(data,offset)
        }
        const {id,created,revision,rows}=JSON.parse(data.toString())
        if(typeof id!=='string'||!uuid.test(id)||!Number.isSafeInteger(created)||created<0||
          revision!==undefined&&(!Number.isSafeInteger(revision)||revision<0)||
          !Array.isArray(rows)||!rows.length||rows.length>32||new Set(rows.map(row=>row.id)).size!==rows.length||
          !rows.every(row=>typeof row.id==='string'&&/^[a-z0-9]{1,20}$/.test(row.id)&&typeof row.label==='string'&&
            /^(已取消|需登录|待核对|已建稿|处理中|需处理|(?:100|\d{1,2})%)$/.test(row.label)))return finish(400)
        const previous=receipts.get(note)
        const prior=previous?.value
        if(prior&&(prior.created>created||prior.created===created&&prior.id>id))return finish(204)
        const same=prior?.id===id&&prior.created===created
        // Revisions are scoped to a task. Late requests from an older tab
        // cannot replace a committed result. Legacy pairs keep arrival order.
        if(same&&previous.revision!==undefined&&(revision===undefined||revision<previous.revision))return finish(204)
        const unchanged=same&&revision!==undefined&&revision===previous.revision
        const visible=rows.map(({id,label})=>{
          if(unchanged){
            const old=prior.rows.find(row=>row.id===id)?.label
            if(old?.endsWith('%')&&(label==='处理中'||label.endsWith('%')&&parseInt(old)>parseInt(label)))label=old
          }
          return {id,label}
        })
        receipts.delete(note)
        receipts.set(note,{revision,value:{id,created,rows:visible}})
        if(receipts.size>100)receipts.delete(receipts.keys().next().value)
        return finish(204)
      }catch{return finish(400)}
    }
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
    if(action==='latest'&&uuid.test(note))return finish(200,JSON.stringify(receipts.get(note)?.value??null))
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
