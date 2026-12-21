import {desktopImageUrl, isNotionMedia} from '../../extension/notionAttachment.mjs'
import {isArticleCdn} from '../../extension/articleCdn.mjs'
import {isClipboardCdn} from './clipboardCdn.mjs'

const limit = 24 * 1024 * 1024

// Desktop attachment URLs redirect to short-lived media. Retry only the
// current hop once, sharing a single deadline across the entire chain.
async function requestNotionImage(url,signal){
  const request=()=>fetch(url,{redirect:'manual',signal})
  let response
  try{
    response=await request()
    if(![408,500,502,503,504].includes(response.status))return response
    await response.body?.cancel()
  }catch(error){
    if(signal.aborted||!['UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','ECONNRESET','EAI_AGAIN','ETIMEDOUT'].includes(error.cause?.code))throw error
  }
  await new Promise(resolve=>setTimeout(resolve,300))
  signal.throwIfAborted()
  return request()
}

// Addresses come exclusively from the validated builders below. Never send
// browser cookies or a referrer, and validate each redirect for that source.
async function fetchImage(url, allowed, rasterOnly) {
  const signal = AbortSignal.timeout(18000)
  for (let hop = 0; hop < 4; hop++) {
    const response = rasterOnly ? await fetch(url, {redirect:'manual', signal}) : await requestNotionImage(url,signal)
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      url = new URL(location, url)
      if (!allowed(url)) break
      continue
    }
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if ([206,408,500,502,503,504].includes(response.status)) {
      await response.body?.cancel()
      throw new Error('Image source unavailable')
    }
    if (!response.ok || !mime?.startsWith('image/') || rasterOnly && !/^image\/(?:png|jpeg|webp|gif|avif)$/.test(mime) || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      break
    }
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > limit) throw new Error('Image too large')
      chunks.push(chunk)
    }
    if (size) return {mime, bytes:Buffer.concat(chunks, size)}
    break
  }
}

function install(server) {
  function endpoint(path, address, allowed, rasterOnly=false) {
    server.middlewares.use(path, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      const fail = status => {res.statusCode = status; res.end()}
      const origin = req.headers.origin
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' ||
          !origin || origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) return fail(403)
      try {
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 4096) return fail(413)
        }
        let params
        try {params = JSON.parse(body)} catch {return fail(400)}
        const url = address(params)
        if (!url) return fail(400)
        const image = await fetchImage(url,allowed,rasterOnly)
        if (!image) return fail(404)
        res.setHeader('Content-Type', image.mime)
        res.end(image.bytes)
      } catch {fail(502)}
    })
  }
  endpoint('/_linkgo/notion-image', p=>desktopImageUrl(p?.address,p?.blockId,p?.spaceId),isNotionMedia)
  const allowed=url=>isArticleCdn(url)||isClipboardCdn(url)
  endpoint('/_linkgo/article-image', p=>{
    try{const url=new URL(p?.address);return allowed(url)?url:null}catch{return null}
  },allowed,true)
}

export default {name:'linkgo-source-images', configureServer:install, configurePreviewServer:install}
