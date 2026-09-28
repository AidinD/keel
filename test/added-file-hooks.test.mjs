import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * The pre-commit hooks that look only at ADDED files: the header check, and the
 * generic-name lint beside it. They share this file because they share a
 * surface - `git diff --cached --diff-filter=A` - and the one property that
 * matters most for both is that they never fire on a file that already existed.
 * A hook that asks every edit for a retrofit gets disabled inside a week.
 *
 * Each hook is driven as a real process against a real throwaway repository,
 * as hooks.test.mjs does for the asset guard, because what git stages is the
 * only input that means anything.
 *
 * What is deliberately NOT tested: whether a header is good. The hooks check
 * existence, never quality, and a test asserting that a vague header is refused
 * would be asking the hook to do the thing it must not.
 */

const here = dirname(fileURLToPath(import.meta.url))
const hooks = join(here, '..', 'hooks')

/**
 * A throwaway repository with the canonical hooks copied into `.githooks/`.
 *
 * @returns {string}
 */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'keel-added-'))
  git(root, 'init', '--quiet')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'core.autocrlf', 'false')
  mkdirSync(join(root, '.githooks'))
  for (const file of ['pre-commit', 'no-leaky-assets.mjs', 'require-file-header.mjs', 'no-generic-names.mjs']) {
    copyFileSync(join(hooks, file), join(root, '.githooks', file))
  }
  chmodSync(join(root, '.githooks', 'pre-commit'), 0o755)
  return root
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/**
 * Write and stage files in the sandbox.
 *
 * @param {string} root
 * @param {Record<string, string>} files
 */
function stage(root, files) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text)
    git(root, 'add', '--', path)
  }
}

/**
 * Run one hook in a directory and report how it exited.
 *
 * @param {string} cwd
 * @param {string} hook
 * @returns {{ code: number, output: string }}
 */
function run(cwd, hook) {
  const result = spawnSync('node', [join(cwd, '.githooks', hook)], { cwd, encoding: 'utf8' })
  return { code: result.status ?? 1, output: `${result.stdout}${result.stderr}` }
}

/**
 * A pass that means the hook ran and found nothing - not a degraded exit 0.
 *
 * @param {{ code: number, output: string }} result
 */
function assertPassed(result) {
  assert.equal(result.code, 0, result.output)
  assert.doesNotMatch(result.output, /could not run/, 'the hook degraded instead of checking')
}

/** Twenty-five lines of plain code, enough to be past the size exemption. */
const BODY = Array.from({ length: 25 }, (_, i) => `export const step${i} = ${i}`).join('\n') + '\n'

const HEADER = [
  '/**',
  ' * Turns a recorded session into the timeline the sidebar draws.',
  ' *',
  ' * This exists so that the sidebar never parses raw events itself.',
  ' * A streaming parser was tried and removed: events arrive out of order.',
  ' */',
  ''
].join('\n')

/**
 * Stage files in a fresh sandbox and run the header check over them.
 *
 * @param {Record<string, string>} files
 */
function header(files) {
  const root = sandbox()
  stage(root, files)
  return run(root, 'require-file-header.mjs')
}

test('a headerless added file is refused, naming the path and the three questions', () => {
  const result = header({ 'src/timeline.mjs': BODY })
  assert.equal(result.code, 1, result.output)
  assert.match(result.output, /src\/timeline\.mjs/)
  assert.match(result.output, /what the file is for/i)
  assert.match(result.output, /exists to achieve/i)
  assert.match(result.output, /tried and rejected/i)
})

test('an added file with a header is accepted', () => {
  assertPassed(header({ 'src/timeline.mjs': HEADER + BODY }))
})

test('the header may follow a shebang and imports, and be line comments', () => {
  const text = [
    '#!/usr/bin/env node',
    "import { readFileSync } from 'node:fs'",
    'import {',
    '  join,',
    '  dirname',
    "} from 'node:path'",
    '',
    '// Rebuilds the search index from the notes on disk.',
    '// Exists so that a corrupt index is never worse than a slow start.',
    '// Incremental rebuilds were rejected: renames made them lose notes.',
    ''
  ].join('\n')
  assertPassed(header({ 'scripts/reindex.mjs': text + BODY }))
})

test('a modified file is never asked for a header', () => {
  // The binding constraint. The file was written before the rule; an edit to it
  // is not the moment to demand a retrofit.
  const root = sandbox()
  stage(root, { 'src/old.mjs': BODY })
  git(root, 'commit', '--quiet', '--no-verify', '-m', 'before the rule')
  stage(root, { 'src/old.mjs': BODY + 'export const later = 1\n' })
  assertPassed(run(root, 'require-file-header.mjs'))
})

test('a header of fewer than three non-empty lines is refused', () => {
  const text = '/**\n * Turns a session into a timeline.\n *\n * Nothing else.\n */\n'
  assert.equal(header({ 'src/timeline.mjs': text + BODY }).code, 1)
})

test('a header that only restates the filename is refused', () => {
  const text = '// UserService - the user service\n// user service\n// the UserServices\n'
  const result = header({ 'src/userService.mjs': text + BODY })
  assert.equal(result.code, 1)
  assert.match(result.output, /restates the filename/)
})

test('a comment after the first statement is not a header', () => {
  const text = 'const early = 1\n' + HEADER
  assert.equal(header({ 'src/timeline.mjs': text + BODY }).code, 1)
})

test('exempt files pass without a header', () => {
  const exempt = {
    'src/tiny.mjs': 'export const a = 1\n',
    'src/index.mjs': BODY,
    'types/timeline.d.ts': BODY,
    'types/timeline.d.mts': BODY,
    'test/fixtures/board.mjs': BODY,
    'vendor/lib.js': BODY,
    'node_modules/x/lib.js': BODY,
    'dist/app.js': BODY,
    'src/schema.generated.ts': BODY,
    'src/client.ts': '// @generated by the schema tool, do not edit\n' + BODY
  }
  const result = header(exempt)
  assertPassed(result)
})

test('files whose comment syntax the hook does not know are left alone', () => {
  assertPassed(header({ 'README.md': BODY, 'package.json': BODY, 'page.html': BODY }))
})

test('a broken check reports and lets the commit through', () => {
  // Outside a repository `git diff` fails. The hook must say so and exit 0, not
  // crash the commit - the same stance no-private-names takes when it cannot
  // load its term source.
  const outside = mkdtempSync(join(tmpdir(), 'keel-norepo-'))
  mkdirSync(join(outside, '.githooks'))
  copyFileSync(join(hooks, 'require-file-header.mjs'), join(outside, '.githooks', 'require-file-header.mjs'))
  const result = run(outside, 'require-file-header.mjs')
  assert.equal(result.code, 0)
  assert.match(result.output, /could not run/)
})

test('through the real pre-commit, a headerless file blocks and --no-verify still passes', () => {
  const root = sandbox()
  git(root, 'config', 'core.hooksPath', '.githooks')
  stage(root, { 'src/timeline.mjs': BODY })
  assert.throws(() => git(root, 'commit', '--quiet', '-m', 'first'), /new files have no header/)
  git(root, 'commit', '--quiet', '--no-verify', '-m', 'escape hatch')
  assert.match(git(root, 'log', '--oneline'), /escape hatch/)
})

/**
 * Stage files in a fresh sandbox and run the name lint over them.
 *
 * @param {Record<string, string>} files
 */
function names(files) {
  const root = sandbox()
  stage(root, files)
  return run(root, 'no-generic-names.mjs')
}

test('each forbidden word is caught in a new file name', () => {
  const cases = {
    'src/SessionManager.ts': 'manager',
    'src/click-handler.mjs': 'handler',
    'src/utils.js': 'utils',
    'src/string_utils.mjs': 'utils',
    'src/data.mjs': 'data',
    'src/process.ts': 'process'
  }
  for (const [path, word] of Object.entries(cases)) {
    const result = names({ [path]: 'export const ok = 1\n' })
    assert.equal(result.code, 1, `${path} should be refused for ${word}`)
    assert.match(result.output, new RegExp(`uses "${word}"`), path)
  }
})

test('each forbidden word is caught in an exported symbol', () => {
  const cases = [
    ['export class SessionManager {}', 'manager'],
    ['export default class ClickHandler {}', 'handler'],
    ['export async function onSaveHandler() {}', 'handler'],
    ['export const stringUtils = {}', 'utils'],
    ['export interface DateUtils { x: number }', 'utils'],
    ['export const data = []', 'data'],
    ['export function process() {}', 'process'],
    ['const local = 1\nexport { local as data }', 'data'],
    ['exports.process = () => 1', 'process'],
    ['module.exports.TaskManager = {}', 'manager']
  ]
  for (const [text, word] of cases) {
    const result = names({ 'src/timeline.ts': text + '\n' })
    assert.equal(result.code, 1, `should refuse: ${text}`)
    assert.match(result.output, new RegExp(`uses "${word}"`), text)
  }
})

test('data and process as ordinary words, and specific names, pass', () => {
  const text = [
    'export const metadata = {}',
    'export function processQueue() {}',
    'export const userData = {}',
    'export function handleClick() {}',
    'export class SessionStore {}',
    "export { data } from './elsewhere'",
    'const manager = 1'
  ].join('\n')
  assertPassed(names({ 'src/timeline.ts': text + '\n', 'src/metadata.mjs': 'export const a = 1\n' }))
})

test('a modified file is never asked to rename anything', () => {
  const root = sandbox()
  stage(root, { 'src/utils.mjs': 'export const data = 1\n' })
  git(root, 'commit', '--quiet', '--no-verify', '-m', 'before the rule')
  stage(root, { 'src/utils.mjs': 'export const data = 1\nexport const process = 2\n' })
  assertPassed(run(root, 'no-generic-names.mjs'))
})

test('non-source and exempt files are not linted', () => {
  assertPassed(
    names({
      'docs/utils.md': 'x\n',
      'test/data.json': '{}\n',
      'types/manager.d.ts': 'export declare const data: number\n',
      'test/fixtures/handler.mjs': 'export const data = 1\n',
      'vendor/utils.js': 'export const data = 1\n'
    })
  )
})

test('a broken name lint reports and lets the commit through', () => {
  const outside = mkdtempSync(join(tmpdir(), 'keel-norepo-'))
  mkdirSync(join(outside, '.githooks'))
  copyFileSync(join(hooks, 'no-generic-names.mjs'), join(outside, '.githooks', 'no-generic-names.mjs'))
  const result = run(outside, 'no-generic-names.mjs')
  assert.equal(result.code, 0)
  assert.match(result.output, /could not run/)
})

test('through the real pre-commit, a generic name blocks and --no-verify still passes', () => {
  const root = sandbox()
  git(root, 'config', 'core.hooksPath', '.githooks')
  stage(root, { 'src/utils.mjs': 'export const ok = 1\n' })
  assert.throws(() => git(root, 'commit', '--quiet', '-m', 'first'), /say nothing a search can find/)
  git(root, 'commit', '--quiet', '--no-verify', '-m', 'escape hatch')
  assert.match(git(root, 'log', '--oneline'), /escape hatch/)
})
