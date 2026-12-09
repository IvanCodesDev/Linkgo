import {desktopImageUrl, isNotionMedia} from '../../extension/notionAttachment.mjs'

const limit = 24 * 1024 * 1024

// The desktop app and the browser have separate sessions. Ask Notion for the
// exact copied attachment without credentials, validating each CDN redirect.
async function fetchImage(url) {
  const signal = AbortSignal.timeout(18000)
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, {redirect:'manual', signal})
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      url = new URL(location, url)
      if (!isNotionMedia(url)) break
      continue
    }
    const mime = response.headers.get('content-type')?.split(';')[0]
    if (!response.ok || !mime?.startsWith('image/') || Number(response.headers.get('content-length')) > limit) {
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
  server.middlewares.use('/_linkgo/notion-image', async (req, res) => {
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
      const url = desktopImageUrl(params?.address, params?.blockId, params?.spaceId)
      if (!url) return fail(400)
      const image = await fetchImage(url)
      if (!image) return fail(404)
      res.setHeader('Content-Type', image.mime)
      res.end(image.bytes)
    } catch {fail(502)}
  })
}

export default {name:'notion-desktop-images', configureServer:install, configurePreviewServer:install}
