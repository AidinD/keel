/**
 * Signing Claude Code in again, from an app, without touching the credentials.
 *
 * `ask` reports a signed-out machine with `signedOut: true`; this is the other
 * half - what a "Sign in" button next to that message does.
 *
 * ## Why a visible terminal and not a hidden process
 *
 * `claude auth login` (2.1.x, measured 2026-12-21) opens the browser to the
 * OAuth page and waits for it to call back - and at the same time prints
 * "Paste code here if prompted >" and reads stdin, because when the browser
 * shows a code instead of redirecting, typing that code is the only way to
 * finish. A hidden process has nowhere to type into, so a sign-in that took
 * that branch would hang until it was killed. The window is Claude Code's own;
 * the app never sees what goes through it.
 *
 * ## Why the end is read from `claude auth status`, not from the exit
 *
 * After "Login successful" the CLI waits for Enter, so the window can stay
 * open for as long as nobody presses it - with the machine already signed in.
 * Polling the status (exit 0 when signed in, 1 when not, per the CLI
 * reference) notices the moment it is done; the window closing only answers
 * the other question, whether it was given up on.
 */

import { spawn } from 'node:child_process'

import { resolveClaudeBinary } from './binary.mjs'

/** How long a sign-in may stay open before it is treated as abandoned. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000

/** How often the status is asked while the window is open. */
const POLL_MS = 2000

/**
 * @typedef {{ ok: true } | { ok: false, reason: string }} SignInResult
 */

/**
 * @typedef {object} SignInOptions
 * @property {string} [title] The terminal window's title.
 * @property {number} [timeoutMs]
 * @property {number} [pollMs]
 * @property {typeof spawn} [spawnImpl] Test seam.
 */

/**
 * Whether Claude Code is signed in on this machine.
 *
 * Never rejects: a status that cannot be read is "not signed in", which is the
 * answer that keeps the sign-in offered rather than hiding it.
 *
 * @param {object} [options]
 * @param {typeof spawn} [options.spawnImpl] Test seam.
 * @returns {Promise<boolean>}
 */
export function signedIn({ spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    const binary = resolveClaudeBinary()
    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawnImpl(binary.path, ['auth', 'status'], {
        shell: !binary.direct,
        stdio: 'ignore',
        windowsHide: true
      })
    } catch {
      resolve(false)
      return
    }
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

/**
 * Open `claude auth login` in a terminal window and resolve when it is done.
 *
 * Resolves `{ ok: true }` as soon as the status says signed in, whether or not
 * the window has been closed yet; `{ ok: false, reason }` when the window is
 * closed first, when it could not be opened, or after `timeoutMs`. Never
 * rejects. One call is one window: a caller that may be asked twice should
 * hold on to the promise rather than call again.
 *
 * Windows only, because that is where the suite runs; elsewhere it says so.
 *
 * @param {SignInOptions} [options]
 * @returns {Promise<SignInResult>}
 */
export function signIn({
  title = 'Sign in to Claude Code',
  timeoutMs = SIGN_IN_TIMEOUT_MS,
  pollMs = POLL_MS,
  spawnImpl = spawn
} = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, reason: 'Run `claude auth login` in a terminal to sign in.' })
      return
    }
    const binary = resolveClaudeBinary()
    if (binary.path === 'claude' && binary.reason !== null) {
      resolve({ ok: false, reason: binary.reason })
      return
    }

    /*
     * `start /wait` gives it a console of its own - a window, where the app has
     * none - and keeps `cmd` alive until that console's program exits, which is
     * how closing the window is noticed. Verbatim arguments, quoted here:
     * Node's own quoting would escape the inner quotes into something `start`
     * reads as the title.
     *
     * Through `cmd /c` inside the window rather than `start` on the binary
     * itself: `start` runs a .cmd under `cmd /K`, which keeps the window open
     * after the script ends - so with an npm shim for Claude Code, or a stand-in
     * in a test, the window never closed and nothing was ever noticed. Found by
     * the e2e on 2026-12-21.
     */
    const line = `start "${title.replace(/"/g, '')}" /wait cmd.exe /d /c "${binary.path}" auth login`
    /** @type {import('node:child_process').ChildProcess} */
    let window
    try {
      window = spawnImpl('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true
      })
    } catch (error) {
      resolve({ ok: false, reason: `Could not open the sign-in window: ${error instanceof Error ? error.message : String(error)}` })
      return
    }

    let settled = false
    let polling = false
    /** @param {SignInResult} result */
    const finish = (result) => {
      if (settled) {
        return
      }
      settled = true
      clearInterval(poll)
      clearTimeout(timer)
      resolve(result)
    }

    const poll = setInterval(() => {
      if (polling) {
        return
      }
      polling = true
      void signedIn({ spawnImpl }).then((yes) => {
        polling = false
        if (yes) {
          finish({ ok: true })
        }
      })
    }, pollMs)

    const timer = setTimeout(() => {
      finish({ ok: false, reason: `The sign-in was not finished within ${Math.round(timeoutMs / 60000)} minutes.` })
    }, timeoutMs)

    window.on('error', (error) => {
      finish({ ok: false, reason: `Could not open the sign-in window: ${error.message}` })
    })
    // Closed - by a finished sign-in that was given its Enter, or by a person
    // who gave up. The status tells the two apart.
    window.on('close', () => {
      void signedIn({ spawnImpl }).then((yes) =>
        finish(yes ? { ok: true } : { ok: false, reason: 'The sign-in window was closed before signing in had finished.' })
      )
    })
  })
}
