import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const apps = [
  { name: '官网', root: new URL('../../website/', import.meta.url), port: 5173, appType: 'mpa' },
  { name: '创作工作台', root: new URL('../', import.meta.url), port: 5176, appType: 'spa' },
]
const servers = []

async function closeServers() {
  await Promise.all(servers.map(server => server.close()))
}

try {
  for (const { name, root, port, appType } of apps) {
    const server = await createServer({
      root: fileURLToPath(root),
      appType,
      server: { host: '127.0.0.1', port, strictPort: true },
    })
    servers.push(server)
    await server.listen()
    console.log(name)
    server.printUrls()
  }
  process.once('SIGINT', closeServers)
  process.once('SIGTERM', closeServers)
} catch (error) {
  console.error(error.message)
  await closeServers()
  process.exitCode = 1
}
