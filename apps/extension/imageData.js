export async function imageData(source) {
  if (!/^(https:\/\/|data:image\/)/i.test(source)) throw new Error('图片地址无效')
  const response = await fetch(source, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000)})
  if (!response.ok) throw new Error('原图读取失败（HTTP ' + response.status + '）')
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('原图地址未返回图片')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(blob)
  })
}

