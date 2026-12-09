const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

// The desktop clipboard contains attachment references, not downloadable URLs.
export function desktopImageUrl(address, blockId, spaceId) {
  if (typeof address !== 'string' || !uuid.test(blockId) || !uuid.test(spaceId)) return
  const attachment = /^attachment:([^:]+):([^\r\n\x00]{1,512})$/i.exec(address)
  if (!attachment || !uuid.test(attachment[1])) return
  const url = new URL('/image/' + encodeURIComponent(address), 'https://app.notion.com')
  url.search = new URLSearchParams({table:'block', id:blockId, spaceId}).toString()
  return url
}

export function isNotionMedia(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    ['img.notionusercontent.com','file.notion.so'].includes(url.hostname)
}
