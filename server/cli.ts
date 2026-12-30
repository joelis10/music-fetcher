import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { checkPassword, readAccount, resetPassword } from './account.ts'

/**
 * Asks questions without showing what's typed. The terminal stays in hidden mode until `close`, so
 * nothing shows between questions either.
 */
function hiddenPrompt() {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() })
  const input = createInterface({ input: process.stdin, output: nowhere, terminal: true, historySize: 0 })
  // Answers can arrive before their question, when typed ahead or pasted.
  const lines: string[] = []
  let waiting: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined
  let closed = false
  const cancelled = () => new Error('\nCancelled. The password is unchanged.')
  input.on('line', (line) => {
    if (!waiting) return void lines.push(line)
    waiting.resolve(line)
    waiting = undefined
  })
  // Ctrl+C and Ctrl+D both end up here.
  input.on('SIGINT', () => input.close())
  input.on('close', () => {
    closed = true
    waiting?.reject(cancelled())
  })
  return {
    async ask(question: string): Promise<string> {
      process.stdout.write(question)
      const answer =
        lines.shift() ??
        (await new Promise<string>((resolve, reject) => {
          if (closed) reject(cancelled())
          else waiting = { resolve, reject }
        }))
      process.stdout.write('\n')
      return answer
    },
    close: () => input.close(),
  }
}

async function passwordReset() {
  const account = readAccount()
  if (!account) throw new Error('There is no account yet. Open the app in a browser to create one.')
  if (!process.stdin.isTTY) throw new Error('This needs a terminal. With Docker, use: docker exec -it music-fetcher app password-reset')
  const prompt = hiddenPrompt()
  try {
    console.log(`Resetting the password for "${account.username}".`)
    for (;;) {
      const password = await prompt.ask('New password: ')
      try {
        checkPassword(password)
      } catch (error) {
        console.log(`${(error as Error).message}.`)
        continue
      }
      if (password === (await prompt.ask('Type it again: '))) {
        await resetPassword(password)
        return console.log('Password changed. Every device has been signed out.')
      }
      console.log("Those don't match. Try again.")
    }
  } finally {
    prompt.close()
  }
}

const commands: Record<string, () => Promise<void>> = { 'password-reset': passwordReset }
const command = commands[process.argv[2] ?? '']
if (command) {
  await command().catch((error: Error) => {
    console.error(error.message)
    process.exitCode = 1
  })
} else {
  console.log('Usage: app password-reset\n\n  password-reset   Choose a new password and sign out every device')
  process.exitCode = process.argv[2] ? 1 : 0
}
