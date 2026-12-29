const {Plugin,Modal,Notice,MarkdownView,getFrontMatterInfo,parseYaml}=require('obsidian')
const http=require('http')
const {posix}=require('path')

const studio='http://127.0.0.1:5176'
const platforms=[
  ['wechat','微信公众号'],['csdn','CSDN'],['juejin','稀土掘金'],['tencent','腾讯云开发者社区'],
  ['51cto','51CTO'],['infoq','InfoQ'],['xiaohongshu','小红书'],['zhihu','知乎'],['douyin','抖音'],
  ['x','X'],['weibo','微博'],['aliyun','阿里云开发者社区'],['huawei','华为云开发者社区'],
  ['huaweidev','华为开发者社区'],['googledev','谷歌开发者社区'],['microsoft','微软开发者社区'],
  ['reddit','Reddit'],['stackoverflow','Stack Overflow'],
  ['volcengine','火山引擎开发者社区'],['primebot','启元机器人开发者社区'],['bilibili','哔哩哔哩'],
  ['toutiao','头条号'],['baijiahao','百家号'],['sohu','搜狐号'],['netease','网易号'],
  ['cnblogs','博客园'],['modelscope','魔搭社区'],['aistudio','飞桨 AI Studio'],
  ['oschina','开源中国'],['feishu','飞书'],['yuque','语雀'],['dingtalk','钉钉文档'],['tencentdocs','腾讯文档'],['notion','Notion']
]
const image=/\.(a?png|jpe?g|jfif|webp|bmp|gif|avif)$/i
const unavailable='请先启动本机 LinkGo 文章编辑器，再重新发送'

function imageFile(link){
  if(typeof link!=='string')return ''
  const base=link.split('#',1)[0]
  return image.test(base)?base:link
}

function localImage(app,note,path){
  path=imageFile(path)
  if(!image.test(path)||/^(?:[\w+.-]+:|\/)/.test(path))return
  const find=value=>app.metadataCache.getFirstLinkpathDest(value,note.path)
  let item=find(path)
  if(!item&&path.includes('%')){
    try{item=find(decodeURIComponent(path))}catch{/* Literal percent in the file name. */}
  }
  if(item&&image.test(item.path)&&!item.path.split('/').some(part=>part.startsWith('.')))return item
}

// Bypass browser CORS only by using the desktop HTTP client. The address
// is fixed, redirects are never followed, and no cookies are attached.
function post(action,body,type,noteId){
  return new Promise((resolve,reject)=>{
    const headers={'X-LinkGo-Obsidian':action,'Content-Length':body?.length||0}
    if(type)headers['Content-Type']=type
    if(noteId)headers['X-LinkGo-Note']=noteId
    const req=http.request(studio+'/_linkgo/obsidian',{method:'POST',headers},res=>{
      let result=''
      res.setEncoding('utf8')
      res.on('data',chunk=>{if(result.length<4096)result+=chunk})
      res.on('error',()=>reject(Error(unavailable)))
      res.on('end',()=>{
        if(action==='latest'){
          if(res.statusCode===200&&result.length<=4096){
            try{return resolve(JSON.parse(result))}catch{/* Incompatible service. */}
          }
          return reject(Error(unavailable))
        }
        if(res.statusCode===429)return reject(Error('有笔记等待接收，请稍后再试'))
        if(res.statusCode===413)return reject(Error('笔记和配图总大小超过 128 MB'))
        if(action==='ping'?res.statusCode===200&&result==='LinkGo Obsidian 1':
          res.statusCode===201&&/^[a-f0-9-]{36}$/.test(result))resolve(result)
        else reject(Error(unavailable))
      })
    })
    req.on('error',()=>reject(Error(unavailable)))
    req.setTimeout(30000,()=>req.destroy())
    req.end(body)
  })
}

function snapshot(view){
  const file=view.file
  if(!file||file.extension!=='md')throw Error('请先打开一篇 Markdown 笔记')
  const source=view.getViewData()
  const head=getFrontMatterInfo(source)
  const meta=head.exists?parseYaml(head.frontmatter):{}
  const text=key=>typeof meta?.[key]==='string'?meta[key].trim():''
  const body=source.slice(head.contentStart)
  if(!body.trim())throw Error('请先填写笔记正文')
  return {source,file,path:file.path,body,title:text('title'),excerpt:text('description')||text('summary'),
    cover:text('cover').replace(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/,'$1')}
}

// Obsidian can resolve a short link even when two embedded images share
// a name. Preserve that choice in the copy before the vault index is lost.
function relativeImage(note,item){
  const path=posix.relative('/'+posix.dirname(note.path),'/'+item.path)
  return path.startsWith('../')?path:'./'+path
}
function imageURL(relative,source){
  const raw=source.replace(/^<(.+)>$/,'$1')
  const fragment=raw.slice(imageFile(raw).length)
  return relative.split('/').map(part=>encodeURIComponent(part).replaceAll('(','%28').replaceAll(')','%29')).join('/')+fragment
}
function resolvedEmbed(embed,note,item){
  const relative=relativeImage(note,item)
  const wiki=/^!\[\[([^|\]]+?)(\\?\|[^\]]*)?\]\]$/.exec(embed.original)
  if(wiki)return '![['+relative+wiki[1].slice(imageFile(wiki[1]).length)+(wiki[2]||'')+']]'
  // Keep the label and optional title. Leave reference-style links alone.
  const md=/^(!\[(?:\\.|[^\]\\])*\]\(\s*)(<[^>]+>|\S+?)(\s*(?:(?:"[^"]*"|'[^']*')\s*)?\))$/.exec(embed.original)
  if(!md)return embed.original
  return md[1]+imageURL(relative,md[2])+md[3]
}

// Only adjust a link if its destination already appeared as an embedded
// picture. Keep offsets in the original buffer, including for a linked image
// whose label is itself an embed. Never open a link's target to resolve it.
function imageLinkEdits(note,links,aliases){
  const edits=[]
  for(const link of links){
    const {original,position}=link||{}
    if(typeof original!=='string'||!original.startsWith('['))continue
    const start=position?.start?.offset,end=position?.end?.offset
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end>note.source.length)continue
    if(start<note.source.length-note.body.length||note.source.slice(start,end)!==original)continue
    const delimiter=original.lastIndexOf('](')
    if(delimiter<0)continue
    const md=/^(\s*)(<[^>]+>|\S+?)(\s*(?:(?:"[^"]*"|'[^']*')\s*)?\))$/.exec(original.slice(delimiter+2))
    if(!md)continue
    const key=imageFile(md[2].replace(/^<(.+)>$/,'$1'))
    // Obsidian may index a decoded path even though the link uses
    // percent escapes. Try that spelling once, preferring an exact literal
    // file name. Never resolve another vault entry for a text link.
    let item=aliases.get(key)
    if(!item&&key.includes('%')){
      try{item=aliases.get(decodeURIComponent(key))}catch{/* Malformed URL: preserve the text link. */}
    }
    if(!item)continue
    const from=start+delimiter+2+md[1].length
    edits.push({from,to:from+md[2].length,value:imageURL(relativeImage(note,item),md[2])})
  }
  return edits
}

// The cached offsets can all still be valid when a new picture was pasted
// after them. Unindexed syntax can only trigger a bounded wait. Never use it
// as authority to open a file (it may be a literal example in a code block).
function maybePendingImage(note,cache,from){
  const indexed=new Set((cache.embeds||[]).map(item=>item?.position?.start?.offset))
  let candidates=0
  for(const mark of note.body.matchAll(/!\[/g)){
    if(indexed.has(from+mark.index)||/[\x60\\]/.test(note.body[mark.index-1]||''))continue
    if(++candidates>64)return true
    const token=note.body.slice(mark.index,mark.index+2048)
    // A table escapes the separator in ![[photo.png\|240]]. Ordinary
    // Markdown may have an escaped ] in the label or (2) in the filename.
    const wiki=/^!\[\[([^\n\]|]+)/.exec(token)
    const path=wiki?wiki[1].replace(/\\$/,''):/^!\[(?:\\.|[^\]\\\n])*\]\(\s*<?([^\n]+)/.exec(token)?.[1]
    if(path&&!/^(?:[\w+.-]+:|\/)/.test(path)&&/\.(?:a?png|jpe?g|jfif|webp|bmp|gif|avif)(?:$|[#>)\s])/i.test(path))return true
  }
  return false
}

async function indexedPictures(app,note){
  const from=note.source.length-note.body.length
  if(!note.body.includes('!['))return {embeds:[],links:[]}
  // The editor buffer may be newer than the metadata cache immediately after
  // a paste. Validate all offsets before opening even the first attachment.
  for(const delay of [0,100,200,400]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
    const cache=app.metadataCache.getFileCache(note.file)
    if(!cache||cache.embeds!=null&&!Array.isArray(cache.embeds))continue
    const embeds=(cache.embeds||[]).filter(e=>image.test(imageFile(e?.link))&&!/^(?:[\w+.-]+:|\/)/.test(e.link))
    // The index can expose a link before both offsets have been updated.
    // Wait for the complete list before resolving even the first file.
    if(embeds.some(e=>!Number.isSafeInteger(e.position?.start?.offset)||!Number.isSafeInteger(e.position?.end?.offset)||
      typeof e.original!=='string'||!e.original.startsWith('![')))continue
    embeds.sort((a,b)=>a.position.start.offset-b.position.start.offset)
    let cursor=from
    const valid=embeds.every(({position:{start,end},original})=>{
      if(start.offset<cursor||end.offset<=start.offset||end.offset>note.source.length||note.source.slice(start.offset,end.offset)!==original)return false
      cursor=end.offset
      return true
    })
    if(valid&&(delay===400||!maybePendingImage(note,cache,from)))return {embeds,links:Array.isArray(cache.links)?cache.links:[]}
  }
  throw Error('图片索引正在更新，请稍后再试')
}

async function packet(app,note,excerpt,cover,targets,noteId,isOpen){
  const form=new FormData()
  const title=note.title?'---\ntitle: '+JSON.stringify(note.title)+'\n---\n\n':''
  const resolve=path=>{
    const item=localImage(app,note,path)
    if(!item)throw Error('找不到本地图片，请检查「'+path+'」')
    return item
  }
  const images=new Map(),aliases=new Map(),edits=[]
  const parts=[title]
  let offset=note.source.length-note.body.length
  const {embeds,links}=await indexedPictures(app,note)
  for(const embed of embeds){
    const item=resolve(embed.link)
    aliases.set(imageFile(embed.link),item)
    edits.push({from:embed.position.start.offset,to:embed.position.end.offset,value:resolvedEmbed(embed,note,item)})
    images.set(item.path,item)
    if(images.size>1000)throw Error('一篇笔记最多发送 1000 张本地图片')
  }
  if(aliases.size)for(const edit of imageLinkEdits(note,links,aliases))edits.push(edit)
  for(const {from,to,value} of edits.sort((a,b)=>a.from-b.from)){
    if(from<offset)throw Error('图片索引正在更新，请稍后再试')
    parts.push(note.source.slice(offset,from),value)
    offset=to
  }
  parts.push(note.source.slice(offset))
  const file=new Blob(parts,{type:'text/markdown'})
  if(file.size>5*1024*1024)throw Error('笔记正文超过 5 MB')
  form.append('note',file,'note.md')
  let size=file.size
  function budget(bytes){
    if(!bytes||bytes>24*1024*1024)throw Error('图片为空或超过 24 MB')
    size+=bytes
    if(size>128*1024*1024)throw Error('笔记和配图总大小超过 128 MB')
  }
  // TFile and its stat are live objects. Freeze the identities and size
  // budget of every embed and the standalone cover before reading bytes.
  const pending=[]
  function queue(item,key){
    const {path,stat:{size,mtime}}=item
    budget(size)
    pending.push({item,key,path,size,mtime})
  }
  for(const item of images.values())queue(item,'image'+pending.length)
  let coverName,coverIndex
  if(cover){
    if(typeof cover==='string'||cover.item){
      const item=cover.item?images.get(cover.item.path):resolve(cover)
      if(!item)throw Error('正文配图已变化，请重新选择封面')
      coverName=item.name
      if(images.has(item.path)){
        // Send a shared cover once, even when the same image appears in several paragraphs.
        coverIndex=[...images.keys()].indexOf(item.path)
      }else queue(item,'cover')
    }else{
      if(!image.test(cover.name))throw Error('请选择 PNG、JPG、WebP、GIF、BMP 或 AVIF 图片')
      budget(cover.size)
      coverName=cover.name
      form.append('cover',cover,'cover')
    }
  }
  function verify({item,path,size,mtime},data){
    if(!isOpen())throw Error('已停止准备笔记')
    if(item.path!==path||item.stat?.size!==size||item.stat.mtime!==mtime||data&&data.size!==size)
      throw Error('配图已变化，请稍后再试')
  }
  for(const entry of pending){
    verify(entry)
    const data=new Blob([await app.vault.readBinary(entry.item)])
    verify(entry,data)
    form.append(entry.key,data,entry.key==='cover'?'cover':'image')
  }
  form.append('meta',JSON.stringify({note:note.path,noteId,images:[...images.keys()],cover:coverName,coverIndex,excerpt,targets}))
  return {form,verifyImages(){for(const entry of pending)verify(entry)}}
}

// Keep the modal in Obsidian's layout so filtering the list and resizing
// the window still use the normal responsive width and height.
function enableDrag(panel,handle,overlay,prefs){
  let drag,position=prefs.position
  let x=0,y=0
  const place=()=>{
    if(!position)return
    const frame=overlay.getBoundingClientRect()
    const rect=panel.getBoundingClientRect()
    const left=Math.max(frame.left,Math.min(position.left,frame.right-rect.width))
    const top=Math.max(frame.top,Math.min(position.top,frame.bottom-rect.height))
    x+=left-rect.left
    y+=top-rect.top
    panel.style.translate=x+'px '+y+'px'
  }
  const start=event=>{
    if(drag||event.button!==0||event.target.closest('button,[role="button"],.modal-close-button'))return
    const rect=panel.getBoundingClientRect()
    handle.setPointerCapture(event.pointerId)
    drag={id:event.pointerId,dx:event.clientX-rect.left,dy:event.clientY-rect.top}
    event.preventDefault()
  }
  const move=event=>{
    if(drag?.id!==event.pointerId)return
    position={left:event.clientX-drag.dx,top:event.clientY-drag.dy}
    place()
  }
  const stop=event=>{
    if(drag?.id!==event.pointerId)return
    drag=undefined
    if(position){
      const {left,top}=panel.getBoundingClientRect()
      prefs.position={left,top}
      prefs.save()
    }
  }
  handle.addClass('lg-drag')
  handle.title='拖动以移动面板'
  const events={pointerdown:start,pointermove:move,pointerup:stop,pointercancel:stop,lostpointercapture:stop}
  for(const [type,fn] of Object.entries(events))handle.addEventListener(type,fn)
  const observer=new ResizeObserver(place)
  observer.observe(overlay)
  observer.observe(panel)
  if(position)place()
  return ()=>{
    observer.disconnect()
    for(const [type,fn] of Object.entries(events))handle.removeEventListener(type,fn)
    if(drag&&handle.hasPointerCapture(drag.id))handle.releasePointerCapture(drag.id)
  }
}

// Use Obsidian's vault-scoped, device-local storage. Never put a summary
// into the Markdown file or use a path as an identifier in browser history.
function preferences(plugin){
  const {app}=plugin
  const key='linkgo.panel.v1'
  let raw,warned=false
  const warn=()=>{
    if(!warned)new Notice('无法记住面板设置，本次仍可发送笔记')
    warned=true
  }
  try{raw=app.loadLocalStorage(key)}catch{warn()}
  const pos=raw?.position
  const notes=new Map()
  for(const item of Array.isArray(raw?.notes)?raw.notes:[]){
    if(typeof item?.path==='string'&&item.path)notes.set(item.path,item)
  }
  // Old settings accepted any 36 hex/dash characters. Keep the summary
  // while preventing a malformed or shared ID from mixing note histories.
  const ids=new Set()
  for(const [path,item] of notes){
    const valid=typeof item.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)
    const id=valid&&!ids.has(item.id)?item.id:crypto.randomUUID()
    notes.set(path,{path,id,original:item.original,excerpt:item.excerpt})
    ids.add(id)
  }
  const prefs={
    position:Number.isFinite(pos?.left)&&Number.isFinite(pos?.top)?pos:undefined,
    targets:platforms.map(([id])=>id).filter(id=>Array.isArray(raw?.targets)&&raw.targets.includes(id)),
    notes,
    openNotes:new Set(),
    save(){
      try{app.saveLocalStorage(key,{position:prefs.position,targets:prefs.targets,notes:[...notes.values()]})}
      catch{warn()}
    }
  }
  function move(before,after){
    let changed=false
    for(const [path,item] of [...notes]){
      if(path!==before&&!path.startsWith(before+'/'))continue
      notes.delete(path)
      if(after){
        item.path=after+path.slice(before.length)
        notes.set(item.path,item)
      }
      changed=true
    }
    if(changed)prefs.save()
  }
  plugin.registerEvent(app.vault.on('rename',(file,old)=>move(old,file.path)))
  plugin.registerEvent(app.vault.on('delete',file=>{
    // A panel can outlive the note, even before its first debounced save.
    // A replacement at the same path must not inherit this editor's text.
    for(const note of prefs.openNotes){
      if(note.file===file||note.file.path===file.path||note.file.path.startsWith(file.path+'/'))note.deleted=true
    }
    move(file.path)
  }))
  return prefs
}

class SendNote extends Modal{
  constructor(app,view,note,prefs){
    super(app)
    this.view=view
    this.note=note
    this.prefs=prefs
  }
  onOpen(){
    const {contentEl:root,note,prefs}=this
    prefs.openNotes.add(note)
    const deletedMessage='原笔记已删除，请关闭面板后重新选择笔记'
    let saved=prefs.notes.get(note.path)
    const remember=()=>{
      const item=prefs.notes.get(note.file.path)||{path:note.file.path,id:crypto.randomUUID()}
      prefs.notes.set(item.path,item)
      saved=item
      return item
    }
    this.containerEl.addClass('linkgo-overlay')
    this.modalEl.addClass('linkgo-modal')
    this.titleEl.setText('LinkGo')
    this.titleEl.addClass('lg-brand')
    this.stopDrag=enableDrag(this.modalEl,this.titleEl.closest('.modal-header')||this.titleEl,this.containerEl,prefs)
    const top=root.createDiv({cls:'lg-heading'})
    const title=top.createEl('h3',{text:note.title||note.file.basename})
    title.title=title.textContent
    const history=top.createEl('button',{text:'分发记录',attr:{'aria-expanded':'false'}})
    const results=root.createDiv({cls:'lg-results'})
    results.hidden=true
    history.onclick=async()=>{
      results.hidden=!results.hidden
      history.setAttribute('aria-expanded',String(!results.hidden))
      if(results.hidden)return
      results.empty()
      if(note.deleted){results.setText(deletedMessage);return}
      const id=prefs.notes.get(note.file.path)?.id
      const info=results.createDiv()
      const all=results.createEl('button',{text:id?'此笔记的全部记录':'查看全部记录'})
      all.onclick=()=>window.open(studio+'/#history'+(id?'/obsidian-'+id:''),'_blank')
      if(!id){info.setText('这篇笔记还没有通过新版插件发送过');return}
      info.setText('正在读取最近一次分发状态…')
      try{
        const latest=await post('latest',undefined,undefined,id)
        if(!info.isConnected)return
        if(!latest||!Array.isArray(latest.rows)||!/^[a-f0-9-]{36}$/.test(latest.id)){
          info.setText('暂无本次运行的结果，可查看此笔记的全部记录')
          return
        }
        info.setText('上次分发 · '+new Date(latest.created).toLocaleString())
        for(const {id,label} of latest.rows){
          const name=platforms.find(([key])=>key===id)?.[1]
          if(!name)continue
          const line=info.createDiv()
          line.createSpan({text:name})
          line.createSpan({text:label})
        }
        const detail=results.createEl('button',{text:'查看任务详情'})
        detail.onclick=()=>window.open(studio+'/#task/'+latest.id,'_blank')
      }catch(e){info.setText(e.message)}
    }
    const field=root.createEl('label',{text:'文章简介',cls:'lg-excerpt'})
    const excerpt=field.createEl('textarea',{placeholder:'填写文章简介（选填）'})
    excerpt.value=saved?.original===note.excerpt&&typeof saved.excerpt==='string'?saved.excerpt:note.excerpt
    // A changed frontmatter description supersedes an old manual override.
    if(saved&&saved.original!==undefined&&saved.original!==note.excerpt){
      delete saved.original
      delete saved.excerpt
      prefs.save()
    }
    let timer
    const flush=()=>{
      clearTimeout(timer)
      timer=undefined
      if(note.deleted||note.file.path!==note.path&&prefs.notes.get(note.file.path)!==saved)return
      const item=remember()
      if(excerpt.value===note.excerpt){delete item.original;delete item.excerpt}
      else{item.original=note.excerpt;item.excerpt=excerpt.value}
      prefs.save()
    }
    excerpt.oninput=()=>{clearTimeout(timer);timer=setTimeout(flush,350)}
    this.flush=()=>{if(timer)flush()}
    let cover=note.cover
    const row=root.createDiv({cls:'lg-cover'})
    const thumb=row.createEl('img',{attr:{alt:'封面预览'}})
    thumb.onerror=()=>{thumb.hidden=true}
    const name=row.createSpan()
    const input=row.createEl('input',{type:'file',attr:{accept:'.png,.apng,.jpg,.jpeg,.jfif,.webp,.gif,.bmp,.avif'}})
    input.hidden=true
    const choose=row.createEl('button')
    const fromBody=row.createEl('button',{text:'从正文选'})
    fromBody.setAttribute('aria-expanded','false')
    const clear=row.createEl('button',{text:'移除'})
    const gallery=root.createDiv({cls:'lg-gallery'})
    const hideGallery=()=>{
      gallery.hidden=true
      gallery.empty()
      fromBody.setAttribute('aria-expanded','false')
    }
    hideGallery()
    const show=()=>{
      hideGallery()
      this.releasePreview()
      let src=''
      let label='文章封面（选填）'
      if(cover&&(typeof cover==='string'||cover.item)){
        const item=cover.item||localImage(this.app,note,cover)
        label=item?item.name:'未找到本地封面，请更换或移除'
        if(item)src=this.app.vault.getResourcePath(item)
      }else if(cover){
        label=cover.name
        src=this.preview=URL.createObjectURL(cover)
      }
      thumb.hidden=!src
      if(src)thumb.src=src
      else thumb.removeAttribute('src')
      name.setText(label)
      name.title=label
      clear.hidden=!cover
      choose.setText(cover?'更换封面':'上传封面')
    }
    choose.onclick=()=>input.click()
    function accept(file){
      if(!file||busy)return
      if(!image.test(file.name)||!file.size||file.size>24*1024*1024){
        status.setText('请选择不超过 24 MB 的 PNG、JPG、WebP、GIF、BMP 或 AVIF 文件')
        return
      }
      cover=file
      status.setText(hint)
      show()
    }
    input.onchange=()=>{accept(input.files[0]);input.value=''}
    row.title='可拖入图片，或在面板内粘贴图片'
    for(const type of ['dragover','drop','paste'])root.addEventListener(type,event=>{
      const data=event.clipboardData||event.dataTransfer
      if(!data||(!data.files.length&&!Array.from(data.types).includes('Files')))return
      event.preventDefault()
      event.stopPropagation()
      if(type!=='dragover')accept(data.files[0])
    })
    fromBody.onclick=async()=>{
      if(!gallery.hidden){hideGallery();return}
      gallery.hidden=false
      fromBody.setAttribute('aria-expanded','true')
      try{
        const {embeds}=await indexedPictures(this.app,note)
        if(!root.isConnected||gallery.hidden||busy)return
        const items=new Map()
        for(const embed of embeds){
          const item=localImage(this.app,note,embed.link)
          if(item)items.set(item.path,item)
        }
        if(!items.size)throw Error('这篇笔记没有可用的本地配图')
        gallery.empty()
        status.setText(hint)
        for(const item of items.values()){
          const pick=gallery.createEl('button',{attr:{title:item.path,'aria-label':'设为封面 '+item.path}})
          pick.createEl('img',{attr:{loading:'lazy',src:this.app.vault.getResourcePath(item),alt:item.name}})
          pick.onclick=()=>{cover={item};show();status.setText(hint)}
        }
      }catch(e){hideGallery();status.setText(e.message)}
    }
    clear.onclick=()=>{cover='';input.value='';status.setText(hint);show()}
    show()
    const selected=new Set(prefs.targets)
    const rememberSelection=()=>{
      prefs.targets=[...selected]
      prefs.save()
    }
    const heading=root.createDiv({cls:'lg-head'})
    heading.createSpan({text:'目标平台'})
    const count=heading.createEl('button',{cls:'lg-filter',attr:{'aria-pressed':'false'}})
    const reset=heading.createEl('button',{text:'清空选择',cls:'lg-filter'})
    const search=root.createDiv({cls:'lg-search'}).createEl('input',{type:'search',placeholder:'搜索平台',attr:{'aria-label':'搜索平台'}})
    const list=root.createDiv({cls:'lg-platforms'})
    const entries=platforms.map(([id,title])=>{
      const label=list.createEl('label')
      const box=label.createEl('input',{type:'checkbox'})
      box.checked=selected.has(id)
      label.createSpan({cls:'lg-icon',attr:{'data-platform':id,'aria-hidden':'true'}})
      label.createSpan({text:title})
      box.onchange=()=>{if(box.checked)selected.add(id);else selected.delete(id);rememberSelection();refresh()}
      return {id,label,box,key:(id+title+(id==='bilibili'?'B站':id==='aistudio'?'飞浆 百度飞桨 PaddlePaddle':'')).toLowerCase()}
    })
    const empty=list.createSpan({text:'未找到匹配的平台'})
    empty.hidden=true
    let onlySelected=false
    function filter(){
      const query=search.value.trim().toLowerCase()
      for(const row of entries)row.label.hidden=(onlySelected&&!selected.has(row.id))||!row.key.includes(query)
      empty.hidden=entries.some(row=>!row.label.hidden)
    }
    search.oninput=()=>{filter();list.scrollTop=0}
    count.onclick=()=>{
      onlySelected=!onlySelected
      search.value=''
      list.scrollTop=0
      refresh()
    }
    reset.onclick=()=>{
      selected.clear()
      rememberSelection()
      for(const row of entries)row.box.checked=false
      search.value=''
      list.scrollTop=0
      refresh()
    }
    const hint='仅导入笔记副本，确认分发后才会发送到平台。'
    const status=root.createEl('p',{text:hint,attr:{role:'status'}})
    const footer=root.createDiv({cls:'lg-actions'})
    const edit=footer.createEl('button',{text:'发送到编辑器'})
    const send=footer.createEl('button',{text:'检查并分发',cls:'lg-primary'})
    let busy=false
    function refresh(){
      if(!selected.size)onlySelected=false
      count.setText(onlySelected?'显示全部':selected.size?'只看已选（'+selected.size+'）':'已选 0 个')
      count.setAttribute('aria-pressed',String(onlySelected))
      reset.hidden=!selected.size
      search.placeholder=onlySelected?'搜索已选平台':'搜索平台'
      filter()
      for(const control of root.querySelectorAll('textarea,input,button')){
        control.disabled=busy
      }
      send.disabled=busy||!selected.size
      count.disabled=busy||!selected.size
    }
    refresh()
    const submit=async direct=>{
      if(busy)return
      hideGallery()
      busy=true
      refresh()
      status.setText('正在连接本机文章编辑器…')
      try{
        const unchanged=()=>{
          if(note.deleted)throw Error(deletedMessage)
          if(this.view.file!==note.file||note.file.path!==note.path||this.view.getViewData()!==note.source)
            throw Error('笔记已变化，请重新打开 LinkGo')
        }
        unchanged()
        await post('ping')
        if(!root.isConnected)return
        unchanged()
        status.setText('正在准备本地副本…')
        this.flush()
        const {id}=remember()
        prefs.save()
        const {form,verifyImages}=await packet(this.app,note,excerpt.value,cover,direct?[...selected]:[],id,()=>root.isConnected)
        if(!root.isConnected)return
        const response=new Response(form)
        const data=Buffer.from(await response.arrayBuffer())
        if(!root.isConnected)return
        unchanged()
        verifyImages()
        status.setText('正在发送到文章编辑器…')
        const ticket=await post('put',data,response.headers.get('content-type'))
        if(!root.isConnected)return
        if(note.deleted)throw Error(deletedMessage)
        window.open(studio+'/#import/obsidian-'+ticket,'_blank')
        this.close()
      }catch(error){
        status.setText(error.message||'读取失败，请重试')
      }finally{busy=false;refresh()}
    }
    edit.onclick=()=>submit(false)
    send.onclick=()=>submit(true)
  }
  releasePreview(){
    if(this.preview)URL.revokeObjectURL(this.preview)
    this.preview=undefined
  }
  onClose(){
    this.prefs.openNotes.delete(this.note)
    this.flush?.()
    this.stopDrag?.()
    this.releasePreview()
    this.contentEl.empty()
  }
}

module.exports=class LinkGo extends Plugin{
  onload(){
    const {workspace}=this.app
    const prefs=preferences(this)
    const show=view=>{
      if(!view){new Notice('请先打开一篇 Markdown 笔记');return}
      try{new SendNote(this.app,view,snapshot(view),prefs).open()}
      catch(error){new Notice(error.message||'无法读取笔记属性')}
    }
    const open=()=>show(workspace.getActiveViewOfType(MarkdownView))
    this.addRibbonIcon('send','LinkGo · 发送当前笔记',open)
    this.addCommand({id:'send-note',name:'发送当前笔记',callback:open})
    this.addCommand({id:'history',name:'查看分发记录',callback:()=>window.open(studio+'/#history','_blank')})

    // The clicked pane may not be the active one in a split workspace.
    const actions=new Map()
    const sync=()=>{
      const views=new Set(workspace.getLeavesOfType('markdown').map(leaf=>leaf.view)
        .filter(view=>view instanceof MarkdownView))
      for(const [view,button] of actions){
        if(views.has(view)&&button.parentElement)continue
        button.remove()
        actions.delete(view)
      }
      for(const view of views){
        if(actions.has(view))continue
        const button=view.addAction('send','LinkGo · 发送当前笔记',()=>show(view))
        button.addClass('linkgo-entry')
        button.createSpan({text:'LinkGo'})
        actions.set(view,button)
      }
    }
    this.registerEvent(workspace.on('layout-change',sync))
    this.registerEvent(workspace.on('file-open',sync))
    this.register(()=>{
      for(const button of actions.values())button.remove()
      actions.clear()
    })
    sync()
  }
}
