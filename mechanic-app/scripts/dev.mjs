import { spawn } from 'node:child_process'
import process from 'node:process'

const children = [
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...process.argv.slice(2)], { stdio: 'inherit' }),
  spawn('.venv/bin/uvicorn', ['mock_ml.app:app', '--app-dir', 'server/mock', '--host', '127.0.0.1', '--port', '8001'], { stdio: 'inherit' }),
  spawn('.venv/bin/uvicorn', ['mock_toir.app:app', '--app-dir', 'server/mock', '--host', '127.0.0.1', '--port', '8002'], { stdio: 'inherit' }),
]
function stop() { for (const child of children) if (!child.killed) child.kill('SIGTERM') }
for (const child of children) child.on('exit', code => { if (code && code !== 0) { stop(); process.exitCode = code } })
process.on('SIGINT', () => { stop(); process.exit(0) })
process.on('SIGTERM', () => { stop(); process.exit(0) })
