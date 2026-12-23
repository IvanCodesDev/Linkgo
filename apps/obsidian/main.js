const {Plugin,Modal,Notice,MarkdownView,getFrontMatterInfo,parseYaml}=require('obsidian')
const http=require('http')

const studio='http://127.0.0.1:5176'
const platforms=[
  ['wechat','微信公众号'],['csdn','CSDN'],['juejin','稀土掘金'],['tencent','腾讯云开发者社区'],
  ['51cto','51CTO'],['infoq','InfoQ'],['xiaohongshu','小红书'],['zhihu','知乎'],['douyin','抖音'],
  ['x','X'],['weibo','微博'],['aliyun','阿里云开发者社区'],['huawei','华为云开发者社区'],
  ['huaweidev','华为开发者社区'],['googledev','谷歌开发者社区'],['microsoft','微软开发者社区'],
  ['volcengine','火山引擎开发者社区'],['primebot','启元机器人开发者社区'],['bilibili','哔哩哔哩'],
  ['toutiao','头条号'],['baijiahao','百家号'],['sohu','搜狐号'],['netease','网易号'],
  ['oschina','开源中国'],['feishu','飞书'],['yuque','语雀'],['notion','Notion']
]
const image=/\.(png|jpe?g|webp|bmp|gif|avif)$/i
const unavailable='请先启动本机 LinkGo 文章编辑器，再重新发送'

// Bypass browser CORS only by using the desktop HTTP client. The address
// is fixed, redirects are never followed, and no cookies are attached.
function post(action,body,type){
  return new Promise((resolve,reject)=>{
    const headers={'X-LinkGo-Obsidian':action,'Content-Length':body?.length||0}
    if(type)headers['Content-Type']=type
    const req=http.request(studio+'/_linkgo/obsidian',{method:'POST',headers},res=>{
      let result=''
      res.setEncoding('utf8')
      res.on('data',chunk=>{if(result.length<256)result+=chunk})
      res.on('error',()=>reject(Error(unavailable)))
      res.on('end',()=>{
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
  return {source,file,body,title:text('title'),excerpt:text('description')||text('summary'),
    cover:text('cover').replace(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/,'$1')}
}

async function packet(app,note,excerpt,cover,targets){
  const form=new FormData()
  const title=note.title?'---\ntitle: '+JSON.stringify(note.title)+'\n---\n\n':''
  const file=new Blob([title,note.body],{type:'text/markdown'})
  if(file.size>5*1024*1024)throw Error('笔记正文超过 5 MB')
  form.append('note',file,'note.md')
  let size=file.size
  const images=new Map()
  const resolve=path=>{
    const item=app.metadataCache.getFirstLinkpathDest(path,note.file.path)
    if(!item||!image.test(item.path)||item.path.split('/').some(part=>part.startsWith('.')))
      throw Error('找不到笔记中的图片，请检查「'+path+'」')
    return item
  }
  function budget(bytes){
    if(!bytes||bytes>24*1024*1024)throw Error('图片为空或超过 24 MB')
    size+=bytes
    if(size>128*1024*1024)throw Error('笔记和配图总大小超过 128 MB')
  }
  // Only resolve actual image embeds. Never read the linked Markdown notes,
  // the contents of code samples, or the rest of the vault.
  for(const embed of app.metadataCache.getFileCache(note.file)?.embeds||[]){
    if(!image.test(embed.link)||/^(?:[\w+.-]+:|\/)/.test(embed.link))continue
    const {start,end}=embed.position
    if(note.source.slice(start.offset,end.offset)!==embed.original)continue
    const item=resolve(embed.link)
    if(images.has(item.path))continue
    if(images.size>=1000)throw Error('一篇笔记最多发送 1000 张本地图片')
    budget(item.stat.size)
    const data=new Blob([await app.vault.readBinary(item)])
    images.set(item.path,data)
    form.append('image'+(images.size-1),data,'image')
  }
  let coverName
  if(cover){
    if(typeof cover==='string'){
      const item=resolve(cover)
      budget(item.stat.size)
      coverName=item.name
      form.append('cover',images.get(item.path)||new Blob([await app.vault.readBinary(item)]),'cover')
    }else{
      if(!image.test(cover.name))throw Error('请选择 PNG、JPG、WebP、GIF、BMP 或 AVIF 图片')
      budget(cover.size)
      coverName=cover.name
      form.append('cover',cover,'cover')
    }
  }
  form.append('meta',JSON.stringify({note:note.file.path,images:[...images.keys()],cover:coverName,excerpt,targets}))
  return form
}

class SendNote extends Modal{
  constructor(app,view,note){
    super(app)
    this.view=view
    this.note=note
  }
  onOpen(){
    const {contentEl:root,note}=this
    this.modalEl.addClass('linkgo-modal')
    this.titleEl.setText('LinkGo')
    root.createEl('h3',{text:note.title||note.file.basename})
    const field=root.createEl('label',{text:'文章简介'})
    const excerpt=field.createEl('textarea',{placeholder:'填写文章简介（选填）'})
    excerpt.value=note.excerpt
    let cover=note.cover
    const row=root.createDiv({cls:'lg-cover'})
    const name=row.createSpan()
    const input=row.createEl('input',{type:'file',attr:{accept:'.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif'}})
    input.hidden=true
    const choose=row.createEl('button')
    const clear=row.createEl('button',{text:'移除'})
    const show=()=>{
      name.setText(cover?(typeof cover==='string'?cover.split('/').pop():cover.name):'文章封面（选填）')
      clear.hidden=!cover
      choose.setText(cover?'更换封面':'上传封面')
    }
    choose.onclick=()=>input.click()
    input.onchange=()=>{if(input.files[0])cover=input.files[0];show()}
    clear.onclick=()=>{cover='';input.value='';show()}
    show()
    const selected=new Set()
    const heading=root.createDiv({cls:'lg-head'})
    heading.createSpan({text:'目标平台'})
    const count=heading.createSpan()
    const search=root.createEl('input',{type:'search',placeholder:'搜索平台'})
    const list=root.createDiv({cls:'lg-platforms'})
    const entries=platforms.map(([id,title])=>{
      const label=list.createEl('label')
      const box=label.createEl('input',{type:'checkbox'})
      label.createSpan({text:title})
      box.onchange=()=>{if(box.checked)selected.add(id);else selected.delete(id);refresh()}
      return {label,key:(id+title+(id==='bilibili'?'B站':'')).toLowerCase()}
    })
    const empty=list.createSpan({text:'未找到匹配的平台'})
    empty.hidden=true
    search.oninput=()=>{
      for(const row of entries)row.label.hidden=!row.key.includes(search.value.trim().toLowerCase())
      empty.hidden=entries.some(row=>!row.label.hidden)
    }
    const status=root.createEl('p',{attr:{role:'status'}})
    const footer=root.createDiv({cls:'lg-actions'})
    const edit=footer.createEl('button',{text:'发送到编辑器'})
    const send=footer.createEl('button',{text:'检查并分发',cls:'lg-primary'})
    let busy=false
    function refresh(){
      count.setText('已选 '+selected.size+' 个')
      edit.disabled=busy
      send.disabled=busy||!selected.size
    }
    refresh()
    const submit=async direct=>{
      if(busy)return
      busy=true
      refresh()
      status.setText('正在准备本地副本…')
      try{
        if(this.view.file!==note.file||this.view.getViewData()!==note.source)throw Error('笔记已变化，请重新打开 LinkGo')
        const form=await packet(this.app,note,excerpt.value,cover,direct?[...selected]:[])
        const response=new Response(form)
        const data=Buffer.from(await response.arrayBuffer())
        await post('ping')
        if(!root.isConnected)return
        const ticket=await post('put',data,response.headers.get('content-type'))
        if(!root.isConnected)return
        window.open(studio+'/#import/obsidian-'+ticket,'_blank')
        this.close()
      }catch(error){
        status.setText(error.message||'读取失败，请重试')
      }finally{busy=false;refresh()}
    }
    edit.onclick=()=>submit(false)
    send.onclick=()=>submit(true)
  }
  onClose(){this.contentEl.empty()}
}

module.exports=class LinkGo extends Plugin{
  onload(){
    const open=()=>{
      const view=this.app.workspace.getActiveViewOfType(MarkdownView)
      if(!view){new Notice('请先打开一篇 Markdown 笔记');return}
      try{new SendNote(this.app,view,snapshot(view)).open()}
      catch(error){new Notice(error.message||'无法读取笔记属性')}
    }
    this.addRibbonIcon('send','LinkGo · 发送当前笔记',open)
    this.addCommand({id:'send-note',name:'发送当前笔记',callback:open})
    this.addCommand({id:'history',name:'查看分发记录',callback:()=>window.open(studio+'/#history','_blank')})
  }
}
