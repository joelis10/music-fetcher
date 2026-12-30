// Runs the API server (restarting on change) and Vite together.
import { spawn } from 'node:child_process'

const children = [
  spawn(process.execPath, ['--watch', '--env-file-if-exists=.env', 'server/index.ts'], { stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }),
]
const stop = () => children.forEach((child) => child.kill())
children.forEach((child) => child.on('exit', stop))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
