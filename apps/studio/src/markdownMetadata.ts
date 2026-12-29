export const markdownBytes=5*1024*1024
export const pictureBytes=24*1024*1024
export const archiveAssets=10000

// Only import known raster files. Paths may come from a ZIP without a MIME
// type. Store the real container when a supported filename has been renamed.
const rasterFiles=new Map(Object.entries({
  png:'image/png',apng:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',
  webp:'image/webp',gif:'image/gif',avif:'image/avif',bmp:'image/bmp'
}))
export const pictureMime=(path:string)=>rasterFiles.get(/\.([a-z]+)$/i.exec(path)?.[1].toLowerCase()??'')
export const inlinePicture=/^data:image\/(?:a?png|jpe?g|pjpeg|jfif|gif|webp|avif|bmp|x-(?:png|gif|ms-bmp))[;,]/i

export const backupAsset=/^assets\/file-[1-9]\d*\.[a-z0-9]+$/
export const backupCover=/^cover\.(?:jpg|png|webp|gif|avif|bmp)$/
export const backupDocument=/^[^/\\:\x00-\x1f]+\.md$/i
export const desktopMetadata=/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i

// Shared by export, archive recovery and the desktop transfer preflight.
export const originalFormats:Record<string,string>={
  'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp','image/avif':'avif','image/bmp':'bmp',
  'audio/mpeg':'mp3','audio/ogg':'ogg','audio/wav':'wav','audio/mp4':'m4a','audio/webm':'weba','audio/flac':'flac','audio/aac':'aac',
  'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/ogg':'ogv'
}
export const formats:Record<string,string>={
  ...originalFormats,'audio/opus':'opus','audio/aiff':'aiff','video/x-matroska':'mkv','video/x-msvideo':'avi',
  'video/x-ms-wmv':'wmv','audio/x-ms-wma':'wma','video/3gpp':'3gp','video/mpeg':'mpeg'
}
export function attachmentSuffix(name:string){
  return /\.(pdf|txt|csv|md|docx|xlsx|pptx|zip|json)$/i.exec(name)?.[1].toLowerCase()
}

// The desktop plugin assigns an opaque ID that survives a note rename.
// The path and vault settings stay out of the article source metadata.
export function isObsidianNoteId(value:unknown):value is string{
  return typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
}

// Obsidian delivery reserves a separate directory per task. Only recognize
// LinkGo's own generated filenames, never arbitrary files linked by a note.
export const noteAsset=/^assets\/[\w-]{1,80}\/file-[1-9]\d*\.[a-z0-9]+$/
export function packedNoteAsset(path:string){
  const parts=path.split('/')
  return parts.at(-4)==='LinkGo'&&noteAsset.test(parts.slice(-3).join('/'))
}

// A narrow YAML front matter subset shared by plain Markdown and ZIP exports.
// Only consume our complete header. Other front matter belongs to the author.
export function markdownHeader(excerpt?:string,untitled=false){
  if(!excerpt?.trim()&&!untitled)return ''
  if(excerpt?.includes('\0'))throw new Error('文章简介含无效字符，请移除空字符后导出。')
  const quoted=JSON.stringify(excerpt??'').replace(/[\u007f-\u009f\u2028\u2029<>&]/g,
    char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))
  return '---\nlinkgo: 1\n'+(untitled?'title: ""\n':'')+(excerpt?.trim()?'description: '+quoted+'\n':'')+'---\n\n'
}

export function readMarkdownHeader(source:string):{source:string,excerpt?:string,untitled?:boolean}{
  const header=/^---\nlinkgo: 1\n(title: ""\n)?(?:description: ("[^\n]*")\n)?---(?:\n\n?|$)/.exec(source)
  if(header&&(header[1]||header[2])){
    try{
      const excerpt:unknown=header[2]?JSON.parse(header[2]):undefined
      if(excerpt===undefined||typeof excerpt==='string'&&!excerpt.includes('\0')){
        return {source:source.slice(header[0].length),...(header[1]?{untitled:true}:{}),...(typeof excerpt==='string'?{excerpt}:{})}
      }
    }catch{/* Preserve malformed metadata as part of the original document. */}
  }
  return {source}
}
