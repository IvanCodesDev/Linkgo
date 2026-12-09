/** Chrome runs this function inside the logged-in 51CTO editor document. */
export async function uploadCto(data, index) {
  const label = '51CTO 第 ' + (index + 1) + ' 张图片'
  let stage = '读取文件'
  try {
    if (location.origin !== 'https://blog.51cto.com') return {error: '请登录 51CTO 并打开写作页'}
    // Reconstruct the File locally. A page CSP may prohibit fetch(data:).
    const split = data.indexOf(',')
    const mime = /^data:(image\/[\w.+-]+);base64$/i.exec(data.slice(0, split))?.[1]
    if (!mime || split < 0) return {error: label + '格式无效'}
    const bytes = Uint8Array.from(atob(data.slice(split + 1)), char => char.charCodeAt(0))
    if (!bytes.length) return {error: label + '为空'}
    const file = new File([bytes], 'linkgo-' + crypto.randomUUID() + '.' + mime.split('/')[1].split('+')[0], {type: mime})

    async function parameters(path, fields) {
      return fetch(path, {
        method: 'POST', credentials: 'same-origin', headers: {'X-Requested-With': 'XMLHttpRequest'},
        body: new URLSearchParams(fields), signal: AbortSignal.timeout(20000),
      })
    }
    async function readParameters(response) {
      if (response.status === 401 || /login|passport/i.test(new URL(response.url || location.href).pathname)) {
        throw new Error('请重新登录 51CTO 并确认账号具备图片上传权限')
      }
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const json = await response.json().catch(() => null)
      if (!json || ![0, '0'].includes(json.code) || !json.data) throw new Error('平台未返回有效配置')
      return json.data
    }

    stage = '获取上传签名'
    const signed = await parameters('/getUploadSign', {upload_type: 'image'})
    if ([404,405].includes(signed.status)) {
      // Older deployments embed a sign in the editor and use the original file service.
      const scripts = Array.from(document.scripts, el => el.textContent).join('\n')
      const sign = scripts.match(/\bsign\s*=\s*['"]([^'"]+)['"]/)?.[1]
      if (!sign) throw new Error('写作页未提供可用的图片上传入口')
      stage = '上传文件'
      const form = new FormData()
      for (const [key,value] of Object.entries({sign, type:mime, size:String(file.size), id:'WU_FILE_'+index, fileid:'uploadm-'+Date.now(), name:file.name})) form.set(key,value)
      form.set('file',file)
      const res = await fetch('https://upload.51cto.com/index.php?c=upload&m=upimg&orig=b', {method:'POST',body:form,credentials:'omit',signal:AbortSignal.timeout(40000)})
      const result = await res.json()
      if (!res.ok || result.status === false || typeof result.data !== 'string' || !result.data.trim()) throw new Error('平台未确认上传')
      const url = new URL(result.data,'https://s4.51cto.com/')
      if (!/(^|\.)51cto\.com$/i.test(url.hostname) || !/^https?:$/.test(url.protocol)) throw new Error('图片地址无效')
      url.protocol = 'https:'
      return {url:url.href}
    }

    const {sign} = await readParameters(signed)
    if (typeof sign !== 'string' || !sign) throw new Error('平台返回的签名为空')
    stage = '获取上传配置'
    const config = await readParameters(await parameters('/getUploadConfig', {
      upload_type:'image', upload_sign:sign, ext:file.type, name:file.name,
    }))
    const {fields} = config
    if (!/^https:\/\//i.test(config.url) || !fields || ['key','policy','x-amz-signature'].some(key => typeof fields[key] !== 'string' || !fields[key])) {
      throw new Error('上传地址或表单字段不完整')
    }
    const key = fields.key.replaceAll('${filename}',file.name)
    if (key.split('/').some(part => part === '..' || part === '.')) throw new Error('图片路径无效')
    const form = new FormData()
    // Keep all server-issued fields (including optional temporary credentials).
    for (const [name, value] of Object.entries(fields)) form.append(name,value)
    if (!Array.from(form.keys()).some(k => k.toLowerCase() === 'content-type')) form.append('Content-Type',file.type)
    form.append('file',file)
    stage = '上传文件'
    const uploaded = await fetch(config.url,{method:'POST',credentials:'omit',body:form,redirect:'error',signal:AbortSignal.timeout(45000)})
    if (!uploaded.ok) throw new Error('HTTP ' + uploaded.status)
    const path = key.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
    if (!path) throw new Error('平台未返回图片路径')
    return {url:'https://s2.51cto.com/' + path}
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? '请求超时' : error instanceof TypeError ? '网络请求失败' : error.message
    return {error:label + '在' + stage + '时失败：' + reason}
  }
}
