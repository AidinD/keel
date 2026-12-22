/**
 * `signIn` and `signedIn`, with every process faked.
 *
 * A real run opens a browser on whoever's machine runs the suite, so nothing
 * here spawns anything. What is checked is what the app relies on: the window
 * is opened the way that gives it a console, the status decides success rather
 * than the window, a closed window with no sign-in is a failure in words, and
 * the whole thing never rejects.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { CLAUDE_BINARY_VARIABLE, forgetClaudeBinary, signIn, signedIn } from '../src/claude/index.mjs'

const STUB = 'C:\\stub\\claude.exe'

/**
 * A spawn that answers `auth status` from `statuses` in turn and hands back
 * the cmd.exe window as an emitter the test closes when it wants to.
 */
function fakeSpawn(statuses) {
  const calls = []
  let window = null
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter()
    calls.push({ command, args, options })
    if (command === 'cmd.exe') {
      window = child
      return child
    }
    const code = statuses.length > 1 ? statuses.shift() : statuses[0]
    setImmediate(() => child.emit('close', code))
    return child
  }
  return { spawnImpl, calls, close: () => window.emit('close', 0) }
}

function withStub(fn) {
  return async () => {
    const before = process.env[CLAUDE_BINARY_VARIABLE]
    process.env[CLAUDE_BINARY_VARIABLE] = STUB
    forgetClaudeBinary()
    try {
      await fn()
    } finally {
      if (before === undefined) delete process.env[CLAUDE_BINARY_VARIABLE]
      else process.env[CLAUDE_BINARY_VARIABLE] = before
      forgetClaudeBinary()
    }
  }
}

const onWindows = process.platform === 'win32' ? test : test.skip

test('signed in is the status exit code, and anything unreadable is "no"', withStub(async () => {
  assert.equal(await signedIn({ spawnImpl: fakeSpawn([0]).spawnImpl }), true)
  assert.equal(await signedIn({ spawnImpl: fakeSpawn([1]).spawnImpl }), false)
  const failing = () => {
    const child = new EventEmitter()
    setImmediate(() => child.emit('error', new Error('ENOENT')))
    return child
  }
  assert.equal(await signedIn({ spawnImpl: failing }), false)
  assert.equal(await signedIn({ spawnImpl: () => { throw new Error('nope') } }), false)
}))

onWindows('the login opens in a window of its own, and is done when the status says so', withStub(async () => {
  const fake = fakeSpawn([1, 1, 0])
  const result = await signIn({ spawnImpl: fake.spawnImpl, pollMs: 5, title: 'Sign "in"' })
  assert.deepEqual(result, { ok: true })
  const window = fake.calls[0]
  assert.equal(window.command, 'cmd.exe')
  // `start /wait` is what gives it a console and keeps cmd alive until it closes.
  // Through `cmd /c`, which closes the window when the program ends; `start` on a .cmd would use /K.
  assert.equal(window.args.at(-1), `"start "Sign in" /wait cmd.exe /d /c "${STUB}" auth login"`)
  assert.equal(window.options.windowsVerbatimArguments, true)
  // Done without the window having closed: after "Login successful" it waits for Enter.
  assert.ok(fake.calls.slice(1).every((call) => call.args.join(' ') === 'auth status'))
}))

onWindows('a window closed before signing in is a failure that says so', withStub(async () => {
  const fake = fakeSpawn([1])
  const pending = signIn({ spawnImpl: fake.spawnImpl, pollMs: 5 })
  setTimeout(fake.close, 30)
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.reason, /closed before signing in had finished/)
}))

onWindows('a window closed after signing in is a success', withStub(async () => {
  const fake = fakeSpawn([0])
  const pending = signIn({ spawnImpl: fake.spawnImpl, pollMs: 60_000 })
  setTimeout(fake.close, 5)
  assert.deepEqual(await pending, { ok: true })
}))

onWindows('given up on after the time, and a window that cannot open is a reason', withStub(async () => {
  const slow = await signIn({ spawnImpl: fakeSpawn([1]).spawnImpl, pollMs: 5, timeoutMs: 40 })
  assert.equal(slow.ok, false)
  assert.match(slow.reason, /not finished within/)
  const broken = await signIn({ spawnImpl: () => { throw new Error('no cmd') }, pollMs: 5 })
  assert.deepEqual(broken, { ok: false, reason: 'Could not open the sign-in window: no cmd' })
}))
