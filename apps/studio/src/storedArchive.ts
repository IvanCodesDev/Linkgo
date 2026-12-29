import {ZipPassThrough} from 'fflate'

export const payloadLimit=256*1024*1024
const directoryLimit=2*1024*1024
export const archiveLimit=payloadLimit+directoryLimit
export class ZipCapacityError extends Error{}
const invalid=()=>new Error('备份结构或校验信息不完整。')

// Field 0x7075 carries a UTF-8 name associated with the legacy path. Some
// desktop tools leave it behind when renaming a file, so check the original
// name's CRC first. Ignore unknown metadata; never use it as a file path.
function extraFields(data:DataView,at:number,bytes:number,rawName:Uint8Array,decoder:TextDecoder){
  let name:string|undefined,wide:DataView|undefined
  const end=at+bytes
  while(at+4<=end){
    const tag=data.getUint16(at,true),size=data.getUint16(at+2,true)
    at+=4
    if(at+size>end){
      if(tag===1||tag===0x7075)throw invalid()
      break
    }
    if(tag===0x7075&&size>5&&data.getUint8(at)===1){
      const crc=new ZipPassThrough('name')
      crc.ondata=()=>{}
      crc.push(rawName,true)
      if((crc.crc>>>0)===data.getUint32(at+1,true)){
        if(name!==undefined||size>1029)throw invalid()
        name=decoder.decode(new Uint8Array(data.buffer,data.byteOffset+at+5,size-5))
      }
    }else if(tag===1){
      if(wide)throw invalid()
      wide=new DataView(data.buffer,data.byteOffset+at,size)
    }
    at+=size
  }
  return {name,wide}
}

function directoryOrder(directory:DataView,count:number,article:boolean){
  const order:number[]=[]
  let pos=0
  for(let i=0;i<count;i++){
    if(pos+46>directory.byteLength||directory.getUint32(pos,true)!==0x02014b50)throw invalid()
    order.push(pos)
    pos+=46+directory.getUint16(pos+28,true)+directory.getUint16(pos+30,true)+directory.getUint16(pos+32,true)
  }
  if(pos!==directory.byteLength)throw invalid()
  // ZIP permits a sorted index. Verify contiguous physical ranges in file
  // order, preserving the stricter ordering of LinkGo library backups.
  if(article)order.sort((a,b)=>directory.getUint32(a+42,true)-directory.getUint32(b+42,true))
  return order
}

// Keep the original strict layout for library restores. Article imports also
// accept standard ZIP writers with extra fields, directories and raw DEFLATE.
export async function storedArchive(file:Blob,signal:AbortSignal,countLimit:number,
  validate:(name:string)=>void,mode:'article'|'library',progress?:(percent:number)=>void){
  const article=mode==='article'
  async function read(offset:number,length:number){
    signal.throwIfAborted()
    if(offset<0||length<0||offset+length>file.size)throw invalid()
    const buffer=await file.slice(offset,offset+length).arrayBuffer()
    signal.throwIfAborted()
    if(buffer.byteLength!==length)throw invalid()
    return new DataView(buffer)
  }
  if(file.size>archiveLimit)throw invalid()
  let end=await read(file.size-22,22)
  if(article&&end.getUint32(0,true)!==0x06054b50){
    const tail=await read(Math.max(0,file.size-65557),Math.min(file.size,65557))
    for(let p=tail.byteLength-23;p>=0;p--){
      if(tail.getUint32(p,true)===0x06054b50&&p+22+tail.getUint16(p+20,true)===tail.byteLength){
        end=new DataView(tail.buffer,p,22)
        break
      }
    }
  }
  const count=end.getUint16(10,true)
  const size=end.getUint32(12,true),offset=end.getUint32(16,true)
  const comment=end.getUint16(20,true)
  if(end.getUint32(0,true)!==0x06054b50||end.getUint32(4,true)!==0||(!article&&comment)||
    !count||count>countLimit||count!==end.getUint16(8,true)||size>directoryLimit||offset+size!==file.size-22-comment)throw invalid()
  const directory=await read(offset,size)
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const entries=new Map<string,Blob>()
  let next=0,total=0,previous=-1
  for(const pos of directoryOrder(directory,count,article)){
    const u16=(n:number)=>directory.getUint16(pos+n,true)
    const u32=(n:number)=>directory.getUint32(pos+n,true)
    if(u16(34)!==0||u32(42)!==next)throw invalid()
    const flags=u16(8),method=u16(10),crc=u32(16),length=u32(20),unpacked=u32(24),nameLength=u16(28)
    const extra=u16(30)+u16(32)
    const descriptor=!!(flags&8)
    total+=unpacked
    if(article&&total>payloadLimit)throw new ZipCapacityError('ZIP 解压后的内容超过 256 MB，请先解压再选择文章目录。')
    if((flags&~(method===8?0x80e:0x808))!==0||(method!==0&&(!article||method!==8))||
      (!article&&(!length||extra))||(method===0&&length!==unpacked)||total>payloadLimit||
      !nameLength||nameLength>1024||pos+46+nameLength+extra>size)throw invalid()
    const rawName=new Uint8Array(directory.buffer,pos+46,nameLength)
    const header=await read(next,30+nameLength)
    const localExtra=header.getUint16(28,true)
    if(header.getUint32(0,true)!==0x04034b50||header.getUint16(6,true)!==flags||header.getUint16(8,true)!==method||
      header.getUint16(26,true)!==nameLength||(!article&&localExtra)||
      rawName.some((byte,index)=>header.getUint8(30+index)!==byte))throw invalid()
    const start=next+30+nameLength+localExtra
    const stop=start+length
    if(stop+(descriptor?12:0)>offset)throw invalid()
    const info=extraFields(directory,pos+46+nameLength,u16(30),rawName,decoder)
    const local=localExtra?extraFields(await read(start-localExtra,localExtra),0,localExtra,rawName,decoder):undefined
    if(local?.name!==undefined&&info.name!==undefined&&local.name!==info.name)throw invalid()
    const unicode=info.name??local?.name
    let name:string
    if(unicode!==undefined&&!(flags&0x800))name=unicode
    else{
      try{name=decoder.decode(rawName)}
      catch(error){
        if(!article||(flags&0x800))throw error
        name=new TextDecoder('gb18030',{fatal:true}).decode(rawName)
      }
      if(unicode!==undefined&&name!==unicode)throw invalid()
    }
    if(article)name=name.replace(/\\/g,'/').replace(/^(?:\.\/)+(?=.)/,'').normalize('NFC')
    if(entries.has(name))throw invalid()
    validate(name)

    // A streaming writer may reserve ZIP64 local fields even for a small
    // archive. The ordinary index sizes above still bound every allocation.
    const wide=local?.wide
    if(wide){
      if(wide.byteLength!==16)throw invalid()
      const matches=(at:number,n:number)=>{
        const size=wide.getBigUint64(at,true)
        return size===BigInt(n)||descriptor&&size===0n
      }
      if(!matches(0,unpacked)||!matches(8,length))throw invalid()
    }
    let nextEntry=stop
    if(descriptor){
      const meta=await read(stop,wide?24:16)
      const at=meta.getUint32(0,true)===0x08074b50?4:0
      if(!article&&at===0||meta.getUint32(at,true)!==crc)throw invalid()
      if(wide){
        if(meta.getBigUint64(at+4,true)!==BigInt(length)||meta.getBigUint64(at+12,true)!==BigInt(unpacked))throw invalid()
      }else if(meta.getUint32(at+4,true)!==length||meta.getUint32(at+8,true)!==unpacked)throw invalid()
      nextEntry+=at+(wide?20:12)
    }else{
      const matches=(at:number,n:number)=>header.getUint32(at,true)===n||wide&&header.getUint32(at,true)===0xffffffff
      if(header.getUint32(14,true)!==crc||!matches(18,length)||!matches(22,unpacked))throw invalid()
    }
    if(nextEntry>offset)throw invalid()
    // The library validates every file against its manifest's SHA-256.
    // Single-article ZIPs have no manifest, so verify their ZIP CRCs here.
    let entry=file.slice(start,stop)
    if(article){
      const check=new ZipPassThrough('entry')
      check.ondata=()=>{}
      function report(position:number){
        const percent=Math.floor(position*100/offset)
        if(progress&&percent>previous&&percent<100){
          progress(percent)
          signal.throwIfAborted()
          previous=percent
        }
      }
      if(method===8){
        // Never allocate a buffer based on an untrusted size. Stop as soon
        // as the actual output exceeds the budget checked above.
        const parts:BlobPart[]=[]
        let written=0
        await entry.stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeTo(new WritableStream({
          write(chunk:Uint8Array<ArrayBuffer>){
            written+=chunk.byteLength
            if(written>unpacked)throw invalid()
            check.push(chunk,false)
            parts.push(chunk)
            report(start+length*written/unpacked)
          }
        }),{signal})
        if(written!==unpacked)throw invalid()
        entry=new Blob(parts)
      }else{
        const block=2*1024*1024
        for(let p=start;p<stop;p+=block){
          const data=await read(p,Math.min(block,stop-p))
          check.push(new Uint8Array(data.buffer),false)
          report(p+data.byteLength)
        }
      }
      check.push(new Uint8Array(),true)
      if((check.crc>>>0)!==crc)throw invalid()
    }
    entries.set(name,entry)
    next=nextEntry
  }
  if(next!==offset)throw invalid()
  if(article)progress?.(100)
  signal.throwIfAborted()
  return entries
}
