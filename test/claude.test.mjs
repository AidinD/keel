import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { ask, readAnswer, forgetClaudeBinary, resolveClaudeBinary, CLAUDE_BINARY_VARIABLE } from '../src/claude/index.mjs'

/**
 * A stand-in for a spawned `claude`, so the machinery around a call can be
 * exercised without spending tokens or needing the executable installed.
 *
 * Every one of these tests is a way a real call fails. None of them are
 * reachable from a happy-path test against the real binary, which is why the
 * parsing is a separate exported function in the first place.
 */
function fakeChild({ stdout = '', stderr = '', fail = null, silent = false }) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  // The prompt goes in here now, so a stand-in has to be able to receive it -
  // and to be ended, which is what tells the CLI the prompt is complete.
  child.stdin = new EventEmitter()
  child.stdin.written = null
  child.stdin.ended = false
  child.stdin.end = (chunk) => {
    child.stdin.written = chunk ?? null
    child.stdin.ended = true
  }
  child.killed = false
  child.kill = () => {
    child.killed = true
  }

  queueMicrotask(() => {
    if (fail !== null) {
      child.emit('error', fail)
      return
    }
    if (silent) {
      return
    }
    if (stdout !== '') {
      child.stdout.emit('data', stdout)
    }
    if (stderr !== '') {
      child.stderr.emit('data', stderr)
    }
    child.emit('close', 0)
  })

  return child
}

/** The shape the CLI prints with `--output-format json`. */
function cliJson(extra) {
  return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...extra })
}

test('the binary resolution can be pointed at a stub', () => {
  const before = process.env[CLAUDE_BINARY_VARIABLE]
  process.env[CLAUDE_BINARY_VARIABLE] = 'C:\\stub\\claude.exe'
  forgetClaudeBinary()
  try {
    const resolved = resolveClaudeBinary()
    assert.equal(resolved.path, 'C:\\stub\\claude.exe')
    assert.equal(resolved.direct, true, 'an .exe can be spawned without a shell')
    assert.equal(resolved.reason, null)
  } finally {
    if (before === undefined) {
      delete process.env[CLAUDE_BINARY_VARIABLE]
    } else {
      process.env[CLAUDE_BINARY_VARIABLE] = before
    }
    forgetClaudeBinary()
  }
})

test('a structured answer comes back parsed', async () => {
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    schema: { type: 'object' },
    spawnImpl: () => fakeChild({ stdout: cliJson({ structured_output: { items: ['one'] }, total_cost_usd: 0.01 }) })
  })

  assert.equal(answer.ok, true)
  assert.deepEqual(answer.value, { items: ['one'] })
  assert.equal(answer.costUsd, 0.01)
})

test('the call is stripped of tools, MCP servers and machine settings', async () => {
  /** @type {string[]} */
  let seen = []
  await ask({
    prompt: 'anything',
    model: 'test-model',
    spawnImpl: (_path, args) => {
      seen = args
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })

  assert.ok(seen.includes('--strict-mcp-config'), 'nothing should be inherited from the machine config')
  assert.equal(seen[seen.indexOf('--mcp-config') + 1], '{"mcpServers":{}}')
  // The costly one. `--allowed-tools ''` only withholds permission to use tools
  // that are still defined and still sent on every turn - roughly 24,000 tokens
  // of them, measured, which was ten times the rest of the call.
  assert.equal(seen[seen.indexOf('--tools') + 1], '')
  assert.ok(!seen.includes('--allowed-tools'), 'a permission filter is not a way to not send the tools')
  assert.equal(seen[seen.indexOf('--setting-sources') + 1], '', 'a machine effort setting must not price the call')
  assert.ok(seen.includes('--no-session-persistence'), 'a one-shot question should leave no transcript')
  assert.ok(!seen.includes('--bare'), '--bare would force API-key auth instead of the subscription')
})

test('a system prompt is always sent, so the agent preamble never is', async () => {
  /** @type {string[]} */
  let seen = []
  await ask({
    prompt: 'anything',
    model: 'test-model',
    spawnImpl: (_path, args) => {
      seen = args
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })

  const sent = seen[seen.indexOf('--system-prompt') + 1]
  assert.ok(typeof sent === 'string' && sent.length > 0, 'no system prompt means the whole agent preamble')
  assert.ok(sent.length < 1_000, 'the default is a placeholder, not instructions of its own')
})

test('a caller with its own system prompt replaces the default rather than adding to it', async () => {
  /** @type {string[]} */
  let seen = []
  await ask({
    prompt: 'anything',
    model: 'test-model',
    system: 'You are a strict extractor.',
    spawnImpl: (_path, args) => {
      seen = args
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })

  assert.equal(seen[seen.indexOf('--system-prompt') + 1], 'You are a strict extractor.')
  assert.equal(seen.filter((arg) => arg === '--system-prompt').length, 1)
})

test('the prompt goes in on stdin and never onto the command line', async () => {
  /** @type {any} */
  let options
  /** @type {string[]} */
  let seen = []
  /** @type {any} */
  let child
  await ask({
    prompt: 'the whole question',
    model: 'test-model',
    spawnImpl: (_path, args, opts) => {
      seen = args
      options = opts
      child = fakeChild({ stdout: cliJson({ result: 'fine' }) })
      return child
    }
  })

  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe'])
  assert.equal(child.stdin.written, 'the whole question')
  assert.ok(child.stdin.ended, 'an open pipe costs the CLI three seconds waiting on it')
  assert.ok(!seen.includes('the whole question'), 'the prompt must not ride on the command line')
  // `-p` is still there, with nothing after it: that is what makes the CLI read
  // the prompt from stdin rather than expect an argument.
  assert.ok(seen.includes('-p'))
  assert.equal(seen[seen.indexOf('-p') + 1], '--model')
})

test('a prompt too long for a Windows command line still gets through', async () => {
  /*
   * The bug this exists for: Windows caps a command line at 32,767 characters
   * and `spawn` answers a longer one with ENAMETOOLONG before the process
   * exists. Nib hit it on the first long meeting it tried to summarise - and a
   * short meeting worked, so nothing looked wrong until something was worth
   * summarising.
   */
  const huge = 'x'.repeat(40_000)
  /** @type {string[]} */
  let seen = []
  /** @type {any} */
  let child
  const answer = await ask({
    prompt: huge,
    model: 'test-model',
    spawnImpl: (_path, args) => {
      seen = args
      child = fakeChild({ stdout: cliJson({ result: 'fine' }) })
      return child
    }
  })

  assert.equal(answer.ok, true)
  assert.equal(child.stdin.written.length, 40_000)
  assert.ok(
    seen.every((arg) => arg.length < 32_767),
    'no single argument may approach the limit that broke this'
  )
  assert.ok(
    seen.join(' ').length < 32_767,
    'and neither may the whole command line, which is what is actually capped'
  )
})

test('a child that dies before the prompt lands does not throw', async () => {
  // An unhandled `error` on a stream is a thrown exception rather than a
  // rejected promise, and a broken pipe is exactly what a missing executable
  // looks like from this end. The failure still has to arrive as a reason.
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    spawnImpl: () => {
      const child = fakeChild({ fail: new Error('spawn claude ENOENT') })
      child.stdin.end = () => {
        child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
      }
      return child
    }
  })

  assert.equal(answer.ok, false)
  assert.match(answer.reason, /Claude Code|claude/i)
})

test('it runs outside any project, so no CLAUDE.md is dragged into the question', async () => {
  /** @type {any} */
  let options
  await ask({
    prompt: 'anything',
    model: 'test-model',
    spawnImpl: (_path, _args, opts) => {
      options = opts
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })

  assert.notEqual(options.cwd, process.cwd(), 'inheriting the caller cwd loads that repo instructions')
  assert.ok(typeof options.cwd === 'string' && options.cwd.length > 0)
})

test('a caller that wants a project context can still say so', async () => {
  /** @type {any} */
  let options
  await ask({
    prompt: 'anything',
    model: 'test-model',
    cwd: 'C:\\some\\repo',
    spawnImpl: (_path, _args, opts) => {
      options = opts
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })

  assert.equal(options.cwd, 'C:\\some\\repo')
})

test('the prompt arrives whole, spaces and newlines and quotes intact', async () => {
  /*
   * This used to assert the prompt was a single argument, which is how a space
   * in it was kept from splitting the call. It goes in on stdin now, so nothing
   * tokenises it at all - but the requirement is the same one and still worth
   * holding: what the caller wrote is what the model reads.
   */
  const prompt = [
    'Draft a brief for the conversation tomorrow.',
    '',
    'Quote a "thing" they said, and don\'t lose the apostrophe.',
    '  indented, and trailing spaces   '
  ].join('\n')
  /** @type {any} */
  let child
  await ask({
    prompt,
    model: 'test-model',
    spawnImpl: () => {
      child = fakeChild({ stdout: cliJson({ result: 'fine' }) })
      return child
    }
  })

  assert.equal(child.stdin.written, prompt)
})

test('a hung call gives up and kills the child rather than dangling', async () => {
  /** @type {any} */
  let child
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    timeoutMs: 20,
    spawnImpl: () => {
      child = fakeChild({ silent: true })
      return child
    }
  })

  assert.equal(answer.ok, false)
  assert.match(answer.reason, /did not answer/)
  assert.equal(child.killed, true)
})

test('a timeout and the close that follows it resolve once, not twice', async () => {
  /** @type {any} */
  let child
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    timeoutMs: 20,
    spawnImpl: () => {
      child = fakeChild({ silent: true })
      return child
    }
  })

  // A killed child still emits close. If that were not guarded the promise
  // would settle a second time - silently, since a settled promise ignores it,
  // and the timer would leak.
  child.emit('close', 1)
  assert.equal(answer.ok, false)
  assert.match(answer.reason, /did not answer/)
})

test('a missing executable is data, not a rejection', async () => {
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    spawnImpl: () => fakeChild({ fail: new Error('spawn claude ENOENT') })
  })

  assert.equal(answer.ok, false)
  assert.match(answer.reason, /ENOENT|not on the PATH/)
})

test('an empty prompt is refused before anything is spawned', async () => {
  let spawned = false
  const answer = await ask({
    prompt: '   ',
    model: 'test-model',
    spawnImpl: () => {
      spawned = true
      return fakeChild({})
    }
  })

  assert.equal(answer.ok, false)
  assert.equal(spawned, false)
})

test('the CLI reporting its own error is not read as an answer', () => {
  const answer = readAnswer({
    out: JSON.stringify({ is_error: true, result: 'Credit balance is too low' }),
    err: '',
    model: 'test-model',
    schema: false
  })

  assert.equal(answer.ok, false)
  assert.match(answer.reason, /Credit balance/)
})

test('output that is not JSON is a reason, not a crash', () => {
  const answer = readAnswer({ out: 'Please log in first', err: '', model: 'test-model', schema: false })
  assert.equal(answer.ok, false)
  assert.match(answer.reason, /not JSON/)
})

test('silence carries the tail of stderr, so the reason is actionable', () => {
  const answer = readAnswer({ out: '', err: 'line one\nInvalid API key', model: 'test-model', schema: false })
  assert.equal(answer.ok, false)
  assert.match(answer.reason, /Invalid API key/)
})

test('a schema that produced nothing is not silently reported as success', () => {
  const answer = readAnswer({
    out: cliJson({ result: 'here is some prose instead' }),
    err: '',
    model: 'test-model',
    schema: true
  })

  assert.equal(answer.ok, false)
  assert.match(answer.reason, /requested shape/)
})

test('the model recorded is the one that answered, not the one asked for', () => {
  const answer = readAnswer({
    out: cliJson({ result: 'fine', modelUsage: { 'claude-haiku-4-5-20251001': { inputTokens: 10 } } }),
    err: '',
    model: 'claude-haiku-4-5',
    schema: false
  })

  assert.equal(answer.ok, true)
  assert.equal(answer.model, 'claude-haiku-4-5-20251001')
})

/*
 * Credentials, which are the failures the caller cannot fix and the person at
 * the desk can.
 *
 * The wording matters because of where it ends up. "Failed to authenticate:
 * OAuth session expired and could not be refreshed" arrived in a note-taking
 * app's summary button, and read there as a fault in the app - the machine's
 * stored login being gone is not something a consumer can see, let alone fix.
 * So an auth-shaped failure gets a first sentence that says what to do.
 */
test('a signed-out machine is reported as a login to do, not as an app error', () => {
  const result = readAnswer({
    out: JSON.stringify({
      is_error: true,
      result: 'Failed to authenticate: OAuth session expired and could not be refreshed'
    }),
    err: '',
    model: 'x',
    schema: false
  })
  assert.equal(result.ok, false)
  assert.match(result.reason, /signed out/)
  assert.match(result.reason, /claude auth login/)
  // The original is kept: it is the only thing that separates an expired
  // session from something new that merely looks like one.
  assert.match(result.reason, /OAuth session expired/)
  // And marked, so an app can put a Sign in button beside it - see sign-in.test.mjs.
  assert.equal(result.signedOut, true)
})

test('and the same when it arrives on stderr with nothing on stdout', () => {
  // A CLI that cannot authenticate may never get as far as printing a result,
  // so both failure paths have to recognise it.
  const result = readAnswer({
    out: '',
    err: 'Failed to authenticate: OAuth session expired and could not be refreshed',
    model: 'x',
    schema: false
  })
  assert.match(result.reason, /claude auth login/)
})

test('a rejected key is a different message, because the fix is different', () => {
  assert.equal(readAnswer({ out: "", err: "invalid x-api-key", model: "x", schema: false }).signedOut, undefined)
  // Telling somebody to log in when their key is wrong sends them somewhere
  // that will not help.
  const result = readAnswer({
    out: JSON.stringify({
      is_error: true,
      result: 'API Error: 401 {"error":{"type":"authentication_error","message":"invalid x-api-key"}}'
    }),
    err: '',
    model: 'x',
    schema: false
  })
  assert.match(result.reason, /API key/)
  assert.match(result.reason, /ANTHROPIC_API_KEY/)
  assert.doesNotMatch(result.reason, /signed out/)
})

test('anything else keeps the passthrough', () => {
  // Narrow on purpose: a reason that says "signed out" about something else
  // would be worse than the raw text.
  const result = readAnswer({
    out: JSON.stringify({ is_error: true, result: 'Prompt is too long' }),
    err: '',
    model: 'x',
    schema: false
  })
  assert.equal(result.reason, 'Claude Code reported an error: Prompt is too long')
})

test('a very long detail is cut rather than filling the window', () => {
  const result = readAnswer({
    out: JSON.stringify({
      is_error: true,
      result: 'Failed to authenticate: ' + 'x'.repeat(400)
    }),
    err: '',
    model: 'x',
    schema: false
  })
  assert.ok(result.reason.length < 320, `reason was ${result.reason.length} chars`)
  assert.match(result.reason, /…\)$/)
})

/* ---------------------------------------------------------------- images -- */

/** The event stream `--output-format stream-json --verbose` prints, result last. */
function cliStream(result) {
  return [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'assistant', message: { content: [] } }),
    // Measured: the real result event does not lead with `type`.
    JSON.stringify({ duration_api_ms: 1, ...JSON.parse(cliJson(result)) })
  ].join('\n') + '\n'
}

const PIXEL = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }

test('a call with images goes in as one stream-json message, text first', async () => {
  /** @type {string[]} */
  let seen = []
  /** @type {any} */
  let child
  const answer = await ask({
    prompt: 'what is on screen',
    model: 'test-model',
    schema: { type: 'object' },
    images: [{ ...PIXEL, label: 'Screenshot 1:' }, PIXEL],
    spawnImpl: (_path, args) => {
      seen = args
      child = fakeChild({ stdout: cliStream({ structured_output: { ok: 1 }, total_cost_usd: 0.004 }) })
      return child
    }
  })

  assert.equal(seen[seen.indexOf('--input-format') + 1], 'stream-json')
  assert.equal(seen[seen.indexOf('--output-format') + 1], 'stream-json')
  assert.ok(seen.includes('--verbose'), 'stream-json output under -p refuses to run without --verbose')
  assert.ok(seen.includes('--tools'), 'the stripping applies to an image call too')

  const sent = JSON.parse(child.stdin.written)
  assert.equal(sent.type, 'user')
  assert.deepEqual(
    sent.message.content.map((/** @type {any} */ block) => block.type),
    ['text', 'text', 'image', 'image'],
    'the prompt, then each label immediately before its own image'
  )
  assert.equal(sent.message.content[0].text, 'what is on screen')
  assert.equal(sent.message.content[1].text, 'Screenshot 1:')
  assert.equal(sent.message.content[2].source.media_type, 'image/png')
  assert.ok(child.stdin.written.endsWith('\n'))

  assert.equal(answer.ok, true)
  assert.deepEqual(answer.value, { ok: 1 })
  assert.equal(answer.costUsd, 0.004)
})

test('a call without images keeps the plain path', async () => {
  /** @type {string[]} */
  let seen = []
  await ask({
    prompt: 'anything',
    model: 'test-model',
    images: [],
    spawnImpl: (_path, args) => {
      seen = args
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })
  assert.ok(!seen.includes('--input-format'))
  assert.equal(seen[seen.indexOf('--output-format') + 1], 'json')
})

test('the result event is found however the stream is chunked', async () => {
  const stream = cliStream({ result: 'split' })
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    images: [PIXEL],
    spawnImpl: () => {
      const child = fakeChild({ silent: true })
      queueMicrotask(() => {
        // Byte-sized pieces, and the last line without its newline.
        for (const piece of stream.trimEnd().match(/[\s\S]{1,7}/g) ?? []) {
          child.stdout.emit('data', piece)
        }
        child.emit('close', 0)
      })
      return child
    }
  })
  assert.equal(answer.ok, true)
  assert.equal(answer.value, 'split')
})

test('a stream with no result event is a reason, not a success', async () => {
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    images: [PIXEL],
    spawnImpl: () =>
      fakeChild({ stdout: JSON.stringify({ type: 'system', subtype: 'init' }) + '\n', stderr: 'it broke' })
  })
  assert.equal(answer.ok, false)
  assert.match(answer.reason, /it broke/)
})

test('an image type the model cannot read is refused before anything is spawned', async () => {
  let spawned = false
  const answer = await ask({
    prompt: 'anything',
    model: 'test-model',
    images: [{ mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }],
    spawnImpl: () => {
      spawned = true
      return fakeChild({ stdout: cliJson({ result: 'fine' }) })
    }
  })
  assert.equal(spawned, false)
  assert.equal(answer.ok, false)
  assert.match(answer.reason, /svg/)
})
