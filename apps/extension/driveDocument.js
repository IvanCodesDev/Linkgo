import {checkedReceipt} from './deliveryIntegrity.mjs'
import {documentLink,checkedDocumentLink} from './documentLinks.mjs'
import {withDraftTab,draftDocumentReady,draftScript,whileVisible} from './draftTabs.js'
import {bindDraftAccount} from './uploadCache.js'

const drives={
  dingtalk:{name:'钉钉文档',home:'https://alidocs.dingtalk.com/i/desktop/my-space',folder:'我的文档'},
  tencentdocs:{name:'腾讯文档',home:'https://docs.qq.com/desktop/mydoc',folder:'个人云盘'}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Executed in an isolated world. Read the account marker locally, never
// return a nickname, directory listing, avatar URL or sign-in credentials.
export async function drivePage(platform,action,input={}){
  const ding=platform==='dingtalk'
  const feishu=platform==='feishu'
  if(feishu&&action!=='read')return {error:'飞书云文档仅支持在此核对原稿'}
  const origin=feishu?'https://my.feishu.cn':ding?'https://alidocs.dingtalk.com':'https://docs.qq.com'
  const path=ding?'/i/desktop/my-space':'/desktop/mydoc'
  if(location.origin!==origin)return {login:true}
  const all=(selector,root=document)=>Array.from(root.querySelectorAll(selector))
  const visible=el=>el.getClientRects().length>0&&!el.closest('[hidden],[aria-hidden=true]')&&getComputedStyle(el).visibility!=='hidden'
  const text=el=>(el.innerText||el.textContent||'').trim()
  const find=(re,root=document,selector='button,[role=button],[role=menuitem],li,span,div,a')=>
    all(selector,root).find(el=>el.childElementCount<=4&&visible(el)&&re.test(text(el)))
  const wait=async test=>{
    for(let i=0;i<55;i++){
      const value=test()
      if(value)return value
      await new Promise(resolve=>setTimeout(resolve,120))
    }
  }
  if(/^(?:(?:钉钉文档|腾讯文档)\s*[-·|_–—]\s*)?(?:登录|扫码登录|账号登录)(?:$|\s*[-·|_–—])/.test(document.title)||/\/(?:login|passport)(?:\/|$)/.test(location.pathname))return {login:true}
  if(/访问受限|安全验证|请完成验证|403 Forbidden/.test(document.title))return {error:'请先在文档首页完成验证'}
  // DingTalk prefixes document.title with invisible direction markers.
  const compact=s=>s.replace(/^[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/,'').replace(/\s+/g,' ').trim()
  const sameTitle=s=>[input.name,input.name+'.docx'].includes(compact(s))
  if(action==='read'){
    if(location.pathname!==input.id)return {waiting:true,stage:'原文档地址'}
    const writable='[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only],.ProseMirror,[data-slate-editor],[role=textbox][aria-multiline=true]'
    const inBody=el=>el.closest(writable+',article,[role=textbox]')
    // Importers can keep the previous document mounted during a transition.
    // Layout boxes alone include invisible mirrors and inactive panes.
    const auxiliary='aside,nav,footer,dialog,[role=comment],[role=dialog],[role=toolbar],[role=search],[role=complementary],[class*="comment-editor" i],[data-testid*="comment" i]'
    const titleFields='input[class*="title" i],input[placeholder*="标题"],[class*="file-name" i],[class*="fileName"],[class*="doc-title" i],[data-testid*="title"]'
    function readable(el){
      if(!visible(el)||el.closest('[inert]'))return false
      if(el.checkVisibility)return el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
      for(let current=el;current;current=current.parentElement){
        const style=getComputedStyle(current)
        if(style.opacity==='0'||style.display==='none'||style.contentVisibility==='hidden')return false
      }
      return true
    }
    function matchesTitle(){
      const pageTitle=feishu?document.title.replace(/\s*[-·|_–—]\s*飞书(?:云文档|文档)?$/,''):
        document.title.replace(/\s*[-·|_–—]\s*(?:腾讯文档|钉钉文档|钉钉在线文档)(?:\s*[-·|_–—].*)?$/,'')
      return sameTitle(document.title)||sameTitle(pageTitle)||all(titleFields+',h1').some(el=>
        !el.closest(auxiliary)&&!inBody(el.parentElement)&&readable(el)&&sameTitle(el.value||text(el)))
    }
    if(!matchesTitle())return {waiting:true,stage:'文档标题'}
    const body=(document.body.innerText||'').trim()
    // A tutorial may quote the platform's own access-denied messages.
    // Ignore text inside the document. Dialogs and actual error screens
    // still take priority over a title or an editor underneath the overlay.
    const denied=/文档已删除|文件不存在|申请访问权限|无权访问|无权限查看/
    if(denied.test(body)){
      const nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
      for(let node=nodes.nextNode();node;node=nodes.nextNode()){
        const el=node.parentElement
        if(el&&denied.test(node.nodeValue)&&visible(el)&&(!inBody(el)||el.closest('[role=alert],[role=dialog]')))
          return {error:'无法访问已导入的文档'}
      }
    }
    // Slow auxiliary resources can keep the tab in 'loading' long after
    // the document editor mounts. A matching tab title alone is insufficient.
    if(document.readyState==='loading'||body.length<10)return {waiting:true,stage:'文档页面'}
    const inDocument=el=>!el.closest(auxiliary+',header,'+titleFields)&&readable(el)
    const editor=all(writable+',canvas,iframe,[class*="editor" i],[class*="document-viewer"]').some(inDocument)
    if(!editor)return {waiting:true,stage:'文档编辑器'}
    // A canvas, a virtualized viewport or a title field is not a readable
    // article. Only record positive observations of the entire text. A
    // missing DOM node alone is never evidence of lost content.
    if(!input.html&&!input.probe)return {opened:true}
    const checks={}
    try{
      // Pick the editor independently of its text, in both phases. Never
      // choose an old matching copy over a different active document.
      function singleBody(){
        const roots=all(writable).filter(el=>!el.parentElement?.closest(writable)&&inDocument(el))
        return roots.length===1?roots[0]:undefined
      }
      const body=singleBody()
      if(!body)return input.probe?{opened:true,bodyLength:0,loadedImages:0}:{opened:true}
      const plain=node=>(node.innerText??node.textContent??'').replace(/[\s\u200b\ufeff]/g,'')
      const actualText=plain(body)
      const pictures=all('img',body).filter(readable)
      const loaded=img=>img.complete&&img.naturalWidth>0
      if(input.probe){
        return {opened:true,bodyLength:actualText.length,loadedImages:pictures.filter(loaded).length}
      }
      const source=document.createElement('template')
      source.innerHTML=input.html
      const root=source.content
      const raw=plain(root)
      if(!raw)return {opened:true}
      // DOCX uses explicit numbers for ordered items. Some importers move
      // them back into list markers, so compare both representations.
      const numbered=root.cloneNode(true)
      function ordinals(container,write=false){
        const values=new Map()
        for(const list of all('ol',container)){
          const items=Array.from(list.children).filter(item=>item.tagName==='LI')
          const reversed=list.hasAttribute('reversed')
          let n=reversed&&!list.hasAttribute('start')?items.length:list.start
          for(const item of items){
            if(/^-?\d+$/.test(item.getAttribute('value')?.trim()||''))n=item.value
            if(write){
              const first=item.firstChild
              const line=first?.nodeType===1&&first.matches('p,h1,h2,h3,h4,h5,h6')?first:item
              line.prepend(n+'. ')
            }else values.set(item,n)
            n+=reversed?-1:1
          }
        }
        return values
      }
      ordinals(numbered,true)
      const withNumbers=plain(numbered)
      if(actualText!==raw&&actualText!==withNumbers)return {opened:true}
      // innerText includes text behind opacity:0 and in inert subtrees.
      // Hidden markup must not fill gaps in the visible document.
      const nodes=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
      const seen=new Map([[body,true]]),ignored=new Set(),rendered=[]
      for(let part=nodes.nextNode();part;part=nodes.nextNode()){
        let parent=part.parentElement
        const value=plain(part)
        if(!value)continue
        if(!seen.has(parent)){
          while(parent!==body&&getComputedStyle(parent).display==='contents'&&!parent.matches('[hidden],[inert],[aria-hidden=true]'))parent=parent.parentElement
          seen.set(part.parentElement,readable(parent))
        }
        if(seen.get(part.parentElement))rendered.push(value)
        else ignored.add(part)
      }
      const sameStream=rendered.join('')===actualText
      if(ignored.size&&!sameStream)return {opened:true}
      checks.body='text'
      const expectedBody=raw!==withNumbers&&actualText===withNumbers?numbered:root
      // Native list markers are not part of textContent. Only compare
      // ordinals at identical positions in two complete, visible lists.
      const compareLists=expectedBody===root&&raw!==withNumbers&&!!body.querySelector('ol')&&
        !body.querySelector('ol[aria-setsize],li[aria-setsize],li[aria-posinset],ol[type],li[type]')
      const count=all('img',root).length
      const visiblePictures=new Set(pictures)
      const linkCount=all('a[data-lg-link]',expectedBody).length
      const compareLinks=linkCount>0&&linkCount<=512
      const compareHeadings=!!expectedBody.querySelector('h1,h2,h3,h4,h5,h6')
      const word=/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u
      const compareWords=word.test(raw)
      // Match offsets against the same normalized text stream. Hidden
      // copies and virtualized trees cannot prove any location.
      function positions(container,source){
        const walker=document.createTreeWalker(container,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
        const pictures=[],links=[],headings=[],chunks=[],numbers=[]
        const ord=compareLists?ordinals(container):undefined
        let offset=0,paragraph
        for(let node=walker.nextNode();node;node=walker.nextNode()){
          if(node.nodeType===3){
            if(!source&&ignored.has(node))continue
            offset+=plain(node).length
            if(compareWords&&!node.parentElement?.closest('pre,table,[role=grid],[role=table]')){
              const group=node.parentElement?.closest('p,div,li,blockquote,h1,h2,h3,h4,h5,h6,[role=heading]')
              if(group!==paragraph)chunks.push(' ')
              chunks.push(node.data)
              paragraph=group
            }
          }else if(ord?.has(node)&&numbers.length<=8192&&(source||visible(node)))numbers.push([offset,ord.get(node)])
          else if(node.tagName==='IMG'&&(source||visiblePictures.has(node)))pictures.push(offset)
          else if(compareWords&&/^(?:BR|HR|PRE|TABLE)$/.test(node.tagName))chunks.push(' ')
          else if(compareHeadings&&headings.length<=8192&&(/^H[1-6]$/.test(node.tagName)||node.getAttribute('role')==='heading')){
            const level=node.getAttribute('aria-level')||node.tagName[1]
            const length=plain(node).length
            if(length&&/^[1-6]$/.test(level)&&(source||visible(node)))headings.push([level,offset,length])
          }
          else if(compareLinks&&node.tagName==='A'&&links.length<=1024){
            const key=source?node.getAttribute('data-lg-link'):node.getAttribute('href')
            if(!key||!source&&!visible(node))continue
            const length=plain(node).length
            if(length)links.push({offset,end:offset+length,key})
          }
        }
        // Compare word boundaries separately from the whitespace-free
        // offset stream. Styled runs inside one word stay together.
        const words=chunks.join('').replace(/[\u200b\ufeff]/g,'').replace(/[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]+/gu,' ').trim()
        return {pictures,links,headings,words,numbers}
      }
      const comparable=sameStream&&(compareLists||compareWords||compareHeadings||compareLinks||count&&pictures.length===count)
      const layout=comparable&&positions(body,false)
      const sourceLayout=comparable&&positions(expectedBody,true)
      if(layout&&compareLists&&sourceLayout.numbers.length<=8192&&sourceLayout.numbers.length===layout.numbers.length&&
        sourceLayout.numbers.every(([offset],i)=>offset===layout.numbers[i][0])&&
        sourceLayout.numbers.some(([,n],i)=>n!==layout.numbers[i][1]))checks.listNumbering='changed'
      if(layout&&sourceLayout.words!==layout.words&&sourceLayout.words.replaceAll(' ','')===layout.words.replaceAll(' ','')){
        checks.wordSpacing='changed'
      }
      // Imported documents may use ARIA headings, plain paragraphs or a
      // virtualized viewport. Only compare two complete, readable outlines.
      if(layout&&sourceLayout.headings.length&&sourceLayout.headings.length<=8192&&
        sourceLayout.headings.length===layout.headings.length){
        const changed=sourceLayout.headings.findIndex((expected,i)=>expected.some((part,j)=>part!==layout.headings[i][j]))
        if(changed<0)checks.headings='match'
        else{checks.headings='changed';checks.changedHeading=changed+1}
      }
      if(count&&pictures.length===count){
        checks.images=pictures.every(loaded)?'loaded':'count'
        // A complete, readable text stream lets us compare the positions
        // of pictures even when the importer rewrites every URL. Never send
        // the text, offsets or addresses back from the editor.
        if(layout){
          const actual=layout.pictures
          if(actual.length===count){
            const expected=sourceLayout.pictures
            const index=expected.findIndex((offset,i)=>actual[i]!==offset)
            if(index>=0){checks.imagePositions='changed';checks.changedImage=index+1}
            else if(new Set(actual).size===count)checks.imagePositions='match'
            else checks.imagePositions='adjacent'
          }
        }
      }
      // DOCX importers may expose either a native table or an accessible
      // grid. Only use complete grids. Virtual windows with gaps in the
      // reported row/column coordinates cannot prove changed cells.
      const pictureCells=new Map()
      function tables(container){
        const selector='table,[role=table],[role=grid]'
        const grids=all(selector,container)
        const source=container!==body
        const includeImages=count>0&&pictures.length===count
        const index=(el,field,fallback)=>{
          const value=el.getAttribute('aria-'+field)
          return value===null?fallback:/^[1-9]\d{0,5}$/.test(value)?Number(value):-1
        }
        function contents(cell){
          const boundaries='br,p,div,li,pre,blockquote,h1,h2,h3,h4,h5,h6'
          let node=cell
          if(cell.querySelector(boundaries)){
            node=cell.cloneNode(true)
            for(const part of all(boundaries,node)){part.before(' ');part.after(' ')}
          }
          // Ignore layout whitespace but distinguish "data science" from
          // "datascience". Paragraph breaks also separate words.
          return node.textContent.replace(/[\u200b\ufeff]/g,'').replace(/\s+/g,(space,i,text)=>
            word.test(text[i-1]||'')&&word.test(text[i+space.length]||'')?' ':'')
        }
        const result=[]
        for(const grid of grids){
          const native=grid.tagName==='TABLE'
          if(!source&&!visible(grid))return
          const rows=native?Array.from(grid.rows):all('[role=row]',grid).filter(row=>row.closest(selector)===grid)
          const columns=index(grid,'colcount',0)
          if(!rows.length||index(grid,'rowcount',rows.length)!==rows.length||columns<0||
            (!native&&grid.getAttribute('role')==='grid'&&(!columns||!grid.hasAttribute('aria-rowcount'))))return
          const occupied=[],matrix=[]
          for(const [r,row] of rows.entries()){
            if(!source&&!visible(row)||index(row,'rowindex',r+1)!==r+1)return
            const cells=native?Array.from(row.cells):all('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]',row)
              .filter(el=>el.closest('[role=row]')===row&&el.closest(selector)===grid)
            const values=[]
            let col=0
            for(const cell of cells){
              if(!source&&!visible(cell))return
              while(occupied[col]>r)col++
              if(index(cell,'colindex',col+1)!==col+1||index(cell,'rowindex',r+1)!==r+1)return
              const width=native?cell.colSpan:index(cell,'colspan',1)
              const left=native?row.parentElement.rows.length-row.sectionRowIndex:rows.length-r
              const height=native?Math.min(cell.rowSpan||left,left):index(cell,'rowspan',1)
              if(width<1||height<1||height>left||(col+width)*rows.length>100000)return
              for(let i=0;i<width;i++,col++){
                if(occupied[col]>r)return
                occupied[col]=r+height
              }
              const column=col-width+1
              const photos=includeImages?all('img',cell).filter(img=>(source||visiblePictures.has(img))&&img.closest(selector)===grid):[]
              for(const img of photos)pictureCells.set(img,[result.length,r,column].join('/'))
              values.push([column,width,height,contents(cell),photos.length])
            }
            while(occupied[col]>r)col++
            if(columns&&col!==columns)return
            matrix.push(values)
          }
          result.push(matrix)
        }
        return result
      }
      // Only compare individual positions when there is a complete set
      // of DOM nodes. Missing nodes may belong to a virtualized viewport.
      const differs=(a,b)=>JSON.stringify(a)!==JSON.stringify(b)
      function firstChange(read,origin,locate){
        const expected=read(origin)
        if(!expected?.length)return
        const actual=read(body)
        if(expected.length!==actual?.length)return
        const i=expected.findIndex((value,i)=>differs(value,actual[i]))
        if(i>=0)locate(expected[i],actual[i])
        return i+1
      }
      const table=firstChange(tables,expectedBody,(before,after)=>{
        const row=before.findIndex((values,r)=>differs(values,after[r]))
        if(row<0)return
        checks.changedTableRow=row+1
        const cell=before[row].find((value,c)=>differs(value,after[row]?.[c]))
        if(cell)checks.changedTableColumn=cell[0]
      })
      if(table===0)checks.tables='cells'
      else if(table){
        checks.tables='changed'
        checks.changedTable=table
        // Identical text offsets can belong to adjacent empty cells.
        if(checks.imagePositions&&pictureCells.size){
          const index=all('img',expectedBody).findIndex((img,i)=>pictureCells.get(img)!==pictureCells.get(pictures[i]))
          if(index>=0){
            checks.imagePositions='changed'
            checks.changedImage=Math.min(index+1,checks.changedImage||Infinity)
          }
        }
      }
      const code=firstChange(node=>all('pre',node).map(el=>{
        let block=el
        if(el.querySelector('br')){
          block=el.cloneNode(true)
          for(const br of all('br',block))br.replaceWith('\n')
        }
        // The DOCX writer expands tabs to four spaces.
        return block.textContent.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').replace(/\n$/,'')
      }),root,(before,after)=>{
        let line=1
        for(let i=0;i<before.length&&before[i]===after[i];i++)if(before[i]==='\n')line++
        checks.changedCodeLine=line
      })
      if(code===0)checks.code='text'
      else if(code){checks.code='changed';checks.changedCode=code}

      // Some importers split a styled hyperlink into several links, or
      // create automatic links around other text. Only compare a fully
      // covered, unambiguous range. Never visit the destination.
      async function compareDestinations(expected,actual){
        if(expected.length!==linkCount||actual.length>1024)return
        const targets=new Map()
        const encoder=new TextEncoder()
        let cursor=0,matched=0
        for(const [index,link] of expected.entries()){
          if(!/^[0-9a-f]{64}$/.test(link.key))return
          while(actual[cursor]?.end<=link.offset)cursor++
          let position=link.offset
          let address
          while(position<link.end){
            const part=actual[cursor]
            if(!part||part.offset!==position||part.end>link.end)break
            if(!/^(?:https?:\/\/|mailto:|tel:)/i.test(part.key))break
            const url=new URL(part.key)
            if(url.username||url.password||address&&url.href!==address)break
            address=url.href
            position=part.end
            cursor++
          }
          if(position!==link.end)continue
          if(!targets.has(address)){
            const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(address))
            targets.set(address,Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''))
          }
          if(targets.get(address)!==link.key)return {links:'changed',changedLink:index+1}
          matched++
        }
        if(matched===linkCount)return {links:'match'}
      }
      if(compareLinks&&layout){
        // Hashing a destination yields to the page. Discard stale evidence
        // if the document changed before that comparison completed.
        let changed=false
        const observer=new MutationObserver(()=>{changed=true})
        observer.observe(body,{subtree:true,childList:true,characterData:true,attributes:true,
          attributeFilter:['href','src','srcset','inert','hidden','aria-hidden']})
        try{
          Object.assign(checks,await compareDestinations(sourceLayout.links,layout.links))
          if(location.pathname!==input.id||!matchesTitle())return {waiting:true,stage:'原文档地址和标题'}
          if(changed||observer.takeRecords().length||singleBody()!==body)return {opened:true}
        }finally{observer.disconnect()}
      }
    }catch{ return {opened:true} } // Incomplete checks cannot confirm a same-title candidate.
    return {opened:true,checks}
  }
  if(location.pathname!==path||location.search||location.hash)return {waiting:true}
  const upload=find(/^上传$/,document,'button,[role=button]')
  const home=ding?find(/^我的文档$/):all('a[href]').find(el=>visible(el)&&el.href===origin+path&&text(el)==='云盘')
  if(!upload||!home)return find(/^(?:扫码登录|登录|登录腾讯文档|立即登录|登录钉钉)$/)?{login:true}:{waiting:true}
  const displayName=()=>{
    const head=(document.body.innerText||'').split('\n').map(s=>s.trim()).filter(Boolean).slice(0,35)
    const marker=ding?head.indexOf('钉钉文档'):head.findIndex(s=>/^(微信|QQ|企业微信|手机号|腾讯会议)登录$/.test(s))
    // On Tencent the first line may be the account itself. Test for the
    // marker before offsetting, so a missing DingTalk header stays unknown.
    const name=marker>=0&&head[marker+(ding?1:-1)]
    return name&&name.length<=80&&!/^(?:新建|上传|登录|我的文档|个人空间|会员中心|头像|个人云盘|设置|腾讯文档|钉钉文档)$/.test(name)?name:''
  }
  const identity=async()=>{
    // Avatar URLs change as sign-in finishes. In particular, Recent adds
    // owner labels and more avatars after the first upload. Only consider
    // the current user's header, never a file owner in the results.
    const outsideRows=el=>visible(el)&&!el.closest('li[role=listitem],tr,[role=row],[data-file-id],[class*="list-item"]')&&
      (!el.closest('main,[role=main]')||!!el.closest('header,nav,[role=banner]'))
    const avatar=all('img[alt="头像"],[class*="avatar" i] img,img[class*="avatar" i],[class*="avatar" i][style*="background"]').find(outsideRows)
    const nick=all('[class*="user-name" i],[class*="userName"],[class*="nick" i],[class*="account-name" i]').find(el=>outsideRows(el)&&text(el)&&text(el).length<80)
    // A filename can itself be “微信登录”. Prefer the named account
    // control to the text-only fallback when the page exposes both.
    const name=nick?text(nick):displayName()
    const css=avatar?.style.backgroundImage||''
    const src=avatar?.getAttribute('src')||css.match(/^url\(\s*(['"]?)(.*?)\1\s*\)$/i)?.[2]||''
    const base=src.replace(/[?#].*$/,'')
    const fingerprint=async who=>{
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(platform+':'+who))
      return Array.from(new Uint8Array(hash),c=>c.toString(16).padStart(2,'0')).join('')
    }
    if(!name)return
    const stable=base.length<1024&&!/default|placeholder|^data:|^blob:/i.test(base)?base:''
    return fingerprint(stable?name+'\n'+stable:name)
  }
  if(action==='ready'){
    const account=await identity()
    return account?{account}:{waiting:true,stage:'个人账号标识'}
  }
  // Restrict matching to visible, exact file labels in the personal root.
  // Never click a generic confirmation, a replace button or a shared folder.
  const match=()=>{
    const matches=all('a[href],span,div,td,[title],[aria-label]').filter(el=>
      (sameTitle(el.title||'')||sameTitle(el.getAttribute('aria-label')||'')||el.childElementCount<=3&&sameTitle(el.textContent||''))&&
      visible(el)&&!el.closest('[role=dialog],[role=alert],[role=status],[class*="toast" i],[class*="upload" i],[role=menuitem]'))
    // File name, tooltip and owner can be separate descendants of one
    // interactive row. Count the row once, ignore other filename mentions.
    const rows=new Set(matches.map(el=>el.closest(ding?
      '[role=button],button,a[href],tr,[role=row],[role=listitem],li,[data-file-id],[class*="list-item"]':
      'a[href],tr,[role=row],[role=listitem],li,[data-file-id],[class*="list-item"]')).filter(Boolean))
    const unique=[...rows].filter(row=>![...rows].some(other=>row!==other&&row.contains(other)))
    return {item:unique[0],ambiguous:unique.length>1,mentioned:!!matches.length}
  }
  if(action==='find'){
    const conflict=find(/^(?:覆盖|替换现有文件|保留两者|文件已存在|上传失败|导入失败)$/)
    if(conflict)return {error:'平台提示文件冲突或导入失败'}
    if(!input.account||input.account!==await identity())return {error:'文档账号已变化，请切回原账号'}
    const {item,ambiguous,mentioned}=match()
    if(ambiguous)return {error:'个人目录中有多条同名记录，请手动核对'}
    if(!item)return {waiting:true,mentioned}
    const link=item.closest('a[href]')||item.querySelector('a[href]')
    if(link){
      if(!ding){
        const row=link.closest('li,[role=listitem],[role=row],tr')
        const mine=row&&all('span,div,td',row).some(el=>visible(el)&&!el.closest('a')&&text(el)==='我')
        if(!mine)return {waiting:true,mentioned:true}
      }
      return {url:link.href,mentioned:true}
    }
    return {found:true,mentioned:true}
  }
  if(action!=='import'||!input.name||!input.word)return {error:'文档导入参数无效'}
  if(!input.account||input.account!==await identity())return {error:'文档账号已变化，请重新选择保存位置'}
  if(match().mentioned)return {error:'个人目录已有同名文档，请更换标题后再分发'}
  const encoded=input.word
  let bytes
  if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
  else{
    const raw=atob(encoded)
    bytes=new Uint8Array(raw.length)
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
  }
  if(bytes[0]!==80||bytes[1]!==75)return {error:'文档文件不完整'}
  const transfer=new DataTransfer()
  transfer.items.add(new File([bytes],input.name+'.docx',{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}))
  // Capture the file control invoked by this specific import command. Do
  // not select the first input on the page (avatars, folders, etc.).
  let picker,armed=false,ambiguous=false
  const selectFile=button=>{armed=true;button.click()}
  const capture=event=>{
    const el=event.target
    if(event.isTrusted||!el?.matches?.('input[type=file]'))return
    // The upload menu can itself activate a different file control.
    // Only accept the one opened by the personal import command.
    event.preventDefault()
    if(!armed||el.disabled||el.webkitdirectory||el.hasAttribute('webkitdirectory'))return
    if(el.accept&&!el.accept.split(',').some(value=>/^(?:\.docx|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|\*\/\*)$/i.test(value.trim())))return
    if(picker&&picker!==el)ambiguous=true
    else picker=el
  }
  document.addEventListener('click',capture,true)
  try{
    upload.click()
    const panel=await wait(()=>ding?find(/^导入为在线文档$/):find(/^选择文件$/))
    if(!panel)return {error:'未找到个人目录的文件导入入口'}
    const personal=(afterPick=false)=>{
      const normalize=s=>s.replace(/[\s\u200b-\u200f\ufeff]+/g,'').replace(/：/g,':')
      const where=normalize(document.body.innerText||'')
      const name=normalize(displayName())
      if(ding&&!name)return false
      const root=ding?'上传至:'+name+'/我的文档':'保存至:腾讯文档/云盘'
      const label=ding?'上传至:':'保存至:'
      const paths=where.split(label).slice(1)
      // The chooser may disappear when it dispatches a file input click.
      // Any remaining breadcrumb must still agree with the personal root.
      // A second panel or a late switch to a team folder cancels this upload.
      if(!paths.length)return afterPick
      const suffix=root.slice(label.length)
      if(!paths.every(path=>path.startsWith(suffix)&&!/^[\/\\>›»＞／→]/.test(path.slice(suffix.length))))return false
      // Do not use a page-wide prefix match for “云盘备份” or “我的文档2”.
      // Read the smallest visible breadcrumb including both label and path.
      // Nested spans may split the path across several text nodes.
      const candidates=all('div,span,p,li,label,dd,section,header,nav,td').filter(el=>{
        const value=el.textContent||''
        if(value.length>512||!value.includes(label.slice(0,-1)))return false
        const path=normalize(text(el))
        return path.startsWith(label)&&path.length>label.length&&visible(el)
      })
      const lines=candidates.filter(el=>!candidates.some(other=>el!==other&&el.contains(other)))
      return lines.length===paths.length&&lines.every(el=>normalize(text(el))===root)
    }
    if(!await wait(personal))
      return {error:'无法确认上传位置为个人目录，已停止'}
    if(ding){
      // rc-menu opens the import submenu on mouseenter, or ArrowRight
      // for keyboard users. The popup is portaled outside the upload menu.
      const title=all('[role=menuitem],[aria-controls*="import-submenu"]').find(el=>
        visible(el)&&text(el)==='导入为在线文档')||panel
      const local=()=>picker||all('[id*="import-submenu"] [role=menuitem],[role=menuitem],button,li').find(el=>
        visible(el)&&/^(?:从本地文件|本地文件|导入本地文件|选择本地文件|选择文件|从本地导入|上传本地文件)$/.test(text(el)))
      const hover=el=>{
        const box=el.getBoundingClientRect()
        const opts={view:window,clientX:box.left+box.width/2,clientY:box.top+box.height/2,relatedTarget:upload}
        el.dispatchEvent(new PointerEvent('pointerover',{...opts,bubbles:true,pointerType:'mouse'}))
        el.dispatchEvent(new MouseEvent('mouseover',{...opts,bubbles:true}))
        el.dispatchEvent(new MouseEvent('mouseenter',opts))
        el.dispatchEvent(new MouseEvent('mousemove',{...opts,bubbles:true}))
      }
      const parent=title.closest('li')
      if(parent&&parent!==title)hover(parent)
      hover(title)
      let attempts=0
      const button=await wait(()=>{
        const item=local()
        if(item)return item
        if(++attempts===5&&title.isConnected&&visible(title)){
          title.focus({preventScroll:true})
          title.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',keyCode:39,bubbles:true,cancelable:true}))
        }
        if(attempts===10&&title.isConnected&&visible(title)&&title.getAttribute('aria-expanded')!=='true')selectFile(title)
      })
      if(!button)return {error:title.getAttribute('aria-expanded')==='true'?'钉钉文档导入菜单没有本地文件选项':'钉钉文档未展开在线导入菜单'}
      if(!picker){
        if(!personal())return {error:'保存位置已变化，请检查文档目录'}
        selectFile(button)
      }
    }else selectFile(panel)
    const field=await wait(()=>picker)
    if(!field)return {error:'未找到文档文件选择框'}
    if(await identity()!==input.account||location.pathname!==path||location.search||location.hash||!personal(true))return {error:'上传位置或账号已变化，请重新确认'}
    if(match().mentioned)return {error:'个人目录已有同名文档，请更换标题后再分发'}
    armed=false
    if(ambiguous||field.disabled||field.files?.length)return {error:'文件选择框已变化，已停止导入'}
    field.files=transfer.files
    field.dispatchEvent(new Event('change',{bubbles:true}))
    return {sent:true}
  }finally{document.removeEventListener('click',capture,true)}
}

async function call(tab,platform,action,input){
  const name=platform==='feishu'?'飞书':drives[platform].name
  // The importer waits for several menu transitions. Losing the reply
  // after the file picker is armed cannot prove that nothing was sent.
  const [frame]=await draftScript({target:{tabId:tab.id},func:drivePage,args:[platform,action,input||{}]},
    action==='import'?55000:action==='read'?25000:8000,name+'页面未响应')
  const result=frame?.result
  if(result?.login)throw Object.assign(Error('请登录'+name+(action==='read'?'后继续核对':'后继续分发')),{notSent:true})
  if(result?.error)throw Object.assign(Error(result.error),{notSent:true})
  if(!result)throw Error('未收到文档页面响应')
  return result
}

async function ready(tab,platform,account){
  const {home,name}=drives[platform]
  const origin=new URL(home).origin
  let stage='个人文档目录'
  async function settle(visible){
    let previous,stable=0
    for(let i=0;i<52;i++){
      await delay(350)
      const current=await chrome.tabs.get(tab.id)
      if(!current.pendingUrl&&current.status==='complete'&&!current.url?.startsWith(origin+'/'))throw Error('请登录'+name+'后继续分发')
      if(!await draftDocumentReady(tab.id,current,origin)){
        stable=0
        continue
      }
      const result=await call(tab,platform,'ready')
      if(result.stage)stage=result.stage
      // DingTalk can expose a placeholder avatar until the first paint.
      // Don't bind a destination to that transient account or rebind it
      // after upload. Confirm the fully mounted header before any transfer.
      if(platform==='dingtalk'&&!visible&&result.account)return whileVisible(tab,()=>settle(true))
      stable=result.account&&previous===result.account?stable+1:1
      previous=result.account
      if(stable>=4&&result.account&&(!account||account===result.account||i>=10))return result.account
    }
    throw Error(name+'未识别'+stage+'，请打开个人主页后刷新')
  }
  return settle(false)
}

// Detect a title collision before preparing a large upload. A manual lookup
// can open a verified *candidate* in the current account. It never changes
// the account binding or turns a title match into a delivery receipt.
export function driveFolders(platform,title,lookup=false){
  const {home,folder}=drives[platform]
  const name=typeof title==='string'&&title.length<=512?driveFilename(title):''
  if(lookup&&(!name||name.length>150))return Promise.reject(Error('请提供有效的文档标题'))
  return withDraftTab(home,async tab=>{
    const account=await ready(tab,platform)
    const result={account,folders:[{id:'personal-drive',name:folder}]}
    if(lookup){
      const id=await locate(tab,platform,name,true,account)
      return {...result,duplicate:true,existingUrl:(await reopen(platform,name,id)).url}
    }
    if(name){
      if(await hasExisting(tab,platform,name,account))result.duplicate=true
    }
    return result
  })
}

function route(platform,value){
  try{
    const url=new URL(value)
    if(!url.username&&!url.password&&url.origin===new URL(drives[platform].home).origin&&documentLink(platform,url.pathname))return url.pathname
  }catch{/* Ignore home, folder, login and external URLs. */}
}

export function driveFilename(title){
  return title.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/\s+/g,' ').replace(/[. ]+$/,'')
}

// The personal drive uses a button rather than a link for each document.
// In the helper tab capture only this document navigation. No sharing
// command or clipboard access. The caller validates the canonical path.
export async function dingDocumentAddress(name){
  if(location.href!=='https://alidocs.dingtalk.com/i/desktop/my-space')return {}
  const rows=new Map()
  for(const label of document.querySelectorAll('[title],[aria-label],span,div')){
    if(![label.title,label.getAttribute('aria-label'),label.childElementCount<=3&&label.textContent?.trim()]
      .some(v=>v===name||v===name+'.docx'))continue
    const row=label.closest('[role=button],button')||label.closest('tr,[role=row],[role=listitem],li,[data-file-id],[class*="list-item"]')
    if(row?.getClientRects().length&&!row.closest('[role=dialog],[role=alert],[role=status],[class*="toast" i],[class*="upload" i],[hidden],[aria-hidden=true]'))
      rows.set(row,label)
  }
  if(rows.size!==1)return {ambiguous:rows.size>1}
  const [[row,target]]=rows
  const open=window.open
  let url
  const remember=value=>{
    if(!value)return
    const target=new URL(value,location.origin)
    if(target.origin===location.origin&&target.pathname.startsWith('/i/nodes/'))url=target.origin+target.pathname
  }
  const navigation=event=>{
    const link=event.target.closest?.('a[href]')
    if(link){event.preventDefault();remember(link.href)}
  }
  try{
    window.open=value=>{remember(value);return null}
    document.addEventListener('click',navigation,true)
    // The row's blank area only selects it. The actual filename opens it.
    const label=target.closest('[title],[aria-label]')||target
    const entry=row.contains(label)?label:target
    const box=entry.getBoundingClientRect()
    const opts={view:window,bubbles:true,cancelable:true,clientX:box.left+box.width/2,clientY:box.top+box.height/2,button:0,detail:1}
    for(const type of ['mousedown','mouseup','click'])entry.dispatchEvent(new MouseEvent(type,opts))
    // A newly imported row can finish resolving the document type after
    // the click. Keep this restricted to the dedicated helper tab.
    for(let i=0;i<16&&!url;i++)await new Promise(resolve=>setTimeout(resolve,125))
  }finally{window.open=open;document.removeEventListener('click',navigation,true)}
  return {url,clicked:true}
}

async function matchDocument(tab,platform,name,account,open){
  const row=await call(tab,platform,'find',{name,account})
  if(!row.found||!open||platform!=='dingtalk')return row
  const [frame]=await whileVisible(tab,()=>draftScript({target:{tabId:tab.id},world:'MAIN',func:dingDocumentAddress,args:[name]},
    10000,'钉钉文档目录未响应'))
  if(frame?.result?.ambiguous)throw Error('个人目录中有多条同名记录，请手动核对')
  return frame?.result||{}
}

// The header normally hydrates before the rows. A single empty read on
// DingTalk can miss an existing file even after the account is stable.
async function hasExisting(tab,platform,name,account){
  const exists=async()=>!!(await matchDocument(tab,platform,name,account,false)).mentioned
  if(await exists())return true
  const checkRows=async()=>{
    for(let i=0;i<8;i++){
      await delay(500)
      if(await exists())return true
    }
    return false
  }
  // A hidden DingTalk page can render the header without painting any
  // rows. Let its virtual list mount in the same window as the upload.
  return platform==='dingtalk'?whileVisible(tab,checkRows):checkRows()
}

async function locate(tab,platform,name,readOnly,account){
  const {home}=drives[platform]
  let clicked=false
  for(let i=0;i<(readOnly?25:100);i++){
    await delay(500)
    const tabs=await chrome.tabs.query({url:new URL(home).origin+'/*'})
    const found=tabs.filter(t=>t.id===tab.id||t.openerTabId===tab.id).map(t=>route(platform,t.url)).filter(Boolean)
    if(found.length===1)return found[0]
    if(found.length>1)throw Error('打开了多份文档，请在个人目录核对')
    const result=clicked?{}:await matchDocument(tab,platform,name,account,i>=4)
    if(result.url&&route(platform,result.url))return route(platform,result.url)
    if(result.clicked)clicked=true
    // The upload progress dialog can show a filename long before Recent
    // has an editor URL. Read a fresh drive tab without refreshing the
    // uploader or selecting the same file a second time.
    if(!readOnly&&[12,38,72].includes(i)){
      const found=await withDraftTab(home,async other=>{
        if(await ready(other,platform,account)!==account)throw Error('文档账号已变化，请切回原账号')
        const row=await matchDocument(other,platform,name,account,true)
        return route(platform,row.url)
      })
      if(found)return found
    }
  }
  throw Error(clicked?'未读取到文档编辑地址':'未在个人目录找到同名文档')
}

async function reopen(platform,name,id,html,hint){
  const url=platform==='feishu'?checkedDocumentLink(platform,'https://my.feishu.cn'+id):documentLink(platform,id)
  return withDraftTab(url,async tab=>{
    const origin=new URL(url).origin
    let stage='文档页面',previousLength,probes=0,lastProgress=0,longest=0,mostImages=0
    async function loaded(attempts){
      for(let i=0;i<attempts;i++){
        await delay(450)
        const current=await chrome.tabs.get(tab.id)
        if(current.status==='complete'&&!current.pendingUrl&&!current.url?.startsWith(origin+'/'))
          throw Error('请登录'+(platform==='feishu'?'飞书':drives[platform].name)+'后继续核对')
        if(!await draftDocumentReady(tab.id,current,origin))continue
        // Poll with just the file identity. Ship the article once, when
        // the exposed text has stopped growing. Never replay the import.
        const result=await call(tab,platform,'read',{name,id,...(html?{probe:true}:{})})
        if(result.opened){
          if(!html||result.bodyLength===undefined)return result
          // A partial viewport can stall at one length for several polls.
          // Give text and images time to catch up, without ever using these
          // counters for proof or repeatedly transmitting the article.
          const complete=result.bodyLength>=(hint?.characters||0)&&(result.loadedImages||0)>=(hint?.pictures||0)
          const stable=result.bodyLength>0&&previousLength===result.bodyLength
          previousLength=result.bodyLength
          probes++
          // Allow slow documents to finish as long as useful content
          // is still arriving. An empty canvas or a stationary viewport
          // gets the original six polls. Cap even an oscillating editor.
          if(result.bodyLength>longest||(result.loadedImages||0)>mostImages){
            longest=Math.max(longest,result.bodyLength)
            mostImages=Math.max(mostImages,result.loadedImages||0)
            lastProgress=probes
          }
          if(probes<18&&probes-lastProgress<6&&(!complete||!stable)){
            if(i+1===attempts)attempts++
            continue
          }
          if(!result.bodyLength)return {opened:true}
          const compared=await call(tab,platform,'read',{name,id,html})
          if(compared.opened)return compared
          if(compared.stage)stage=compared.stage
          previousLength=undefined
        }else{
          previousLength=undefined
          if(result.stage)stage=result.stage
        }
      }
      return false
    }
    // Some online editors mount their canvas only when the tab is visible.
    // Give the existing document a chance to paint, without rerunning import.
    const read=await loaded(8)||await whileVisible(tab,()=>loaded(24))||await loaded(28)
    if(read)return {url,checks:read.checks}
    throw Error('重开后未读到'+stage)
  })
}

function matchCandidate(message,checks){
  if(checks?.body!=='text')throw Error('只找到同名文档，未能核对正文')
  if(Object.values(checks).includes('changed'))throw Error('同名文档内容已变化，请核对原稿')
  if((message.driveHint?.pictures>0||/<img[\s/>]/i.test(message.html))&&
    (checks.images!=='loaded'||!['match','adjacent'].includes(checks.imagePositions)))
    throw Error('同名文档的配图未完整读回，请核对原稿')
}

// Personal Feishu imports DOCX through its own picker. Share only the
// read-only comparison, never the other drives' upload commands.
export async function readPersonalFeishu(article,url,requireBody){
  const checked=checkedDocumentLink('feishu',url)
  if(!checked.startsWith('https://my.feishu.cn/docx/'))throw Error('飞书个人文档地址不符')
  if(article.integrityVersion!==1)return {url:checked}
  if(!article.html?.trim())throw Error('缺少原稿正文，无法核对同名文档')
  const {checks}=await reopen('feishu',article.title.trim(),new URL(checked).pathname,article.html,article.driveHint)
  if(requireBody)matchCandidate(article,checks)
  return checkedReceipt(article,{url:checked},{title:'match',...checks})
}

export async function driveDocument(message,report,checkpoint){
  const {platform,destination,title,verifyOnly,receiptId,word,taskId}=message
  const drive=drives[platform]
  const name=driveFilename(title)
  if(!name||name.length>150)throw Error('请使用 1 至 150 个字符的文档标题')
  if(destination?.id!=='personal-drive'||!destination.account)throw Error('请重新确认个人保存位置')
  if(!verifyOnly&&(!word||receiptId))throw Error('缺少可导入的图文文件')
  // After a lost upload response, directory search supplies a candidate
  // only. Do not pin it as the permanent receipt until we have compared
  // the text. Previously recorded IDs remain usable in canvas-only views.
  // A missing size hint, including an old worker or image-only article,
  // cannot turn a title-only search into a verified receipt.
  const candidate=verifyOnly&&!receiptId
  let submitted=false
  try{
    if(candidate&&(message.integrityVersion!==1||!message.html?.trim()))
      throw Error('缺少原稿正文，无法核对同名文档')
    const id=await withDraftTab(drive.home,async tab=>{
      report(35,'确认'+drive.folder)
      const account=await ready(tab,platform,destination.account)
      if(account!==destination.account)
        throw Error('未能匹配原文档账号，请检查登录状态或查找同名文档')
      await bindDraftAccount(platform,taskId,account,verifyOnly)
      if(receiptId)return receiptId
      if(!verifyOnly){
        if(await hasExisting(tab,platform,name,account))throw Error('个人目录已有同名文档，请更换标题后再分发')
        report(48,'导入图文文档')
        submitted=true
        // rc-menu waits for a visible animation frame before exposing
        // “从本地文件”. Never retry an upload to get that frame.
        const upload=()=>call(tab,platform,'import',{account,name,word})
        const result=await (platform==='dingtalk'?whileVisible(tab,upload):upload()).catch(error=>{
          if(error.notSent)submitted=false
          throw error
        })
        if(!result.sent){submitted=false;throw Error('文档未提交，请确认个人目录')}
      }
      report(70,'查找导入的文档')
      const found=await locate(tab,platform,name,verifyOnly,account)
      if(!candidate)await checkpoint(found)
      return found
    })
    report(90,'重开核对文档标题')
    const {url,checks}=await reopen(platform,name,id,message.integrityVersion===1?message.html:undefined,message.driveHint)
    if(candidate){
      matchCandidate(message,checks)
      await checkpoint(id)
    }
    return checkedReceipt(message,{url},{title:'match',...checks})
  }catch(error){
    if(!submitted&&!verifyOnly)throw error
    throw Object.assign(Error(drive.name+'未确认保存，请核对'+drive.folder+'。'+error.message),{needsCheck:true})
  }
}
