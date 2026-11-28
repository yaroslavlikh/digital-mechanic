import { spawn } from 'node:child_process'
import process from 'node:process'

const children = []
const services = [
  { url: 'http://127.0.0.1:8001/health', module: 'mock_ml.app:app', dir: 'server/mock', port: '8001' },
  { url: 'http://127.0.0.1:8002/health', module: 'mock_toir.app:app', dir: 'server/mock', port: '8002' },
  { url: 'http://127.0.0.1:8003/health', module: 'server.agent.app:app', dir: null, port: '8003' },
]
async function alive(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1200) })).ok } catch { return false }
}
for (const service of services) {
  if (await alive(service.url)) { console.log(`Reuse ${service.url}`); continue }
  const args = [service.module, '--host', '127.0.0.1', '--port', service.port]
  if (service.dir) args.push('--app-dir', service.dir)
  children.push(spawn('.venv/bin/uvicorn', args, { stdio: 'inherit' }))
}
for (const service of services) {
  const deadline = Date.now() + 30000
  while (!await alive(service.url)) {
    if (Date.now() > deadline) { console.error(`Service did not start: ${service.url}`); stop(); process.exit(1) }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}
children.push(spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...process.argv.slice(2)], { stdio: 'inherit' }))
function stop() { for (const child of children) if (!child.killed) child.kill('SIGTERM') }
for (const child of children) child.on('exit', code => { if (code && code !== 0) { stop(); process.exitCode = code } })
process.on('SIGINT', () => { stop(); process.exit(0) })
process.on('SIGTERM', () => { stop(); process.exit(0) })
