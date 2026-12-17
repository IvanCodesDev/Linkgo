import {ZipPassThrough} from 'fflate'

export const payloadLimit=256*1024*1024
const directoryLimit=2*1024*1024
export const archiveLimit=payloadLimit+directoryLimit

// LinkGo creates single-volume, uncompressed ZIPs (fflate ZipPassThrough
// and zipSync level 0). Support only this layout. Slice the original Blob so
// a 256 MiB backup never needs a contiguous buffer or a second unpacked copy.
export async function storedArchive(file:Blob,signal:AbortSignal,countLimit:number,
  validate:(name:string)=>void,verifyCrc:boolean,progress?:(percent:number)=>void){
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
  const end=await read(file.size-22,22)
  const count=end.getUint16(10,true)
  const size=end.getUint32(12,true),offset=end.getUint32(16,true)
  if(end.getUint32(0,true)!==0x06054b50||end.getUint32(4,true)!==0||end.getUint16(20,true)!==0||
    !count||count>countLimit||count!==end.getUint16(8,true)||size>directoryLimit||offset+size!==file.size-22)throw invalid()
  const directory=await read(offset,size)
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const entries=new Map<string,Blob>()
  let pos=0,next=0,total=0,previous=-1
  for(let i=0;i<count;i++){
    const u16=(n:number)=>directory.getUint16(pos+n,true)
    const u32=(n:number)=>directory.getUint32(pos+n,true)
    if(pos+46>size||u32(0)!==0x02014b50||u16(34)!==0||u32(42)!==next)throw invalid()
    const flags=u16(8),crc=u32(16),length=u32(20),nameLength=u16(28)
    const descriptor=!!(flags&8)
    total+=length
    if((flags&~0x808)!==0||u16(10)!==0||!length||length!==u32(24)||total>payloadLimit||
      !nameLength||nameLength>1024||pos+46+nameLength>size||u16(30)||u16(32))throw invalid()
    const name=decoder.decode(new Uint8Array(directory.buffer,pos+46,nameLength))
    if(entries.has(name))throw invalid()
    validate(name)
    const start=next+30+nameLength
    const stop=start+length
    if(stop+(descriptor?16:0)>offset)throw invalid()
    const header=await read(next,30+nameLength)
    if(header.getUint32(0,true)!==0x04034b50||header.getUint16(6,true)!==flags||header.getUint16(8,true)!==0||
      header.getUint16(26,true)!==nameLength||header.getUint16(28,true)!==0||
      decoder.decode(new Uint8Array(header.buffer,30))!==name)throw invalid()
    const meta=descriptor?await read(stop,16):header
    const at=descriptor?4:14
    if(descriptor&&meta.getUint32(0,true)!==0x08074b50)throw invalid()
    if(meta.getUint32(at,true)!==crc||meta.getUint32(at+4,true)!==length||meta.getUint32(at+8,true)!==length)throw invalid()
    // The library validates every file against its manifest's SHA-256.
    // Single-article ZIPs have no manifest, so verify their ZIP CRCs here.
    if(verifyCrc){
      const check=new ZipPassThrough(name)
      check.ondata=()=>{}
      const block=2*1024*1024
      for(let p=start;p<stop;p+=block){
        const data=await read(p,Math.min(block,stop-p))
        check.push(new Uint8Array(data.buffer),p+block>=stop)
        const percent=Math.floor((p+data.byteLength)*100/offset)
        if(progress&&percent>previous&&percent<100){
          progress(percent)
          signal.throwIfAborted()
          previous=percent
        }
      }
      if((check.crc>>>0)!==crc)throw invalid()
    }
    entries.set(name,file.slice(start,stop))
    pos+=46+nameLength
    next=stop+(descriptor?16:0)
  }
  if(pos!==size||next!==offset)throw invalid()
  if(verifyCrc)progress?.(100)
  signal.throwIfAborted()
  return entries
}
