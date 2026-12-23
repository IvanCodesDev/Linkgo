import {ZipPassThrough} from 'fflate'

export const payloadLimit=256*1024*1024
const directoryLimit=2*1024*1024
export const archiveLimit=payloadLimit+directoryLimit
export class ZipCapacityError extends Error{}

// Keep the original strict layout for library restores. Article imports also
// accept standard ZIP writers with extra fields, directories and raw DEFLATE.
export async function storedArchive(file:Blob,signal:AbortSignal,countLimit:number,
  validate:(name:string)=>void,mode:'article'|'library',progress?:(percent:number)=>void){
  const article=mode==='article'
  const invalid=()=>new Error('备份结构或校验信息不完整。')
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
  let pos=0,next=0,total=0,previous=-1
  for(let i=0;i<count;i++){
    const u16=(n:number)=>directory.getUint16(pos+n,true)
    const u32=(n:number)=>directory.getUint32(pos+n,true)
    if(pos+46>size||u32(0)!==0x02014b50||u16(34)!==0||u32(42)!==next)throw invalid()
    const flags=u16(8),method=u16(10),crc=u32(16),length=u32(20),unpacked=u32(24),nameLength=u16(28)
    const extra=u16(30)+u16(32)
    const descriptor=!!(flags&8)
    total+=unpacked
    if(article&&total>payloadLimit)throw new ZipCapacityError('ZIP 解压后的内容超过 256 MB，请先解压再选择文章目录。')
    if((flags&~(method===8?0x80e:0x808))!==0||(method!==0&&(!article||method!==8))||
      (!article&&(!length||extra))||(method===0&&length!==unpacked)||total>payloadLimit||
      !nameLength||nameLength>1024||pos+46+nameLength+extra>size)throw invalid()
    const rawName=new Uint8Array(directory.buffer,pos+46,nameLength)
    let name:string
    try{name=decoder.decode(rawName)}
    catch(error){
      if(!article||(flags&0x800))throw error
      name=new TextDecoder('gb18030',{fatal:true}).decode(rawName)
    }
    if(article)name=name.replace(/\\/g,'/').replace(/^(?:\.\/)+(?=.)/,'').normalize('NFC')
    if(entries.has(name))throw invalid()
    validate(name)
    const header=await read(next,30+nameLength)
    const localExtra=header.getUint16(28,true)
    if(header.getUint32(0,true)!==0x04034b50||header.getUint16(6,true)!==flags||header.getUint16(8,true)!==method||
      header.getUint16(26,true)!==nameLength||(!article&&localExtra)||
      rawName.some((byte,index)=>header.getUint8(30+index)!==byte))throw invalid()
    const start=next+30+nameLength+localExtra
    const stop=start+length
    if(stop+(descriptor?12:0)>offset)throw invalid()
    const meta=descriptor?await read(stop,16):header
    const at=descriptor?(meta.getUint32(0,true)===0x08074b50?4:0):14
    if(!article&&at===0)throw invalid()
    if(meta.getUint32(at,true)!==crc||meta.getUint32(at+4,true)!==length||meta.getUint32(at+8,true)!==unpacked)throw invalid()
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
    pos+=46+nameLength+extra
    next=stop+(descriptor?at+12:0)
  }
  if(pos!==size||next!==offset)throw invalid()
  if(article)progress?.(100)
  signal.throwIfAborted()
  return entries
}
