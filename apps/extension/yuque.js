import {draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {documentLink} from './documentLinks.mjs'
import {imageDigest,bindDraftAccount,checkedArticleUploads,uploadCache} from './uploadCache.js'
import {articlePicturePlan,imageData} from './imageData.js'

const dashboard='https://www.yuque.com/dashboard'
const login='请登录语雀后继续同步'

// This function is serialized by chrome.scripting. Only the destination list,
// upload URL and save acknowledgements leave the signed-in page.
export async function yuquePage(action,p={}){
  const login='请登录语雀后继续同步'
  if(location.origin!=='https://www.yuque.com'||location.pathname.startsWith('/login'))return {error:login}
  const token=document.cookie.match(/(?:^|;\s*)yuque_ctoken=([^;]+)/)?.[1]
  if(!token)return {error:login}
  const numeric=id=>(typeof id==='string'||Number.isSafeInteger(id))&&/^[1-9]\d{0,18}$/.test(String(id))
  const call=async(path,method='GET',body)=>{
    const file=body instanceof FormData
    const headers={'x-csrf-token':decodeURIComponent(token),accept:'application/json'}
    if(body&&!file)headers['content-type']='application/json'
    const read=method==='GET',convert=path==='docs/convert'
    const stage=read?'读取':convert?'转换正文':file?'上传配图':path==='docs'?'创建文档':
      path.endsWith('/content')?'保存正文':'调整目录'
    // Conversion is a pure preview. A lost reply to any other POST or PUT
    // must not result in another document, attachment, move or overwrite.
    const attempts=read||convert?3:1
    for(let i=0;i<attempts;i++){
      if(i)await new Promise(resolve=>setTimeout(resolve,600*i))
      let res
      try{
        res=await fetch('/api/'+path,{method,headers,credentials:'same-origin',cache:'no-store',
          body:file?body:JSON.stringify(body),signal:AbortSignal.timeout(i?9000:22000)})
      }catch(e){
        if(i+1<attempts)continue
        throw Error('语雀'+stage+(e.name==='TimeoutError'?'超时':'连接中断'))
      }
      if(res.headers.has('retry-after')||res.status===429)throw Error('语雀暂时限制请求，请稍后重试')
      if(res.status===401||/\/login/.test(res.url))throw Error(login)
      if(!res.ok||res.status===206||res.headers.has('content-range')){
        if(i+1<attempts&&[500,502,503,504].includes(res.status))continue
        throw Error('语雀'+stage+'失败（HTTP '+res.status+'）')
      }
      const json=await res.json().catch(()=>null)
      if(!json)throw Error('语雀'+stage+'未返回有效数据')
      if(json.data==null||json.error||json.errors?.length||[json.ok,json.success].some(v=>[false,0,'false','0'].includes(v))||
        [json.code,json.errorCode,json.statusCode].some(v=>v!=null&&!/^(?:0+|200|201)$/.test(String(v))))
        throw Error('语雀未确认操作，请检查知识库权限')
      return json.data
    }
  }
  try{
    if(action==='folders'){
      const user=await call('mine')
      if(!numeric(user?.id))throw Error(login)
      const books=await call('books?user_id='+user.id+'&limit=100')
      const folders=books.filter(b=>numeric(b.id)&&b.name&&String(b.user_id??b.user?.id)===String(user.id)
        &&[0,'0',false].includes(b.public)&&b.abilities?.create_doc!==false)
        .map(b=>({id:String(b.id),name:String(b.name).slice(0,100)}))
      const routes={}
      for(const book of books)if(folders.some(f=>f.id===String(book.id))){
        const owner=book.user?.login||user.login
        if(owner&&book.slug)routes[String(book.id)]=owner+'/'+book.slug
      }
      return {uid:String(user.id),folders,routes}
    }
    if(!numeric(p.book))throw Error('请重新选择语雀知识库')
    const bookId=Number.isSafeInteger(Number(p.book))?Number(p.book):p.book
    if(action==='catalog'){
      const nodes=await call('catalog_nodes?book_id='+p.book)
      const byId=new Map(nodes.map(n=>[n.uuid,n]))
      const groups=nodes.filter(n=>n.type==='TITLE'&&/^[\w-]{1,80}$/.test(n.uuid)).map(n=>{
        const seen=new Set(),names=[]
        for(let a=n;a&&!seen.has(a.uuid);a=byId.get(a.parent_uuid)){
          seen.add(a.uuid)
          names.unshift(a.title)
        }
        return {id:n.uuid,name:names.join(' / ')}
      })
      const entry=nodes.find(n=>n.type==='DOC'&&String(n.doc_id)===p.id)
      return {groups,entry:entry?{uuid:entry.uuid,parent:entry.parent_uuid||''}:null}
    }
    async function confirmUser(){
      if(!p.uid)return
      const user=await call('mine')
      if(!numeric(user?.id)||String(user.id)!==p.uid)throw Error('语雀账号已变更，请切回原账号')
    }
    function matchesDestination(doc){
      const book=doc.book_id??doc.book?.id
      return (book==null||numeric(book)&&String(book)===p.book)&&
        (doc.title==null||doc.title===p.title)&&
        (doc.public==null||[0,'0',false].includes(doc.public))&&
        (doc.status==null||[0,'0'].includes(doc.status))
    }
    if(action==='create'){
      await confirmUser()
      const doc=await call('docs','POST',{book_id:bookId,title:p.title,type:'Doc',format:'lake',status:0,public:0})
      if(!numeric(doc?.id))throw Error('语雀未返回文档编号')
      if(!matchesDestination(doc))throw Error('语雀文档与所选私密知识库不符，已停止写入')
      const checkBeforeUpload=doc.public==null||doc.status==null||doc.title==null||(doc.book_id??doc.book?.id)==null
      return {id:String(doc.id),checkBeforeUpload}
    }
    if(!numeric(p.id))throw Error('语雀文档编号无效')
    async function ensureEmpty(){
      const doc=await call('docs/'+p.id+'?book_id='+p.book)
      if(String(doc.id)!==p.id||String(doc.book_id??doc.book?.id)!==p.book||doc.title!==p.title||
        ![0,'0',false].includes(doc.public)||![0,'0'].includes(doc.status)||
        (doc.draft_version!=null&&![0,'0'].includes(doc.draft_version)))
        throw Error('语雀文档信息或版本已变化，已停止续传')
      // Check every representation, including unpublished edits. Only allow
      // a known blank paragraph, never embedded cards or an omitted body.
      const fields=[doc.body_asl_draft,doc.body_draft,doc.body_asl,doc.body,doc.body_html].filter(v=>v!=null)
      if(!fields.length||!fields.every(value=>{
        if(typeof value!=='string')return false
        const template=document.createElement('template')
        template.innerHTML=value
        return !template.content.textContent.trim()&&!template.content.querySelector(':not(p,br,div,span)')&&
          !template.content.querySelector('[data-card-key],[data-card-value],[contenteditable=false]')
      }))throw Error('语雀原文档已有内容或无法确认空白，已停止续传')
    }
    if(action==='empty'){
      await ensureEmpty()
      return {empty:true}
    }
    if(action==='locate'){
      const doc=await call('docs/'+p.id+'?book_id='+p.book)
      if(String(doc.id)!==p.id||String(doc.book_id??doc.book?.id)!==p.book||p.title&&doc.title!==p.title||!doc.slug||!/^[\w-]+$/.test(doc.slug))throw Error('语雀文档与知识库不匹配')
      return {slug:doc.slug}
    }
    if(action==='group'){
      await call('catalog_nodes/move','PUT',{book_id:bookId,target_book_id:bookId,node_uuid:p.node,
        target_uuid:p.parent,action:'appendChild',with_children:false,insert_to_catalog:true})
      return {sent:true}
    }
    if(action==='upload'){
      const format=/^data:(image\/(?:png|jpeg|gif));base64,/i.exec(p.data)
      if(!format||p.data.length===format[0].length)throw Error('图片为空或格式无效')
      const raw=atob(p.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const file=new Blob([bytes],{type:format[1]})
      const form=new FormData()
      form.append('file',file,'image.'+file.type.split('/')[1])
      await confirmUser()
      const info=await call('upload/attach?attachable_type=Doc&attachable_id='+p.id+'&type=image','POST',form)
      const url=new URL(info.url)
      if(url.protocol!=='https:'||!/\.(nlark|yuque|alipayobjects)\.com$/.test(url.hostname))throw Error('语雀图片地址无效')
      return {url:url.href}
    }
    // Compare the complete sequence instead of accepting a matching suffix.
    // Lake may wrap one image in an image card and an inner img, or store a
    // code block in the URL-encoded value of a card.
    function outsideCode(markdown,map){
      let fence=''
      return markdown.split('\n').map(line=>{
        const mark=line.match(/^ {0,3}(\x60{3,}|~{3,})/)
        if(mark){
          if(!fence)fence=mark[1]
          else if(mark[1].startsWith(fence)&&!line.slice(mark[0].length).trim())fence=''
          return line
        }
        return fence||/^(?: {4}|\t)/.test(line)?line:map(line)
      }).join('\n')
    }
    function snapshot(html){
      const template=document.createElement('template')
      template.innerHTML=html
      const root=template.content
      const clean=text=>text.normalize('NFC').replace(/[\s\u200b\ufeff]/g,'')
      for(const el of root.querySelectorAll('ne-heading-ext,ne-heading-anchor,ne-heading-fold,ne-list-symbol,ne-list-marker,ne-toolbar,ne-ui'))el.remove()
      for(const el of root.querySelectorAll('ne-h1,ne-h2,ne-h3,ne-h4,ne-h5,ne-h6,ne-p')){
        const node=document.createElement(el.localName.slice(3))
        node.append(...el.childNodes)
        el.replaceWith(node)
      }
      const kindOf=el=>el.getAttribute('name')||el.getAttribute('data-card-key')||el.getAttribute('data-card-name')
      const cardSources=new Map()
      for(const el of root.querySelectorAll('ne-card,card,[data-card-key]')){
        const kind=kindOf(el)
        if(kind==='image'){
          // Read the stored file, not an inner lazy-loading thumbnail. Do
          // not put its URL on a live element or initiate a new request.
          let src=el.getAttribute('src')||el.querySelector('img')?.getAttribute('src')
          const raw=el.getAttribute('value')||el.getAttribute('data-card-value')
          if(raw)try{
            const data=JSON.parse(decodeURIComponent(raw.replace(/^data:/,'')))
            src=data.src||data.url||src
          }catch{/* Older cards may expose only the rendered image. */}
          const img=document.createElement('img')
          cardSources.set(img,src)
          el.replaceWith(img)
        }else if(['math','formula','checkbox'].includes(kind)){
          // Lake stores these as atomic cards without visible text.
          try{
            const raw=el.getAttribute('value')||el.getAttribute('data-card-value')||''
            const value=raw?JSON.parse(decodeURIComponent(raw.replace(/^data:/,''))):{}
            if(kind==='checkbox'&&typeof value.checked!=='boolean'){
              const state=value.checked??value.value??el.getAttribute('checked')
              if([true,'true','1',1,'checked'].includes(state))value.checked=true
              else if([false,'false','0',0].includes(state))value.checked=false
            }
            if(kind==='checkbox'){
              if(typeof value.checked==='boolean')el.replaceWith(value.checked?'☑':'☐')
            }else{
              const tex=value.code??value.formula??value.latex??el.querySelector('annotation[encoding="application/x-tex"],.ne-math-code:not(:has(.katex))')?.textContent
              if(typeof tex==='string'&&tex.trim()){
                const display=value.displayMode===true||value.display===true||(el.getAttribute('type')||el.getAttribute('data-card-type'))==='block'
                const delim=display?'$$':'$'
                el.replaceWith(delim+tex+delim)
              }
            }
          }catch{/* Unknown card encodings must still fail comparison. */}
        }else if(kind==='codeblock'||kind==='code'){
          const pre=document.createElement('pre')
          const lines=[...el.querySelectorAll('.cm-content .cm-line')]
          pre.textContent=lines.length?lines.map(line=>line.textContent).join('\n'):el.textContent
          try{
            const value=el.getAttribute('value')||el.getAttribute('data-card-value')||''
            const data=JSON.parse(decodeURIComponent(value.replace(/^data:/,'')))
            if(typeof data.code==='string')pre.textContent=data.code
          }catch{/* A rendered code card may have plain text instead. */}
          el.replaceWith(pre)
        }
      }
      // A displayed formula in an otherwise empty paragraph can also
      // arrive as a lone inline card. Compare its TeX within the paragraph.
      for(const p of root.querySelectorAll('p')){
        if(p.closest('pre,code')||p.querySelector('img,code,pre'))continue
        const body=p.textContent.trim()
        if(/^\$\$[^$]+\$\$$/.test(body))p.textContent=body.slice(1,-1)
      }
      const images=root.querySelectorAll('img')
      let unresolved=false
      const sources=Array.from(images,image=>{
        const src=(cardSources.get(image)||image.getAttribute('src'))?.toString().trim()
        if(!src)return ''
        if(/^linkgoasset[a-f0-9]{32}$/i.test(src))unresolved=true
        // Renewal of a CDN signature must not look like a new file.
        try{
          const url=new URL(src)
          if(/^https?:$/.test(url.protocol))return url.origin+url.pathname
        }catch{/* Opaque image cards still participate in position checks. */}
        return ''
      })
      for(const image of images)image.replaceWith('\ufffc')
      const headings=Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'),el=>el.tagName+clean(el.textContent))
      const code=Array.from(root.querySelectorAll('pre'),el=>el.textContent.replace(/\r\n?/g,'\n').replace(/\n$/,''))
      const cards=[...new Set(Array.from(root.querySelectorAll('card,[data-card-key]'),el=>el.getAttribute('name')||el.getAttribute('data-card-key')).filter(x=>/^[a-z]{1,16}$/i.test(x)))]
      return {images:images.length,sources,unresolved,headings:JSON.stringify(headings),code:JSON.stringify(code),text:clean(root.textContent),cards}
    }
    function difference(actual,expected){
      if(actual.images!==expected.images)return '图片数量不符（'+actual.images+'/'+expected.images+'）'
      if(actual.unresolved)return '图片地址未转换'
      const changed=actual.sources.findIndex((src,i)=>src&&expected.sources[i]&&src!==expected.sources[i])
      if(changed!==-1)return '第 '+(changed+1)+' 张图片与原图不符'
      if(actual.headings!==expected.headings)return '标题层级或顺序不符'
      if(actual.code!==expected.code)return '代码内容不符'
      if(actual.text!==expected.text){
        let i=0
        while(i<actual.text.length&&actual.text[i]===expected.text[i])i++
        return '正文或配图位置不符（第 '+(i+1)+' 字起不同，读到 '+actual.text.length+'/'+expected.text.length+' 字）'
      }
      return ''
    }
    // A later verification has only the editor's randomized placeholders.
    // Compare ordered CDN paths inside the page, never return private links.
    async function readDifference(actual,expected){
      const reason=difference(actual,expected)
      if(reason||!p.mediaDigest)return reason
      if(actual.sources.some(src=>!src))return '图片地址尚未完整读回'
      const data=new TextEncoder().encode(JSON.stringify([p.id,...actual.sources]))
      const bytes=await crypto.subtle.digest('SHA-256',data)
      const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
      return digest===p.mediaDigest?'':'图片内容或顺序与原稿不符'
    }
    async function compare(expected){
      const doc=await call('docs/'+p.id+'?book_id='+p.book)
      if(!matchesDestination(doc)||String(doc.id)!==p.id||doc.title!==p.title||String(doc.book_id??doc.book?.id)!==p.book)return '文档信息不符'
      const content=doc.body_asl_draft??doc.body_draft??(doc.body_asl||doc.body||doc.body_html)
      if(!content)return '正文尚未读回'
      return readDifference(snapshot(content),expected)
    }
    if(action==='readPage'){
      if(location.pathname!==p.path||location.origin!=='https://www.yuque.com')throw Error('语雀文档路径已变化')
      const expected=snapshot(p.html)
      let reason='正文尚未读回'
      // Background readers virtualize entire sections. Compare a fresh
      // export of this one document to the source before trying the DOM.
      if(!/^\/[\w-]+\/[\w-]+\/[\w-]+$/.test(p.path))throw Error('语雀文档路径已变化')
      const heading=document.querySelector('#article-title')
      if(heading&&heading.textContent.trim()!==p.title)throw Error('语雀文档信息不符')
      const current=()=>location.pathname===p.path&&document.querySelector('#article-title')?.textContent.trim()===p.title
      let exported
      try{
        const response=await fetch(p.path+'/markdown?attachment=true&latexcode=true&anchor=false&linebreak=false',{
          cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(14000)
        })
        if(response.ok&&!/text\/html|json/i.test(response.headers.get('content-type')||'')&&
          Number(response.headers.get('content-length')||0)<=8_000_000){
          const markdown=await response.text()
          if(markdown.trim()&&markdown.length<4_000_000){
            const source=document.createElement('template')
            source.innerHTML=p.html
            // Export surrounds CJK emphasis with underscores and can leave
            // literal pipes unescaped. Only recognize exact source spans.
            const italics=new Set([...source.content.querySelectorAll('em,i')].map(el=>el.textContent))
            const bars=new Set([...source.content.querySelectorAll('td,th')].map(el=>el.textContent.trim()).filter(cell=>cell.includes('|')))
            const canonical=outsideCode(markdown,line=>{
              if(/^\s*\|/.test(line)){
                for(const cell of bars)if(line.includes(cell))line=line.replaceAll(cell,()=>cell.replaceAll('|','\\|'))
              }
              return line.replace(/_([^_\n]+)_/g,(token,label)=>italics.has(label)?label:token)
            })
            const converted=await call('docs/convert','POST',{from:'markdown',to:'lake',content:canonical})
            if(typeof converted.content==='string'&&converted.content.trim())
              exported=await readDifference(snapshot(converted.content),expected)
          }
        }
      }catch{/* The library may not allow export. Check the reader instead. */}
      if(exported===''&&current())return {ok:true}
      for(let i=0;i<(p.passive?1:30);i++){
        const title=document.querySelector('#article-title')
        const roots=[...document.querySelectorAll('.lake-content,#article-content,.ne-viewer-body,.ne-engine,.lake-engine')].filter(root=>root.isConnected&&root.textContent.trim()&&!root.closest('aside,nav,[hidden]'))
        if(location.pathname!==p.path||title&&title.textContent.trim()!==p.title)throw Error('语雀文档信息不符')
        if(title){
          const candidates=roots.filter(el=>!roots.some(child=>child!==el&&el.contains(child)))
          if(candidates.length===1){
            const root=candidates[0]
            const cards=[...root.querySelectorAll('ne-card')]
            const code=cards.filter(el=>el.getAttribute('data-card-name')==='codeblock')
            if(!p.passive){
              const pending=root.querySelector('ne-hole,ne-table-hole')||code.find(c=>!c.querySelector('.cm-line'))
              pending?.scrollIntoView?.({block:'center',behavior:'instant'})
            }
            if(exported===''&&current())return {ok:true}
            reason=await readDifference(snapshot(root.innerHTML),expected)
            if(!reason&&current())return {ok:true}
          }else reason='未定位唯一的文档正文（'+candidates.length+'）'
        }else reason='文档标题尚未加载'
        if(!p.passive)await new Promise(resolve=>setTimeout(resolve,400))
      }
      return {ok:false,reason:exported||reason}
    }
    if(action==='save'){
      let content
      try{
        // Lake checkbox cards have no reliable text equivalent after
        // reopening. Preserve checked and unchecked labels, never code.
        const markdown=outsideCode(p.markdown,line=>line.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s)/,
          (_,prefix,tick)=>prefix+(tick===' '?'☐':'☑')))
        content=(await call('docs/convert','POST',{from:'markdown',to:'lake',content:markdown})).content
      }catch(e){
        // Only this in-page branch can prove the PUT has not been attempted.
        // Losing the script reply, including during conversion, stays read-only.
        if(/^语雀转换正文(?:失败（HTTP 5\d\d）|超时|连接中断|未返回有效数据)/.test(e.message))
          return {error:e.message,conversionInterrupted:true}
        throw e
      }
      if(!content?.trim())throw Error('语雀正文转换不完整')
      let expected=snapshot(content)
      const original=p.html&&snapshot(p.html)
      if(original?.unresolved)throw Error('语雀原图地址未转换')
      // A readback of a truncated conversion can match itself perfectly.
      // Check against the original before making the only content write.
      const mismatch=original&&difference(expected,original)
      if(mismatch){
        // Some Lake Markdown importers drop checkbox marks or turn inline
        // HTML into literal text. Try the same uploaded assets in HTML,
        // but compare with the original again before issuing a single PUT.
        const alt=await call('docs/convert','POST',{from:'html',to:'lake',content:p.html}).catch(()=>null)
        const other=typeof alt?.content==='string'&&alt.content.trim()&&snapshot(alt.content)
        if(!other||difference(other,original))return {error:'语雀转换后'+mismatch+
          (expected.cards.length?'，未识别的组件 '+expected.cards.slice(0,3).join('、'):''),conversionInterrupted:true}
        content=alt.content
        expected=other
      }
      if(expected.unresolved||expected.images!==p.imageCount)throw Error('语雀转换后图片数量或地址不符')
      if(original)expected.sources=expected.sources.map((src,i)=>src||original.sources[i])
      const body='<div class="lake-content" typography="traditional">'+content+'</div>'
      // A new document is visible to the author while images upload. It
      // needs the same last-moment protection as a resumed document.
      try{await confirmUser();await ensureEmpty()}
      catch(error){
        // Only a failed read before PUT can safely retain the upload cursor.
        if(/^语雀读取(?:失败（HTTP 5\d\d）|超时|连接中断|未返回有效数据)/.test(error.message))
          return {error:error.message,conversionInterrupted:true}
        throw error
      }
      let lost
      try{
        const saved=await call('docs/'+p.id+'/content','PUT',{format:'lake',body_asl:content,body,body_html:body,draft_version:0,sync_dynamic_data:false,save_type:'auto',edit_type:'Lake'})
        if(!saved||saved.id&&String(saved.id)!==p.id)throw Error('语雀未确认正文保存')
      }catch(e){
        if(!/^语雀保存正文(?:失败（HTTP 5\d\d）|超时|连接中断|未返回有效数据)/.test(e.message))throw e
        lost=e.message
      }
      let reason
      for(const delay of [0,450,1100]){
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
        reason=await compare(expected)
        if(!reason)return {saved:true}
      }
      throw Error((lost?lost+'，':'语雀')+reason)
    }
    if(action==='verify'){
      const reason=await compare(snapshot(p.html))
      return {ok:!reason,reason}
    }
    throw Error('不支持的语雀操作')
  }catch(error){
    return {error:/^(语雀|请|未|只)/.test(error.message)?error.message:'语雀未返回有效响应，请稍后重试'}
  }
}

async function inWorkspace(work){
  return withUploadTab(dashboard,async(tab,transfers)=>{
    async function ready(){
      for(let i=0;i<90;i++){
        const page=await chrome.tabs.get(tab.id)
        // Dashboard images and help widgets can still be downloading when
        // authenticated same-origin requests are already available.
        if(!page.pendingUrl&&page.url?.startsWith('https://www.yuque.com/')){
          const path=new URL(page.url).pathname
          if(/^\/login(?:\/|$)/.test(path))throw Error(login)
          if(page.status==='complete'||i>=4&&/^\/dashboard\/?$/.test(path))break
        }
        if(i===89)throw Error('语雀页面未就绪')
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
    await ready()
    const call=async(action,params={})=>{
      // A read includes its transient retries. Save additionally converts
      // content, rechecks ownership and reads back the resulting version.
      const limit={folders:95000,create:75000,upload:80000,save:240000}[action]||50000
      const [response]=await draftScript({target:{tabId:tab.id},func:yuquePage,args:[action,params]},limit,'语雀页面未响应')
      if(!response?.result||response.result.error){
        const error=Error(response?.result?.error||'语雀页面未返回操作结果')
        if(action==='save'&&response?.result?.conversionInterrupted===true)error.conversionInterrupted=true
        throw error
      }
      return response.result
    }
    const {uid,folders,routes}=await call('folders')
    const account=await imageDigest('yuque:'+uid)
    const resume=(book,id,title,total,report)=>transfers(uid,total,report,async next=>{
      tab=next
      await ready()
      const current=await call('folders')
      if(current.uid!==uid)return current.uid
      if(!current.folders.some(item=>item.id===book))throw Error('语雀原知识库不可用，已停止续传')
      const check=await call('empty',{id,book,title})
      if(!check.empty)throw Error('语雀文档已变化，已停止续传')
      return current.uid
    })
    return work({account,uid,folders,routes,call,resume})
  })
}

export function yuqueFolders(book){
  return inWorkspace(async({account,folders,call})=>{
    if(!book)return {account,folders}
    if(!folders.some(f=>f.id===book))throw Error('语雀知识库不可用，请重新选择')
    return {account,folders:(await call('catalog',{book})).groups}
  })
}

// The document management page exposes a single-document catalog action.
// Resolve the exact slug, never a title, checkbox, batch menu or row index.
export async function addFromManagement(route,slug){
  if(location.origin!=='https://www.yuque.com'||location.pathname!=='/r/'+route+'/docs')return {error:'语雀文档管理页不可用'}
  const wait=async fn=>{
    for(let i=0;i<40;i++){
      const found=fn()
      if(found)return found
      await new Promise(resolve=>setTimeout(resolve,250))
    }
  }
  const row=await wait(()=>[...document.querySelectorAll('li a[href]')].find(a=>a.origin===location.origin&&a.pathname==='/'+route+'/'+slug)?.closest('li'))
  if(!row||!row.textContent.includes('不在目录中'))return {error:'语雀未找到待归档的原文档'}
  const toggle=[...row.querySelectorAll('i,span,div')].reverse().find(el=>el.textContent.trim()==='\ue9c9'||el.matches('[class*="more" i],.ant-dropdown-trigger'))
  if(!toggle)return {error:'未找到语雀文档操作按钮'}
  toggle.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))
  const item=()=>[...document.querySelectorAll('[role=menuitem],li')].find(el=>el.getClientRects().length&&el.textContent.trim().endsWith('添加到目录'))
  await new Promise(resolve=>setTimeout(resolve,400))
  if(!item())toggle.click()
  const add=await wait(item)
  if(!add)return {error:'语雀未提供添加到目录操作'}
  add.click()
  const dialog=await wait(()=>[...document.querySelectorAll('[role=dialog],.ant-modal')].find(el=>
    el.getClientRects().length&&el.innerText.includes('添加到目录')&&el.innerText.includes('请选择要放置的目录位置')))
  if(!dialog)return {error:'语雀未显示目录位置'}
  const confirm=await wait(()=>[...dialog.querySelectorAll('button')].find(b=>!b.disabled&&b.textContent.replace(/\s/g,'')==='确认'))
  if(!confirm)return {error:'语雀无法确认目录位置'}
  confirm.click()
  return {sent:true}
}

async function organize({routes,call},target,id){
  const {id:book,parent=''}=target
  const route=routes?.[book]
  if(!route||!/^[\w-]+\/[\w-]+$/.test(route))throw Error('语雀未返回知识库路径')
  const state=()=>call('catalog',{book,id})
  let current=await state()
  if(parent&&!current.groups.some(g=>g.id===parent))throw Error('语雀分组已变更')
  if(current.entry&&(current.entry.parent||!parent)){
    if(current.entry.parent!==parent)throw Error('语雀文档已有目录位置，已保留原位置')
    return {cataloged:true}
  }
  if(!current.entry){
    const {slug}=await call('locate',{book,id})
    await withDraftTab('https://www.yuque.com/r/'+route+'/docs',async tab=>{
      for(let i=0;i<80;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.status==='complete'&&page.url?.startsWith('https://www.yuque.com/r/'))break
        if(i===79)throw Error('语雀文档管理页尚未就绪')
        await new Promise(resolve=>setTimeout(resolve,250))
      }
      const [reply]=await draftScript({target:{tabId:tab.id},func:addFromManagement,args:[route,slug]},50000,'语雀文档管理页未响应')
      if(!reply?.result?.sent)throw Error(reply?.result?.error||'语雀目录未就绪')
      for(let i=0;i<6;i++){
        await new Promise(resolve=>setTimeout(resolve,450))
        current=await state()
        if(current.entry)return
      }
      throw Error('语雀目录暂未包含该文档')
    })
  }
  if(parent&&!current.entry.parent&&current.groups.some(g=>g.id===parent)){
    await call('group',{book,id,node:current.entry.uuid,parent})
    for(let i=0;i<4;i++){
      await new Promise(resolve=>setTimeout(resolve,400))
      current=await state()
      if(current.entry?.parent===parent)break
    }
  }
  if(current.entry?.parent!==parent)throw Error('语雀文档已保存，分组位置待核对')
  return {cataloged:true}
}

export function addYuqueEntry(target,taskId,id){
  return inWorkspace(async ctx=>{
    if(ctx.account!==target?.account||!ctx.folders.some(item=>item.id===target.id))throw Error('语雀账号或知识库已变更')
    await bindDraftAccount('yuque',taskId,ctx.uid,true)
    return organize(ctx,target,id)
  })
}

// Some private libraries return metadata with an empty body_asl. The
// document reader can still verify the exact saved version. Never fall back
// to a title search or to a different library with the same display name.
async function readPrivatePage(ctx,book,id,title,html,mediaDigest){
  const route=ctx.routes?.[book]
  if(!/^[\w-]+\/[\w-]+$/.test(route||''))return {ok:false,reason:'未找到私密知识库的阅读地址'}
  const {slug}=await ctx.call('locate',{book,id,title})
  const path='/'+route+'/'+slug
  const url='https://www.yuque.com'+path
  const inspect=async(tab,passive=false)=>{
    for(let i=0;i<60;i++){
      const page=await chrome.tabs.get(tab.id)
      if(!page.pendingUrl&&page.url===url&&page.status==='complete'){
        const [reply]=await draftScript({target:{tabId:tab.id},func:yuquePage,args:['readPage',{book,id,title,path,html,passive,mediaDigest}]},
          85000,'语雀文档预览未响应')
        if(reply?.result?.ok)return {ok:true}
        return {ok:false,reason:reply?.result?.error||reply?.result?.reason||'文档预览尚未加载'}
      }
      await new Promise(resolve=>setTimeout(resolve,350))
    }
    return {ok:false,reason:'文档预览尚未加载'}
  }
  const tabs=await chrome.tabs.query({url}).catch(()=>[])
  const reader=tabs.find(tab=>tab.url===url&&!tab.pendingUrl&&!tab.discarded&&!tab.frozen&&tab.status==='complete')
  if(reader)return inspect(reader,true)
  return withDraftTab(url,tab=>inspect(tab))
}

export function yuqueDraft(article,progress,checkpoint){
  if(article.repair&&(!article.requireDraftId||!article.receiptId||!article.uploadHash&&!article.rejectedPreview||article.verifyOnly))
    throw Error('没有可续传的语雀文档，请核对知识库')
  if(article.receiptId&&!article.verifyOnly&&!article.repair)throw Error('已有语雀文档编号，请核对知识库')
  let stalledId,mediaDigest=article.mediaDigest
  return inWorkspace(async ctx=>{
    const {account,uid,folders,call}=ctx
    const target=article.destination
    if(account!==target?.account)throw Error('语雀账号已变更，请切回原账号')
    const {id:book}=target
    if(!folders.some(item=>item.id===book))throw Error('语雀知识库不可用，请重新选择')
    await bindDraftAccount('yuque',article.taskId,uid,article.verifyOnly)
    const title=article.title.trim()
    const pending='语雀未确认保存，请核对知识库'
    let id=article.receiptId
    if(article.verifyOnly){
      const url=documentLink('yuque',id)
      let {ok,reason}=await call('verify',{book,id,title,html:article.html,...(mediaDigest?{mediaDigest}:{})})
      if(!ok&&['正文尚未读回','图片地址尚未完整读回'].includes(reason)&&ctx.routes?.[book])
        ({ok,reason}=await readPrivatePage(ctx,book,id,title,article.html,mediaDigest))
      if(!ok)throw Error(pending+'。'+reason)
      const catalog=await call('catalog',{book,id}).catch(()=>null)
      return catalog?.entry?.parent===(target.parent||'')?{url,cataloged:true}:{url}
    }
    if(target.parent&&!(await call('catalog',{book})).groups.some(g=>g.id===target.parent))throw Error('语雀分组已变更，请重新选择')
    if(!title||!article.markdown?.trim())throw Error('请先填写文档标题和正文')
    const render=articlePicturePlan('语雀',{html:article.html??'',markdown:article.markdown,images:article.images})
    const prepared=[]
    for(const [index,item] of article.images.entries()){
      progress(34+Math.floor(index*16/article.images.length),'准备语雀配图')
      const data=await imageData(item.source,{portable:true,maxBytes:8*1024*1024})
      prepared.push({...item,data,digest:await imageDigest(data)})
    }
    // Studio randomises markers on every attempt. Bind the receipt to the
    // actual image bytes and their locations, never a temporary marker.
    const hashes=new Map(prepared.map(item=>[item.marker,item.digest]))
    const normalized=render(hashes).markdown
    const hash=await imageDigest(JSON.stringify([account,book,target.parent||'',title,normalized,prepared.map(item=>item.digest)]))
    if(article.repair&&!article.rejectedPreview&&article.uploadHash!==hash)throw Error('语雀原稿、图片或保存位置已变化，已停止续传')
    try{
      if(article.repair){
        progress(51,'核对原语雀文档')
        await call('empty',{id,book,title})
        if(article.rejectedPreview)await checkpoint(id,undefined,hash)
      }else{
        progress(51,'创建语雀私密草稿')
        const created=await call('create',{title,book,uid})
        id=created.id
        await checkpoint(id,undefined,prepared.length?hash:undefined)
        if(prepared.length&&created.checkBeforeUpload)await call('empty',{id,book,title})
      }
      const url=documentLink('yuque',id)
      const cache=await uploadCache('yuque',article.taskId,uid)
      const upload=checkedArticleUploads(cache,'语雀',prepared.length)
      const transfer=ctx.resume(book,id,title,prepared.length,progress)
      const links=new Map()
      for(const [i,item] of prepared.entries()){
        progress(55+Math.floor(30*i/prepared.length),'上传第 '+(i+1)+'/'+prepared.length+' 张图片')
        const image=await upload(item.data,i+1,()=>transfer(i,()=>call('upload',{id,book,uid,data:item.data})),book+'/'+id,
          ()=>progress(55+Math.floor(30*i/prepared.length),'复用第 '+(i+1)+' 张已上传配图')).catch(e=>{
          if(e.message===login)throw e
          throw Error('第 '+(i+1)+'/'+prepared.length+' 张配图，'+e.message)
        })
        links.set(item.marker,image.url)
      }
      upload.assertFresh()
      const {html,markdown}=render(links)
      progress(88,'转换并保存语雀正文')
      // Close the write window before the first possible PUT. A lost save
      // response can only be recovered with a read, never another PUT.
      if(prepared.length){
        const sources=render.order.map(key=>{
          const url=new URL(links.get(key))
          return url.origin+url.pathname
        })
        mediaDigest=await imageDigest(JSON.stringify([id,...sources]))
        await checkpoint(id,undefined,null,{mediaDigest})
      }
      try{
        await call('save',{id,book,uid,title,html,markdown,imageCount:render.order.length})
      }catch(error){
        if(error.pageTimeout)stalledId=id
        if(prepared.length&&error.conversionInterrupted)await checkpoint(id,undefined,hash)
        if(error.message!=='语雀正文尚未读回'||!(await readPrivatePage(ctx,book,id,title,html,mediaDigest)).ok)throw error
      }
      await cache.clear()
      progress(95,'核对语雀目录')
      const entry=await organize(ctx,target,id).catch(()=>({}))
      return {url,...entry}
    }catch(e){
      if(!id&&e.message===login)throw e
      throw Error(pending+'。'+e.message)
    }
  }).catch(error=>{
    if(!stalledId)throw error
    // Close the old workspace first. Do not create, save, move or attach
    // again even if the new page cannot yet read the original contents.
    progress(94,'核对原语雀文档')
    return yuqueDraft({...article,verifyOnly:true,repair:false,receiptId:stalledId,mediaDigest},progress,checkpoint)
  })
}
