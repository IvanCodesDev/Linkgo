import {desktopImageUrl, isNotionMedia} from '../../extension/notionAttachment.mjs'
import {isArticleCdn} from '../../extension/articleCdn.mjs'
import {ImageDenied, isClipboardCdn, storageProvider} from './clipboardCdn.mjs'
import {ImageBackoff, IncompleteImage, MissingImage, readImageResponse} from '../../extension/imageMetadata.mjs'

// Desktop attachment URLs redirect to short-lived media. Retry only the
// current hop once, sharing a single deadline across the entire chain.
async function requestNotionImage(url,signal){
  const request=()=>fetch(url,{redirect:'manual',signal})
  let response
  try{
    response=await request()
    if(response.headers.has('retry-after')||![408,500,502,503,504].includes(response.status))return response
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
    const provider=rasterOnly&&storageProvider(url)
    const response = rasterOnly ? await fetch(url, {redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal}) : await requestNotionImage(url,signal)
    if(provider&&[401,403].includes(response.status)&&!response.headers.has('retry-after')){
      await response.body?.cancel()
      throw new ImageDenied(provider)
    }
    if(rasterOnly&&[404,410].includes(response.status)&&!response.headers.has('retry-after')){
      await response.body?.cancel()
      throw new MissingImage()
    }
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      // Never replay a storage signature on a redirect.
      if(provider)break
      url = new URL(location, url)
      if (!allowed(url)) break
      continue
    }
    try {
      const blob=await readImageResponse(response,{signal,localReader:true,rasterOnly,upload:!!provider})
      return {mime:blob.type,bytes:Buffer.from(await blob.arrayBuffer())}
    } catch (error) {
      if(error instanceof ImageBackoff||error instanceof IncompleteImage||error instanceof TypeError||signal.aborted)throw error
      break
    }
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
      } catch (error) {
        if(error instanceof ImageDenied)return fail(403)
        if(error instanceof MissingImage){
          res.setHeader('X-LinkGo-Image','missing')
          return fail(404)
        }
        fail(error instanceof ImageBackoff?429:502)
      }
    })
  }
  endpoint('/_linkgo/notion-image', p=>desktopImageUrl(p?.address,p?.blockId,p?.spaceId),isNotionMedia)
  const allowed=url=>isArticleCdn(url)||isClipboardCdn(url)
  endpoint('/_linkgo/article-image', p=>{
    try{const url=new URL(p?.address);return allowed(url)?url:null}catch{return null}
  },allowed,true)
}

export default {name:'linkgo-source-images', configureServer:install, configurePreviewServer:install}
