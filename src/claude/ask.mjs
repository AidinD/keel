/**
 * One question to Claude Code, answered in a shape you declared.
 *
 * ## Why the command line and not the API
 *
 * Because it needs no key. The `claude` executable is already signed in on this
 * machine, and spawning it borrows that session - so an app in the suite gains a
 * model layer without a second credential to store, rotate, or leak. The cost is
 * a process launch per call, which is nothing next to the round trip that
 * follows it.
 *
 * `--bare` is deliberately NOT passed. It sounds like the lean choice and is the
 * opposite: it forces API-key authentication instead of the subscription.
 *
 * ## Why the call is stripped down
 *
 * A default invocation is an agent session: every tool definition that ships
 * with Claude Code, every MCP server configured on the machine, the preamble
 * that explains all of it, and whatever the machine's own settings say about
 * effort. For a call that only emits JSON and never uses a tool, that is almost
 * the whole bill. Measured on one cheap-tier call with a one-sentence question
 * and a two-field schema:
 *
 * | The call | Input tokens | Cost |
 * |---|---|---|
 * | tool definitions loaded | ~48,000 over 3 turns | 5.7 cents |
 * | tool definitions gone | ~1,800 over 2 turns | 0.5 cents |
 *
 * `--allowed-tools ''` looks like the flag that does this and is not: it is a
 * permission filter over tools that are still defined, so the definitions are
 * still sent and still paid for on every turn. `--tools ''` is the one that
 * removes them. The same swap took a writing-tier call from 26 cents to 2.3.
 *
 * The system prompt is the second half of the same problem. A call that passes
 * none does not get a short prompt - it gets the full agent preamble, roughly
 * 23,000 tokens a turn, which on the cheap tier costs several times the answer.
 * It also answers worse, because the preamble describes an agent with tools and
 * files and a one-shot extraction is neither. So a default one is always sent
 * and `system` only replaces it.
 *
 * The machine's settings are the third. An `effortLevel` in a user settings file
 * applies to a spawned call like any other, so the same question costs whatever
 * the person at this desk last chose for their own interactive sessions - 5.6
 * cents against 2.3 on the measured writing-tier call, for a setting the caller
 * never asked for. `--setting-sources ''` cuts it out. The price of that flag is
 * that an `apiKeyHelper` in a settings file is no longer read; these calls are
 * the subscription's, so that is the intended trade, but it is the thing to
 * remember if a consumer ever needs API-key auth.
 *
 * Nothing is written to disk either. Without `--no-session-persistence` every
 * call leaves a full session transcript in the Claude Code projects directory,
 * which for an app that asks about somebody's notes means a second copy of them
 * somewhere the app does not manage.
 *
 * ## The prompt goes in on stdin
 *
 * Not as `-p <prompt>`, which is where it used to go and which has a ceiling:
 * Windows caps a command line at 32,767 characters, and `spawn` answers a longer
 * one with `ENAMETOOLONG` before the process exists. Nib hit it on the first
 * long meeting it summarised - a 53-minute transcript is around 40,000
 * characters on its own - and the failure scales with exactly the input the
 * feature is for. A 20-minute meeting worked, so nothing looked wrong until
 * something was worth summarising.
 *
 * stdin has no such limit. Measured: 45,072 characters through it, exit 0, the
 * schema still honoured. It also takes the prompt out of the shell's reach on
 * the fallback path below, where a quoted argument was previously at the mercy
 * of whatever the shell made of it.
 *
 * The pipe is closed the instant the prompt is written. The CLI waits three
 * seconds for piped input before concluding there is none, and that wait is for
 * an open pipe that never receives anything - an immediate EOF costs nothing.
 *
 * The working directory is part of the same problem and is easy to miss.
 * Claude Code loads the CLAUDE.md files it finds from the current directory
 * upwards, so a call made from inside a repository quietly carries that
 * project's instructions into a question that has nothing to do with it. The
 * same trivial extraction measured 8.3 cents from a repo and 2.7 from a
 * neutral directory - a third of the cost, for context that could only have
 * confused the answer. So `cwd` defaults to somewhere with no project in it,
 * and a caller that genuinely wants a project's own instructions has to say so.
 *
 * ## Images go in the same way, as one message of content blocks
 *
 * A plain-text stdin has no way to carry a picture, and the tools are off, so a
 * call cannot be pointed at a file to open either. What the CLI does accept is
 * `--input-format stream-json`: one line holding a whole user message, whose
 * content is the text followed by base64 image blocks - the Messages API's own
 * shape. Measured on the cheap tier with one 1,500-pixel screenshot and a
 * two-field schema: the schema honoured, the picture read correctly, 0.4 cents.
 *
 * That input format only works with `--output-format stream-json`, which in
 * turn requires `--verbose`, so the answer arrives as a series of events rather
 * than one object. Only the final `result` event is kept - it is the same
 * object `--output-format json` prints, so everything after it is shared. The
 * rest (init, thinking, the assistant turns) is dropped as it arrives. It is
 * found by its `type`, not by position or prefix: measured, the result event's
 * first key is `duration_api_ms`, not `type`.
 *
 * A call without images is unchanged, deliberately. The plain path is the
 * measured one, and nothing about a text question gets better by going through
 * the event stream.
 *
 * ## What it is not
 *
 * Not a session. There is no conversation, no resume, no streaming, no tool use.
 * That is a different thing with different failure modes and it lives in Helm.
 * This is for the kind of call where you know the question and the shape of the
 * answer before you ask - a draft, an extraction, a judgement.
 *
 * ```js
 * import { ask } from 'keel/claude'
 *
 * const answer = await ask({
 *   prompt: 'Extract any commitments from this note.',
 *   model: 'claude-haiku-4-5-20251001',
 *   schema: { type: 'object', properties: { items: { type: 'array' } }, required: ['items'] }
 * })
 * if (!answer.ok) {
 *   warn(answer.reason)   // already a sentence a person can act on
 * }
 * ```
 */

import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'

import { resolveClaudeBinary } from './binary.mjs'

/** A model call that has not answered in this long is not going to. */
export const DEFAULT_TIMEOUT_MS = 90_000

/**
 * A backstop against unbounded accumulation if something unexpected keeps
 * writing to stdout. A real structured answer fits in a few kilobytes.
 */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

/**
 * What is sent when the caller names no system prompt.
 *
 * Deliberately close to nothing. Its whole job is to occupy the slot, because
 * leaving the slot empty does not mean "no instructions" - it means Claude
 * Code's entire agent preamble, which is the single most expensive thing a call
 * like this can carry and describes a situation this call is not in.
 */
const DEFAULT_SYSTEM =
  'You answer one question, once, from what you are given. There is no ' +
  'conversation after this and there are no tools: give the answer and nothing ' +
  'around it - no preamble, no restating the question, no offer to do more.'

/**
 * The image types the model accepts. Anything else is refused before spawning,
 * because the CLI's own answer to an SVG is an API error several seconds later.
 */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/**
 * @typedef {object} AskImage
 * @property {string} mediaType One of image/png, image/jpeg, image/gif, image/webp.
 * @property {string} data The file's bytes, base64-encoded.
 * @property {string} [label] Text placed immediately before the image, so the
 *   prompt can refer to it by name ("Screenshot 2") rather than by position.
 */

/**
 * @typedef {object} AskOptions
 * @property {string} prompt What to ask. Everything the model needs, in one
 *   string. Sent on stdin, so there is no length limit to design around - a
 *   whole meeting transcript is a normal argument here.
 * @property {string} model Model id. The caller picks the tier; keel deliberately
 *   knows no model names, because that is the fact in this area that goes stale.
 * @property {string} [system] Replaces the system prompt entirely. Given none, a
 *   near-empty default is sent rather than nothing, because nothing means Claude
 *   Code's full agent preamble - around 23,000 tokens a turn, on a call that has
 *   no tools and no next turn.
 * @property {"low" | "medium" | "high"} [effort]
 * @property {Record<string, any>} [schema] JSON Schema. Given one, the answer is
 *   validated by the CLI and comes back parsed.
 * @property {AskImage[]} [images] Pictures to look at, sent after the prompt in
 *   the order given. Their presence switches the call to stream-json input - see
 *   the header.
 * @property {string} [cwd] Where to run. Defaults to a directory with no
 *   project in it, so no CLAUDE.md is dragged into the question. Pass one only
 *   when the project's own instructions are genuinely part of what you are asking.
 * @property {number} [timeoutMs]
 * @property {typeof spawn} [spawnImpl] Test seam.
 */

/**
 * @typedef {{ ok: true, value: any, model: string, costUsd: number | null }
 *   | { ok: false, reason: string, signedOut?: true }} AskResult
 */

/**
 * Ask once and resolve with the answer, or with a reason there isn't one.
 *
 * Never rejects. A model layer is an enhancement in every app that has one, and
 * an enhancement that can take the caller down with it is a liability - so every
 * failure, including a missing executable and a hung child, comes back as data.
 *
 * @param {AskOptions} options
 * @returns {Promise<AskResult>}
 */
export function ask({
  prompt,
  model,
  system,
  effort,
  schema,
  images = [],
  cwd = tmpdir(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawnImpl = spawn
}) {
  return new Promise((resolve) => {
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      resolve({ ok: false, reason: 'Nothing was asked - the prompt was empty.' })
      return
    }

    const unsupported = images.find((image) => !IMAGE_TYPES.has(image?.mediaType))
    if (unsupported !== undefined) {
      resolve({ ok: false, reason: `Claude cannot read an image of type ${unsupported?.mediaType}.` })
      return
    }
    const stream = images.length > 0

    const binary = resolveClaudeBinary()

    // `-p` with no argument: the prompt arrives on stdin instead - see the
    // header. A long transcript does not fit on a Windows command line.
    const args = stream
      ? ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
      : ['-p', '--model', model, '--output-format', 'json']
    if (schema !== undefined) {
      args.push('--json-schema', JSON.stringify(schema))
    }
    // Always sent. The alternative to a caller's system prompt is not a short
    // one, it is the whole agent preamble - see the header.
    args.push('--system-prompt', system ?? DEFAULT_SYSTEM)
    if (effort !== undefined) {
      args.push('--effort', effort)
    }
    // Nothing on this machine gets a say: no tool definitions (`--tools`, not
    // `--allowed-tools`, which only filters tools that are still defined and
    // still sent), no MCP servers, no settings file, and no transcript left
    // behind afterwards.
    args.push(
      '--tools',
      '',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence'
    )

    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawnImpl(binary.path, args, {
        cwd,
        // Only where resolution failed to find a real executable, which is why
        // `binary.reason` exists and why a caller should surface it. The prompt
        // no longer rides on the command line, so the shell cannot get at it.
        shell: !binary.direct,
        env: process.env,
        // Open, because the prompt goes in this way. It is closed again
        // immediately below.
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (error) {
      resolve({ ok: false, reason: `Could not start Claude Code: ${message(error)}` })
      return
    }

    /*
     * The prompt, and then EOF.
     *
     * The error handler is not optional: a child that dies before the prompt
     * lands - a missing executable, a CLI that rejects its arguments - breaks
     * the pipe, and an unhandled `error` on a stream is a thrown exception
     * rather than a rejected promise. The same failure already arrives through
     * the child's own `error` and `close`, where it is turned into a reason, so
     * there is nothing to do here but not crash.
     */
    child.stdin?.on('error', () => {})
    child.stdin?.end(stream ? userMessage(prompt, images) : prompt)

    let out = ''
    let err = ''
    // Stream mode only: the unfinished tail of the last chunk, and the one
    // event worth keeping.
    let pending = ''
    let result = ''
    let settled = false

    /**
     * Resolve exactly once and always clear the timer. Without the guard the
     * timeout kills the child, which then emits its own `close`, and a promise
     * that has already resolved quietly resolves again.
     *
     * @param {AskResult} result
     */
    const finish = (result) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      child.kill()
      finish({
        ok: false,
        reason: `Claude Code did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
      })
    }, timeoutMs)

    child.stdout?.on('data', (chunk) => {
      if (stream) {
        const lines = (pending + String(chunk)).split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) {
          result = resultEvent(line) ?? result
        }
        return
      }
      if (out.length < MAX_OUTPUT_BYTES) {
        out += String(chunk)
      }
    })
    child.stderr?.on('data', (chunk) => {
      if (err.length < 8_000) {
        err += String(chunk)
      }
    })

    child.on('error', (error) => {
      finish({ ok: false, reason: binary.reason ?? `Could not run Claude Code: ${message(error)}` })
    })

    child.on('close', () => {
      if (stream) {
        out = resultEvent(pending) ?? result
      }
      finish(readAnswer({ out, err, model, schema: schema !== undefined }))
    })
  })
}

/**
 * The prompt and its images as the single line `--input-format stream-json` reads.
 *
 * @param {string} prompt
 * @param {AskImage[]} images
 * @returns {string}
 */
export function userMessage(prompt, images) {
  /** @type {any[]} */
  const content = [{ type: 'text', text: prompt }]
  for (const image of images) {
    if (typeof image.label === 'string' && image.label.trim() !== '') {
      content.push({ type: 'text', text: image.label })
    }
    content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })
  }
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`
}

/**
 * The line itself when it is the final `result` event, otherwise null.
 *
 * Checked by parsing rather than by prefix, because key order in the CLI's JSON
 * is not a contract.
 *
 * @param {string} line
 * @returns {string | null}
 */
function resultEvent(line) {
  const text = line.trim()
  if (!text.startsWith('{')) {
    return null
  }
  try {
    return JSON.parse(text)?.type === 'result' ? text : null
  } catch {
    return null
  }
}

/**
 * The failures that are about credentials rather than about the question.
 *
 * Passed through verbatim, Claude Code's own wording tells the person at the
 * other end nothing they can act on. "Failed to authenticate: OAuth session
 * expired and could not be refreshed" arrived in a note-taking app's summary
 * button, where it reads as a fault in the app - and the machine's stored login
 * being gone is not something the app can fix or even see.
 *
 * Matched narrowly, on the shapes that really are about signing in. A reason
 * that says "signed out" about something else would be worse than the raw text,
 * so anything unrecognised keeps the passthrough.
 *
 * A subscription session and a rejected key are separate messages because the
 * thing to DO differs: one is a login, the other is a wrong or expired key, and
 * telling somebody to log in when their key is wrong sends them somewhere that
 * will not help.
 */
const SIGNED_OUT = [
  'failed to authenticate',
  'oauth session expired',
  'could not be refreshed',
  'not logged in',
  'please run /login',
  'run `claude auth login`'
]

const KEY_REJECTED = ['invalid x-api-key', 'invalid api key', 'authentication_error']

/** At most this much of the original, so a banner stays readable. */
const DETAIL_MAX = 140

/**
 * A failure, with an actionable first sentence where the cause is credentials.
 *
 * The original is kept in brackets either way. It is the only thing that
 * distinguishes an expired session from something new that merely looks like
 * one, and dropping it would make the next unfamiliar auth failure
 * undiagnosable.
 *
 * @param {string} detail What Claude Code said.
 * @param {string} prefix How to introduce it when it is not about credentials.
 * @returns {AskResult}
 */
function failure(detail, prefix) {
  const said = detail.trim()
  const text = said.toLowerCase()
  const shown = said.length > DETAIL_MAX ? `${said.slice(0, DETAIL_MAX)}…` : said

  if (SIGNED_OUT.some((sign) => text.includes(sign))) {
    return {
      ok: false,
      // For a caller with a button: see sign-in.mjs.
      signedOut: true,
      reason:
        'Claude Code is signed out on this machine, so there is nothing to ask. ' +
        'Run `claude auth login` in a terminal, then try again. ' +
        `(it said: ${shown})`
    }
  }
  if (KEY_REJECTED.some((sign) => text.includes(sign))) {
    return {
      ok: false,
      reason:
        'The API key Claude Code is using was rejected. Check ANTHROPIC_API_KEY, ' +
        'or sign in with `claude auth login` and unset it. ' +
        `(it said: ${shown})`
    }
  }
  return { ok: false, reason: `${prefix}${said}` }
}

/**
 * Turn whatever the process printed into an answer or a reason.
 *
 * Split out and exported so the parsing can be tested without spawning
 * anything: every branch here is a way a call fails in production and none of
 * them are reachable from a happy-path test.
 *
 * @param {object} input
 * @param {string} input.out
 * @param {string} input.err
 * @param {string} input.model
 * @param {boolean} input.schema
 * @returns {AskResult}
 */
export function readAnswer({ out, err, model, schema }) {
  if (out.trim() === '') {
    const tail = err.trim().split(/\r?\n/).slice(-3).join(' ')
    if (tail === '') {
      return { ok: false, reason: 'Claude Code printed nothing at all.' }
    }
    // Credentials can fail here as readily as in the JSON below: a CLI that
    // cannot authenticate may never get as far as printing a result.
    return failure(tail, 'Claude Code failed: ')
  }

  /** @type {any} */
  let parsed
  try {
    parsed = JSON.parse(out)
  } catch {
    return { ok: false, reason: 'Claude Code answered with something that is not JSON.' }
  }

  if (parsed?.is_error === true) {
    const detail = String(parsed.result ?? parsed.subtype ?? 'no detail')
    return failure(detail, 'Claude Code reported an error: ')
  }

  const value = schema ? parsed?.structured_output : parsed?.result
  if (value === undefined || value === null) {
    return {
      ok: false,
      reason: schema
        ? 'Claude Code answered but produced nothing matching the requested shape.'
        : 'Claude Code answered but the reply was empty.'
    }
  }

  return {
    ok: true,
    value,
    model: reportedModel(parsed) ?? model,
    costUsd: typeof parsed?.total_cost_usd === 'number' ? parsed.total_cost_usd : null
  }
}

/**
 * Which model actually answered.
 *
 * Asked for rather than assumed: what a caller requests is a name like
 * `claude-haiku-4-5`, and what ran is a dated build of it. Anything the model
 * writes gets stamped with this, and a stamp that records the request rather
 * than the answer is a stamp that can be wrong.
 *
 * @param {any} parsed
 * @returns {string | null}
 */
function reportedModel(parsed) {
  const usage = parsed?.modelUsage
  if (usage === null || typeof usage !== 'object') {
    return null
  }
  const names = Object.keys(usage)
  return names.length === 1 ? names[0] : null
}

/** @param {unknown} error */
function message(error) {
  return error instanceof Error ? error.message : String(error)
}
