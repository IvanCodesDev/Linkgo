// Runs in the official writing page. The session and form token stay on 51CTO.
export async function saveCtoDraft(mode, title, markdown, excerpt, expectedAccount) {
  const list=mode==='listReady'
  const path=list?/^\/creative-center\/draft\/?$/:/^\/blogger\/publish\/?$/
  if (location.origin !== 'https://blog.51cto.com' || !path.test(location.pathname)) {
    return {error:'51CTO 未打开新文章写作页'}
  }
  const resume=mode==='resumeReady'
  if(resume||list){
    const nav=performance.getEntriesByType('navigation')[0]
    if(!nav || !['navigate','reload'].includes(nav.type) || !(nav.responseStatus>=200&&nav.responseStatus<300) ||
      !(nav.transferSize>0) || document.visibilityState!=='visible' ||
      new URL(location.href).searchParams.has('did') || new URL(location.href).searchParams.has('blog_id'))return {}
    if(/^Security Verification$/i.test(document.title||''))return {}
    if(list)return {loadedAt:performance.timeOrigin}
  }
  // A completed navigation can precede mounting the editor controls.
  const selector='#title,textarea[placeholder*="标题"],input[placeholder*="标题"]'
  if(resume){
    for(let attempt=0;attempt<32;attempt++){
      if(document.querySelector(selector)&&document.querySelector('meta[name="csrf-token"]')?.content)break
      if(document.querySelector('input[type="password"],#login-form'))break
      await new Promise(resolve=>setTimeout(resolve,250))
    }
  }
  const heading = document.querySelector(selector)
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content
  if (!heading || !csrf) {
    if (document.querySelector('input[type="password"],#login-form')) return {error:'请登录 51CTO 后继续分发'}
    if(mode==='ready'&&document.readyState==='loading')return {loading:true}
    return {error:'51CTO 写作表单未就绪，本次正文尚未提交'}
  }
  if (heading.maxLength > 0 && title.length > heading.maxLength) return {error:'标题超过 51CTO 长度限制'}
  if (resume) return {loadedAt:performance.timeOrigin}
  const account=heading.form?.querySelector('input[type=hidden][name=user_id],input[type=hidden][name=uid]')?.value
  if (mode === 'ready') {
    return /^[1-9]\d*$/.test(account||'')?{ready:true,account}:{ready:true}
  }
  if(expectedAccount&&expectedAccount!==account)return {error:'51CTO账号已切换，请切回原账号后重试'}
  if (mode !== 'save' || !title.trim() || !markdown.trim()) return {error:'51CTO 草稿需要标题和正文'}
  // Empty identifiers request a new, unpublished Markdown draft. Never reuse
  // an identifier from a previously restored form or touch its editable fields.
  const body = new URLSearchParams({
    title, content:markdown, abstract:excerpt || '', is_old:'0', copy_code:'1', blog_type:'1',
    pid:'', cate_id:'', custom_id:'0', tag:'', banner_type:'0', is_hide:'0', top_time:'0',
    is_comment:'0', blog_id:'', did:'', work_id:'', class_id:'', subjectId:'',
    import_type:'-1', invite_code:'', raffle:'', orig:'', _csrf:csrf,
  })
  const uncertain = '51CTO 保存回执不完整，尚未确认保存，请核对平台草稿箱'
  try {
    const response = await fetch('/blogger/draft', {
      method:'POST', credentials:'same-origin', redirect:'manual', body,
      headers:{Accept:'application/json', 'X-Requested-With':'XMLHttpRequest'},
      signal:AbortSignal.timeout(30000),
    })
    if (response.status === 401) return {error:'请登录 51CTO 后继续分发'}
    if ([403, 451, 567].includes(response.status)) return {error:'51CTO 拒绝保存草稿（HTTP '+response.status+'）'}
    if (!response.ok||response.status===206||response.headers.has('content-range')||response.headers.has('retry-after')) return {error:uncertain}
    const result = JSON.parse(await response.text(),(key,value,context)=>
      key==='did'&&typeof value==='number'&&!Number.isSafeInteger(value)?context?.source:value)
    const id = result?.data?.did
    if(result?.success===false||result?.error||result?.data?.success===false)return {error:uncertain}
    if (result?.status !== 1 && result?.status !== '1') {
      if(id)return {error:uncertain}
      const reason = result?.msg || result?.message
      return typeof reason === 'string' && reason.trim()
        ? {error:'51CTO 拒绝保存草稿：'+reason.trim().slice(0,160)} : {error:uncertain}
    }
    // The service can acknowledge a save without returning did. Older
    // browsers may also lose precision on a numeric ID. Never construct
    // a link from a rounded number. Allow only the read-only lookup.
    if (id==null||id===''||typeof id==='number'&&Number.isInteger(id)&&id>Number.MAX_SAFE_INTEGER)
      return {error:uncertain,lostReply:true}
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^[1-9]\d{0,24}$/.test(String(id))) return {error:uncertain}
    return {url:location.origin + '/blogger/draft/' + id}
  } catch {
    return {error:uncertain,lostReply:true}
  }
}
