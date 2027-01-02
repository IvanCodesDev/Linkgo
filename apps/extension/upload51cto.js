/** Chrome runs this function inside the logged-in 51CTO editor document. */
export async function uploadCto(data, index, reserved=[], expectedAccount) {
  const label = '51CTO 第 ' + (index + 1) + ' 张图片'
  let stage = '读取文件'
  try {
    if (location.origin !== 'https://blog.51cto.com') return {error: '请登录 51CTO 并打开写作页'}
    const checkPage=()=>{
      if(!/^\/blogger\/publish\/?$/.test(location.pathname))throw Error('已离开 51CTO 写作页')
      const query=new URLSearchParams(location.search)
      if(query.has('did')||query.has('blog_id'))throw Error('51CTO 未打开新文章写作页')
      if(!expectedAccount)return
      const heading=document.querySelector('#title,textarea[placeholder*="标题"],input[placeholder*="标题"]')
      const owner=heading?.form?.querySelector('input[type=hidden][name=user_id],input[type=hidden][name=uid]')?.value
      if(owner!==expectedAccount)throw Error('51CTO账号已切换，请切回原账号后重试')
    }
    checkPage()
    // Reconstruct the File locally. A page CSP may prohibit fetch(data:).
    const split = data.indexOf(',')
    const mime = /^data:(image\/[\w.+-]+);base64$/i.exec(data.slice(0, split))?.[1]
    if (!mime || split < 0) return {error: label + '格式无效'}
    const encoded = data.slice(split + 1)
    let bytes
    if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(encoded)
    else {
      const raw = atob(encoded)
      bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    }
    if (!bytes.length) return {error: label + '为空'}
    const file = new File([bytes], 'linkgo-' + crypto.randomUUID() + '.' + mime.split('/')[1].split('+')[0], {type: mime})

    async function parameters(path, fields) {
      return fetch(path, {
        method: 'POST', credentials: 'same-origin', redirect:'error', headers: {'X-Requested-With': 'XMLHttpRequest'},
        body: new URLSearchParams(fields), signal: AbortSignal.timeout(20000),
      })
    }
    // A sign, upload URL or file path can appear in a failed envelope.
    // Check service fields only, never an object store's form fields.
    function failed(reply) {
      if(!reply||typeof reply!=='object'||Array.isArray(reply))return true
      const negative=[false,'false',0,'0']
      const problem=field=>field&&field!=='0'&&(typeof field!=='object'||Object.keys(field).length)
      if(reply.status===false||reply.status==='false'||/^[45]\d\d$/.test(reply.status)||
        [reply.code,reply.Code].some(code=>code!=null&&![0,'0',1,'1',200,'200',201,'201',204,'204'].includes(code)))return true
      return [reply,reply.data].some(row=>row&&typeof row==='object'&&(
        [row.error,row.errors,row.Error,row.Errors].some(problem)||negative.includes(row.success)||negative.includes(row.ok)||
        [row.statusCode,row.status_code].some(code=>code!=null&&![0,'0',200,'200',201,'201',204,'204'].includes(code))||
        [row.errorCode,row.errCode,row.errcode,row.err_code,row.error_code,row.errno,row.err_no]
          .some(code=>code!=null&&code!==0&&code!=='0')))
    }
    // The storage service can return a blank acknowledgment, a JSON receipt
    // or an S3 PostResponse. Proxies may replace any of these with a login
    // page or an error under HTTP 200, sometimes labelled as plain text.
    async function confirmsObject(response,expected){
      if(response.status===204)return true
      const type=response.headers.get('content-type')||''
      if(/html/i.test(type))return false
      const text=(await response.text()).trim()
      if(!text)return true
      if(text.startsWith('<')){
        if(/<!DOCTYPE/i.test(text))return false
        const doc=new DOMParser().parseFromString(text,'application/xml')
        const root=doc.documentElement
        if(root?.localName!=='PostResponse'||doc.getElementsByTagNameNS('*','Error').length||
          doc.getElementsByTagNameNS('*','parsererror').length)return false
        const keys=doc.getElementsByTagNameNS('*','Key')
        return keys.length===1&&keys[0].parentElement===root&&!keys[0].childElementCount&&keys[0].textContent===expected
      }
      if(!/json|xml/i.test(type)&&/^(?:ok|success)$/i.test(text))return true
      let receipt
      try{receipt=JSON.parse(text)}catch{return false}
      if(failed(receipt))return false
      return [receipt.Key,receipt.key,receipt.data?.Key,receipt.data?.key].every(key=>key==null||key===expected)
    }
    async function readParameters(response) {
      if (response.status === 401 || /login|passport/i.test(new URL(response.url || location.href).pathname)) {
        throw new Error('请重新登录 51CTO 并确认账号具备图片上传权限')
      }
      if (response.redirected||!response.ok||response.status===206||response.headers.has('content-range')||response.headers.has('retry-after')) throw new Error('HTTP ' + response.status)
      const json = await response.json().catch(() => null)
      if (failed(json)||![0, '0'].includes(json.code)||!json.data) throw new Error('平台未返回有效配置')
      return json.data
    }

    stage = '获取上传签名'
    const signed = await parameters('/getUploadSign', {upload_type: 'image'})
    if (!signed.redirected&&[404,405].includes(signed.status)&&!signed.headers.has('retry-after')&&!signed.headers.has('content-range')) {
      // Older deployments embed a sign in the editor and use the original file service.
      const scripts = Array.from(document.scripts, el => el.textContent).join('\n')
      const sign = scripts.match(/\bsign\s*=\s*['"]([^'"]+)['"]/)?.[1]
      if (!sign) throw new Error('写作页未提供可用的图片上传入口')
      stage = '上传文件'
      const form = new FormData()
      for (const [key,value] of Object.entries({sign, type:mime, size:String(file.size), id:'WU_FILE_'+index, fileid:'uploadm-'+Date.now(), name:file.name})) form.set(key,value)
      form.set('file',file)
      checkPage()
      const res = await fetch('https://upload.51cto.com/index.php?c=upload&m=upimg&orig=b', {method:'POST',body:form,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(40000)})
      const result = await res.json().catch(()=>null)
      if (res.redirected||!res.ok || res.status===206||res.headers.has('content-range')||res.headers.has('retry-after')||
        failed(result)||typeof result.data !== 'string'||!result.data.trim())throw new Error('平台未确认上传')
      const url = new URL(result.data,'https://s4.51cto.com/')
      if (!/(^|\.)51cto\.com$/i.test(url.hostname) || !/^https?:$/.test(url.protocol)) throw new Error('图片地址无效')
      url.protocol = 'https:'
      return {url:url.href}
    }

    const {sign} = await readParameters(signed)
    if (typeof sign !== 'string' || !sign) throw new Error('平台返回的签名为空')
    stage = '获取上传配置'
    checkPage()
    const config = await readParameters(await parameters('/getUploadConfig', {
      upload_type:'image', upload_sign:sign, ext:file.type, name:file.name,
    }))
    const {fields} = config
    if (!/^https:\/\//i.test(config.url) || !fields || ['key','policy','x-amz-signature'].some(key => typeof fields[key] !== 'string' || !fields[key])) {
      throw new Error('上传地址或表单字段不完整')
    }
    const key = fields.key.replaceAll('${filename}',file.name)
    if (key.split('/').some(part => part === '..' || part === '.')) throw new Error('图片路径无效')
    const path = key.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
    if (!path) throw new Error('平台未返回图片路径')
    const url='https://s2.51cto.com/'+path
    // Do not overwrite the first picture even if the second upload grant
    // points at the same object. This check must precede the multipart POST.
    if(reserved.includes(url))throw Error('图片地址重复，已停止上传')
    const form = new FormData()
    // Keep all server-issued fields (including optional temporary credentials).
    for (const [name, value] of Object.entries(fields)) form.append(name,value)
    if (!Array.from(form.keys()).some(k => k.toLowerCase() === 'content-type')) form.append('Content-Type',file.type)
    form.append('file',file)
    stage = '上传文件'
    checkPage()
    const uploaded = await fetch(config.url,{method:'POST',credentials:'omit',body:form,redirect:'error',signal:AbortSignal.timeout(45000)})
    if (!uploaded.ok||uploaded.status===206||uploaded.headers.has('content-range')||uploaded.headers.has('retry-after')) throw new Error('HTTP ' + uploaded.status)
    if(uploaded.redirected||!await confirmsObject(uploaded,key))throw Error('图片服务未确认上传')
    return {url}
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? '请求超时' : error instanceof TypeError ? '网络请求失败' : error.message
    return {error:label + '在' + stage + '时失败：' + reason}
  }
}
