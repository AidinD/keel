import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fileURLToPath } from 'node:url'

import {
  MIN_TERM,
  PERVASIVE_MIN_FILES,
  PERVASIVE_MIN_HITS,
  addedLines,
  alreadyInRepo,
  checkOutgoing,
  checkText,
  findTerms,
  outgoingDiff,
  outgoingMessages,
  parseMessages,
  partitionHits,
  privateTerms,
  publishedBaseline,
  report
} from '../src/privacy/index.mjs'

const keelRoot = fileURLToPath(new URL('..', import.meta.url))
const HOOKS = join(keelRoot, 'hooks')

/*
 * The guard that replaced a rule.
 *
 * On 2026-08-25 a real colleague's first name, a real project name and a real
 * product name reached a public repository through test fixtures and code
 * comments. There had been a rule against it in a project document and in an
 * agent's memory, and it was broken fifteen times in one evening by somebody who
 * had read it. What follows is the reason the terms are derived rather than
 * listed, and the reason the matching is deliberately narrow.
 */

test('a leak is found on the line that adds it, not on the line that removes it', () => {
  const diff = [
    '--- a/test/fixture.mjs',
    '+++ b/test/fixture.mjs',
    '-  name: "Realperson"',
    '+  name: "Invented"',
    '--- a/README.md',
    '+++ b/README.md',
    '+  Realperson works on Realproject'
  ].join('\n')

  const added = addedLines(diff)
  assert.deepEqual(
    added.map((a) => a.file),
    ['test/fixture.mjs', 'README.md']
  )
  const hits = added.flatMap((line) => findTerms(line.text, ['Realperson', 'Realproject']))
  assert.equal(hits.length, 2, 'the removal is the fix and must not be reported as the problem')
})

test('matching is on whole words, so a name inside a longer word is not a hit', () => {
  // Meta is a real product name and also the first four letters of metadata. A
  // guard that cries wolf is bypassed with --no-verify inside a week.
  assert.deepEqual(findTerms('parsing the metadata here', ['Meta']), [])
  assert.equal(findTerms('shipped to Meta today', ['Meta']).length, 1)
})

test('and is case-insensitive, because a fixture id is lowercase and leaks the same', () => {
  assert.equal(findTerms('const id = "realperson"', ['Realperson']).length, 1)
})

test('short terms are skipped, and the floor is stated rather than hidden', () => {
  // "Bo" or "Ida" would match every third line of ordinary prose. This is the
  // one case the guard cannot cover, and saying so beats a guard nobody trusts.
  assert.ok(MIN_TERM >= 4)
})

test('the terms come from the private data, not from a list in any repository', () => {
  // A file naming every colleague, committed to the repository it protects, IS
  // the leak. So the source is the store the apps already keep outside the tree.
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-'))
  try {
    mkdirSync(join(dir, 'tend', 'events'), { recursive: true })
    writeFileSync(
      join(dir, 'tend', 'events', 'host-app.jsonl'),
      [
        JSON.stringify({ op: 'people.create', p: { id: 'p1', name: 'Invented Personson' } }),
        JSON.stringify({ op: 'projects.create', p: { id: 'j1', name: 'Madeupproject' } }),
        JSON.stringify({ op: 'touches.create', p: { id: 't1', note: 'ordinary prose here' } }),
        'half a line written during a sync {'
      ].join('\n')
    )
    mkdirSync(join(dir, 'nib'), { recursive: true })
    writeFileSync(
      join(dir, 'nib', 'index.json'),
      JSON.stringify({ categories: [{ name: 'Team', subs: [{ name: 'Anotherperson' }] }] })
    )

    process.env.TEND_DATA_DIR = join(dir, 'tend')
    process.env.NIB_DATA_DIR = join(dir, 'nib')
    // Pointed at an empty directory on purpose. Without this the handoff-topic
    // source falls back to the real meta home and this test reads the machine's
    // own private subjects - which is both a leak into the test output and a
    // result that changes when somebody files a handoff. Every data source here
    // needs its seam set, and this one is a third.
    process.env.HELM_META_HOME = join(dir, 'no-meta-home')

    const { terms, sources } = privateTerms()

    assert.ok(terms.includes('Invented'), 'a first name is a term on its own')
    assert.ok(terms.includes('Personson'), 'and so is a surname')
    assert.ok(terms.includes('Madeupproject'))
    assert.ok(terms.includes('Anotherperson'), 'Nib folder names count too')
    assert.ok(!terms.includes('Team'), 'the apps own vocabulary is not a leak')
    assert.ok(
      !terms.some((t) => t.toLowerCase() === 'prose'),
      'only names are read, or ordinary words would flood this'
    )
    assert.equal(sources.length, 2, 'and it says where it learned them')
  } finally {
    delete process.env.TEND_DATA_DIR
    delete process.env.NIB_DATA_DIR
    delete process.env.HELM_META_HOME
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a private SUBJECT is a term too, not only a private name', () => {
  /*
   * The gap that let a real leak through on 2026-09-03. Every other source here
   * finds a NAME - a person, a project, a product - and a public repository
   * turned out to be carrying the other kind of private thing: what somebody's
   * life is about. Illustrative examples and test fixtures had been drawn from
   * one person's actual subjects, so a reader could read off their hobbies,
   * their health habits and the fact they were job-hunting. The guard reported
   * that push clean, and it was right to: it knew thirty names and no subjects.
   *
   * A handoff store keyed by topic is the missing roster - one file per durable
   * subject, already outside every repository.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-topics-'))
  try {
    mkdirSync(join(dir, '.helm', 'handoffs', 'superseded'), { recursive: true })
    writeFileSync(join(dir, '.helm', 'handoffs', 'model-trains.md'), '# notes\n')
    writeFileSync(join(dir, '.helm', 'handoffs', 'bikupor.md'), '# notes\n')
    writeFileSync(join(dir, '.helm', 'handoffs', 'notes.md'), '# vocabulary, not a subject\n')
    writeFileSync(join(dir, '.helm', 'handoffs', 'not-a-handoff.txt'), 'ignored\n')

    process.env.HELM_META_HOME = dir
    process.env.TEND_DATA_DIR = join(dir, 'no-tend')
    process.env.NIB_DATA_DIR = join(dir, 'no-nib')

    const { terms, sources } = privateTerms()

    assert.ok(terms.includes('model-trains'), 'a filed subject is a term')
    assert.ok(terms.includes('bikupor'), 'a single-word subject counts as well')
    assert.ok(!terms.includes('not-a-handoff'), 'only the markdown files are subjects')
    assert.ok(!terms.includes('notes'), "and the apps' own vocabulary is still not a leak")

    /*
     * The one that matters most, and the reason this source is kept whole.
     * Splitting `model-trains` into words contributes `model`, which
     * appears in ordinary prose and in identifiers - the same mistake this
     * module already made once with Nib folder names, where reading every word
     * produced 284 hits in one repository and not one of them was a leak. A
     * guard that cries wolf is bypassed within a week.
     */
    assert.ok(
      !terms.some((t) => t.toLowerCase() === 'trains' || t.toLowerCase() === 'model'),
      'a subject is NOT split into words, or an ordinary word would flood every scan'
    )
    assert.ok(
      sources.some((s) => s.includes('handoffs') && s.includes('3 topics')),
      `and it says where the subjects came from (${JSON.stringify(sources)})`
    )
  } finally {
    delete process.env.HELM_META_HOME
    delete process.env.TEND_DATA_DIR
    delete process.env.NIB_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a hyphenated subject is found even when a file extension follows it', () => {
  /*
   * The second half of the same leak, and the sharper half: the term was already
   * in the list and the guard still passed the push.
   *
   * findTerms deliberately treats a dot or hyphen as INSIDE a name so that a
   * product named after a common word does not match `import.meta`. The leaked
   * line wrote the subject slug followed by `.md`, which is exactly that case -
   * so the boundary rule refused to break there and the hit never happened.
   *
   * That rule is an argument about a single short word. It does not transfer to
   * a term that is already several words, and applying it to those cost the
   * leak. Both directions are asserted here, because relaxing it too far brings
   * back the 44-hits-none-of-them-a-leak result that motivated it.
   */
  const subject = ['model-trains']
  assert.equal(
    findTerms('writeFileSync(join(d, "handoffs", "model-trains.md"), x)', subject).length,
    1,
    'the real leaked line is flagged - a slug followed by .md'
  )
  assert.equal(
    findTerms('the model-trains-log variant', subject).length,
    1,
    'and so is a variant of the same subject'
  )
  assert.equal(findTerms('a note about model-trains.', subject).length, 1, 'and one at the end of a sentence')

  // And the single-word protection is untouched - each of these cost a real
  // false-positive storm before the boundary rule existed.
  assert.deepEqual(findTerms('const here = dirname(fileURLToPath(import.meta.url))', ['Meta']), [])
  assert.deepEqual(findTerms('const row_meta = 1', ['Meta']), [])
  assert.deepEqual(findTerms('.row-meta { color: red }', ['Meta']), [])
  assert.deepEqual(findTerms('const metadata = compute()', ['Meta']), [])
})

test('text can be checked BEFORE it is committed, not only before it is pushed', () => {
  /*
   * A push is not the only way content enters a repository. An application can generate a file
   * and commit it on the user's behalf - a session tool that saves a handoff note into whichever
   * repository the session is rooted in, and commits it itself, was the case that prompted this.
   * By the time the push gate sees such a file the content is already in local history, so the
   * fix is a rewrite rather than simply not writing it.
   *
   * Refusing before the commit costs a warning. Refusing at the push costs a history rewrite.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-checktext-'))
  try {
    mkdirSync(join(dir, 'repo'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: join(dir, 'repo') })
    mkdirSync(join(dir, 'meta', '.helm', 'handoffs'), { recursive: true })
    writeFileSync(join(dir, 'meta', '.helm', 'handoffs', 'model-trains.md'), 'notes')

    process.env.HELM_META_HOME = join(dir, 'meta')
    process.env.TEND_DATA_DIR = join(dir, 'no-tend')
    process.env.NIB_DATA_DIR = join(dir, 'no-nib')

    const bad = checkText({
      text: 'picked up where the model-trains session left off',
      cwd: join(dir, 'repo'),
      label: 'HANDOFF.md'
    })
    assert.equal(bad.checked, true, 'a repository whose visibility cannot be read is treated as public')
    assert.equal(bad.hits.length, 1, `the private subject is found in text that has not been written yet (${JSON.stringify(bad.hits)})`)
    assert.equal(bad.hits[0].term, 'model-trains')
    assert.equal(bad.hits[0].file, 'HANDOFF.md', 'and the caller can say WHICH file it refused, not just that it refused')

    const fine = checkText({
      text: 'reconciled the stale records and wrote the test',
      cwd: join(dir, 'repo'),
      label: 'HANDOFF.md'
    })
    assert.equal(fine.checked, true)
    assert.deepEqual(fine.hits, [], 'ordinary content is not refused - a guard that blocks everything is turned off')
  } finally {
    delete process.env.HELM_META_HOME
    delete process.env.TEND_DATA_DIR
    delete process.env.NIB_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkText says it did NOT check rather than reporting a clean result it cannot back', () => {
  /*
   * The difference between "nothing private in this" and "I could not read the private data"
   * is the whole value of the report. Collapsing them into an empty hit list is how a guard
   * that has quietly stopped working goes on being trusted for months.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-checktext-blind-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    process.env.HELM_META_HOME = join(dir, 'nothing')
    process.env.TEND_DATA_DIR = join(dir, 'nothing')
    process.env.NIB_DATA_DIR = join(dir, 'nothing')

    const blind = checkText({ text: 'anything at all', cwd: dir })
    assert.equal(blind.checked, false, 'with no private data readable it reports that it did not check')
    assert.match(blind.why, /nothing to compare against/, `and says why in words (${blind.why})`)
    assert.deepEqual(blind.hits, [], 'and finds nothing, which on its own would have looked like a pass')
  } finally {
    delete process.env.HELM_META_HOME
    delete process.env.TEND_DATA_DIR
    delete process.env.NIB_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a malformed line is skipped rather than taking the whole check down', () => {
  // Dropbox writes half a line mid-sync. Every other reader in this suite
  // skips those; a guard that throws on one is a guard that gets disabled.
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-bad-'))
  try {
    mkdirSync(join(dir, 'events'), { recursive: true })
    writeFileSync(join(dir, 'events', 'host-app.jsonl'), '{"op":"people.create","p":{"nam')
    process.env.TEND_DATA_DIR = dir
    assert.doesNotThrow(() => privateTerms())
  } finally {
    delete process.env.TEND_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the report names the term and the file, and says how to proceed', () => {
  const text = report({
    checked: true,
    why: 'public',
    sources: ['somewhere'],
    terms: 3,
    hits: [{ file: 'test/a.mjs', term: 'Invented', text: 'name: "Invented"' }]
  })
  assert.match(text, /test\/a\.mjs/)
  assert.match(text, /Invented/)
  assert.match(text, /--no-verify/, 'a guard with no way past it gets disabled rather than obeyed')
})

test('punctuation inside an identifier is not a word break', () => {
  // The first version treated a dot and a hyphen as boundaries, so a project
  // named after an HTML tag matched `import.meta`, `.row-meta` and `row_meta` in
  // every file in the suite: 284 hits in one repository, none a leak. A guard
  // that noisy gets ignored, which is worse than not having it.
  assert.deepEqual(findTerms('const here = dirname(fileURLToPath(import.meta.url))', ['Meta']), [])
  assert.deepEqual(findTerms('.row-meta { color: red }', ['Meta']), [])
  assert.deepEqual(findTerms('const row_meta = 1', ['Meta']), [])
  assert.equal(findTerms('shipped it to Meta today', ['Meta']).length, 1, 'a real mention still lands')
})

test('a folder named Ownership does not protect the word "ownership"', () => {
  /*
   * The fourth of these, found the same way as the other three: a push refused over three
   * lines of ordinary English in an orchestrator whose whole subject is which tier owns a
   * piece of work - "a mate continues its own crew", "rather than on ownership". The same
   * word had already been logged as a false positive across every hit of a full audit pass
   * before it ever blocked anything.
   *
   * The control matters more than the assertion here: without it this passes against a
   * derivation that returns nothing at all, which is what a broken guard looks like.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-ownership-'))
  try {
    writeFileSync(
      join(dir, 'index.json'),
      JSON.stringify({
        categories: [{ name: 'Documents', subs: [{ name: 'Ownership' }, { name: 'Testperson' }] }]
      })
    )
    process.env.NIB_DATA_DIR = dir
    process.env.TEND_DATA_DIR = join(dir, 'nothing-here')
    const { terms } = privateTerms()
    const lower = terms.map((t) => t.toLowerCase())
    assert.equal(lower.includes('ownership'), false, 'an everyday word became a protected term')
    assert.equal(lower.includes('testperson'), true, 'a real name stopped being protected')
  } finally {
    delete process.env.NIB_DATA_DIR
    delete process.env.TEND_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a folder named Decisions does not protect the word "decisions"', () => {
  /*
   * Found the way the Conversations one was: a push refused over a JSON schema
   * whose property is, correctly, `decisions` - in a suite where every project
   * keeps a DECISIONS.md and the word is in prose, field names and commit
   * messages constantly.
   *
   * Through the environment, because that is the only seam `privateTerms` has -
   * the note above this test's neighbour explains what happens to anyone who
   * passes directories as arguments instead.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-decisions-'))
  try {
    writeFileSync(
      join(dir, 'index.json'),
      JSON.stringify({
        categories: [{ name: 'Documents', subs: [{ name: 'Decisions' }, { name: 'Testperson' }] }]
      })
    )
    process.env.NIB_DATA_DIR = dir
    process.env.TEND_DATA_DIR = join(dir, 'nothing-here')
    const { terms } = privateTerms()
    const lower = terms.map((t) => t.toLowerCase())
    assert.equal(lower.includes('decisions'), false, 'an everyday word became a protected term')
    // The control, without which this passes against a derivation returning
    // nothing at all.
    assert.equal(lower.includes('testperson'), true, 'a real name stopped being protected')
  } finally {
    delete process.env.NIB_DATA_DIR
    delete process.env.TEND_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a folder named after an everyday word is not turned into a term', () => {
  /*
   * A notes folder called Conversations, in an app whose subject is
   * conversations. It sat in ninety-three lines of already-published source
   * before it was ever flagged - the guard reads changed lines only, so it went
   * unnoticed until one of those lines was edited, and then it blocked a push
   * over prose that was already public.
   *
   * The allow-list is the honest answer and it is an admission, not a fix: those
   * names are not protected. A guard that fires on a word this common is pushed
   * past with --no-verify as a habit, and then it protects nothing at all.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-everyday-'))
  try {
    writeFileSync(
      join(dir, 'index.json'),
      JSON.stringify({
        categories: [
          { name: 'Practice', subs: [{ name: 'Conversations' }, { name: 'Onewordname' }] }
        ]
      })
    )
    // Through the environment, which is the only seam there is - and the reason
    // it matters here rather than being a detail: the first version of this test
    // passed the directories as arguments, which `privateTerms` ignores, so it
    // silently read the real notebook on this machine. A test that reads real
    // private data to check a privacy guard is its own small joke.
    process.env.NIB_DATA_DIR = dir
    process.env.TEND_DATA_DIR = join(dir, 'nothing-here')
    const { terms } = privateTerms()
    const lower = terms.map((t) => t.toLowerCase())
    assert.equal(lower.includes('conversations'), false, 'an everyday word became a protected term')
    // The control. Without it the assertion above passes just as well when the
    // derivation is broken and returns nothing at all.
    assert.equal(lower.includes('onewordname'), true, 'a real name stopped being protected')
  } finally {
    delete process.env.NIB_DATA_DIR
    delete process.env.TEND_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a Nib folder named Read does not refuse an ordinary technical sentence using the word "read"', () => {
  /*
   * The measured false positive that motivated the fix. `Read` is derived as a private term
   * because it is a Nib sub-folder name, and it is also ordinary English. Run with
   * word-boundary matching against keel's own tracked source (the same measurement
   * scripts/audit-private-terms.mjs performs), it is the only one of the 43 derived terms that
   * hits anything at all - over a hundred times, every one of them ordinary prose ("read the
   * file", "already read", "the read path") rather than a leak.
   *
   * keel is protected today only because that many hits make the term "pervasive" (see
   * PERVASIVE_MIN_HITS / PERVASIVE_MIN_FILES in check.mjs) - a NEW document in a repository
   * that has never used the word gets no such protection, and this is the reproduction: a
   * brand-new repository, one file, one ordinary sentence, no pervasiveness to hide behind.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-read-'))
  const repo = join(dir, 'repo')
  try {
    mkdirSync(join(dir, 'nib'), { recursive: true })
    writeFileSync(
      join(dir, 'nib', 'index.json'),
      JSON.stringify({
        categories: [{ name: 'Documents', subs: [{ name: 'Read' }, { name: 'Testperson' }] }]
      })
    )
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })

    process.env.NIB_DATA_DIR = join(dir, 'nib')
    process.env.TEND_DATA_DIR = join(dir, 'no-tend')
    process.env.HELM_META_HOME = join(dir, 'no-meta-home')

    const { terms } = privateTerms()
    assert.ok(terms.includes('Testperson'), 'the control: a real name is still derived')

    const result = checkText({
      text: 'Open the config file, read the first line, and stop once the header is read.',
      cwd: repo,
      label: 'NOTES.md'
    })
    assert.equal(result.checked, true)
    assert.deepEqual(
      result.hits,
      [],
      'a folder name that is also ordinary English must not refuse ordinary prose in a repository with no history to protect it'
    )

    // And the control the other way: a genuine private name, in the same kind of sentence and
    // the same fresh, non-pervasive repository, is still refused - this is not passing because
    // the check stopped working.
    const stillCaught = checkText({
      text: 'Testperson reviewed the change before it shipped.',
      cwd: repo,
      label: 'NOTES.md'
    })
    assert.equal(stillCaught.hits.length, 1, 'a real name is still caught under the same conditions')
    assert.equal(stillCaught.hits[0].term, 'Testperson')
  } finally {
    delete process.env.NIB_DATA_DIR
    delete process.env.TEND_DATA_DIR
    delete process.env.HELM_META_HOME
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a multi-word Nib folder is a book, not a person', () => {
  // "Manager's Path" split into words contributed `Path`, which is in almost
  // every source file ever written. Sub-folders only, and only single words.
  const dir = mkdtempSync(join(tmpdir(), 'keel-privacy-books-'))
  try {
    writeFileSync(
      join(dir, 'index.json'),
      JSON.stringify({
        categories: [
          {
            name: 'Books',
            subs: [{ name: "Somebody's Long Book Title" }, { name: 'Onewordname' }]
          }
        ]
      })
    )
    process.env.NIB_DATA_DIR = dir
    process.env.TEND_DATA_DIR = join(dir, 'nothing-here')
    const { terms } = privateTerms()
    assert.ok(terms.includes('Onewordname'), 'a name-shaped folder is still a term')
    assert.ok(!terms.includes('Title'), 'a book title must not contribute ordinary words')
    assert.ok(!terms.includes('Book'))
  } finally {
    delete process.env.NIB_DATA_DIR
    delete process.env.TEND_DATA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

/*
 * The half a diff cannot show.
 *
 * GITHUB-PUSH.md has warned about this since it was written: "Scrubbing file contents does
 * not scrub commit messages, and the usual verification cannot see them. `git log -S`
 * searches diffs, so a term that exists only in a message returns zero hits and the repo
 * looks clean." An employer's domain reached a public repository exactly that way.
 *
 * The guard had the same blind spot. Found on 2026-09-01, in a public repo carrying a private
 * first name in sixteen files AND in two commit messages: the check read `git diff` and only
 * `git diff`, so it could see the first kind and never the second. Half a guard reads as a
 * whole one, which is worse than none - a clean report is what somebody acts on.
 */

test('a commit message is parsed whole, blank lines and all', () => {
  // \x1f between sha and body, \x1e between commits. A message contains newlines and blank
  // lines, so anything that splits on those loses the body after the first paragraph - which
  // is exactly where the explanation, and the name, tend to be.
  const raw = [
    'aaaaaaaaaaaa\x1fSubject line\n\nA body paragraph naming Someone.\n\x1e',
    'bbbbbbbbbbbb\x1fAnother subject\n\x1e'
  ].join('\n')
  const parsed = parseMessages(raw)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].sha, 'aaaaaaaaaaaa')
  assert.match(parsed[0].text, /A body paragraph naming Someone\./)
  assert.equal(parsed[1].sha, 'bbbbbbbbbbbb')
})

test('an empty log is no commits rather than one empty commit', () => {
  assert.deepEqual(parseMessages(''), [])
  assert.deepEqual(parseMessages('\n\n'), [])
})

test('a term in a message body is found, which is the case a diff can never carry', () => {
  const parsed = parseMessages('cccccccccccc\x1fFix the thing\n\nSpotted while pairing with Karlsson.\n\x1e')
  const hits = findTerms(parsed[0].text, ['Karlsson'])
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /pairing with Karlsson/)
})

test('the report tells somebody a message needs a rebase, not an edit', () => {
  // Being told "rename it and push again" when the only hit is in a message sends somebody
  // through a working tree that is already clean, and then they conclude the guard is wrong.
  const text = report({
    checked: true,
    why: 'public',
    sources: ['somewhere'],
    terms: 1,
    hits: [{ file: 'commit abc12345 (message)', term: 'Karlsson', text: 'pairing with Karlsson', kind: 'message' }]
  })
  assert.match(text, /COMMIT MESSAGE/)
  assert.match(text, /--amend|rebase/)
  // And it says why the usual check could not have found it.
  assert.match(text, /log -S/)
})

test('a file-only hit is not told to rebase anything', () => {
  const text = report({
    checked: true,
    why: 'public',
    sources: ['somewhere'],
    terms: 1,
    hits: [{ file: 'src/x.js', term: 'Karlsson', text: 'const owner = "Karlsson"', kind: 'file' }]
  })
  assert.doesNotMatch(text, /COMMIT MESSAGE/)
  assert.match(text, /Rename them and push again/)
})

test('outgoingMessages reads real commits, including a body below the subject', () => {
  const repo = mkdtempSync(join(tmpdir(), 'keel-privacy-msg-'))
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  try {
    git('init', '-q')
    git('config', 'user.email', 'p@p')
    git('config', 'user.name', 'p')
    writeFileSync(join(repo, 'a.txt'), 'nothing private here\n')
    git('add', '-A')
    // The name is ONLY in the message. The diff is clean, which is the whole point.
    git('commit', '-q', '-m', 'Tidy the thing\n\nAgreed this with Karlsson before starting.')

    const messages = outgoingMessages(repo)
    assert.ok(messages.length >= 1, 'a commit was read')
    const all = messages.map((m) => m.text).join('\n')
    assert.match(all, /Agreed this with Karlsson/)

    // And prove the diff really is clean, so this is not passing for the wrong reason.
    // Against the empty tree, because there is only one commit and HEAD~1 does not exist -
    // the first version asked for it and failed on its own setup rather than on the code.
    const empty = execFileSync('git', ['-C', repo, 'hash-object', '-t', 'tree', '/dev/null'], {
      encoding: 'utf8'
    }).trim()
    const diff = execFileSync('git', ['-C', repo, 'diff', '--unified=0', empty, 'HEAD'], {
      encoding: 'utf8'
    })
    assert.doesNotMatch(diff, /Karlsson/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a name at the end of a sentence is found, which it was not until 2026-09-01', () => {
  /*
   * The hole that mattered most, and it was in the boundary rule rather than in
   * anything grand. A dot counted as part of a word, so `with Karlsson.` matched
   * nothing while `with Karlsson said` matched - and a name before a full stop is
   * the single most ordinary way a person appears in prose or a commit message.
   * The guard was blind to the common case and sharp on the rare one.
   *
   * Both directions are asserted, because the fix is only worth having if the
   * noise it was protecting against stays gone: 284 false hits in one repository
   * is what made the dot a word character in the first place.
   */
  const found = [
    'pairing with Karlsson.',
    'Karlsson, who reviewed it',
    'with Karlsson!',
    'see Karlsson (the reviewer)',
    '- Karlsson',
    'trailing off with Karlsson...'
  ]
  for (const line of found) {
    assert.equal(findTerms(line, ['Karlsson']).length, 1, `should have found it in: ${line}`)
  }

  const quiet = ['karlsson.js', 'some-karlsson', 'row_karlsson', 'karlssonberg', 'x.karlsson.y']
  for (const line of quiet) {
    assert.deepEqual(findTerms(line, ['Karlsson']), [], `should have stayed quiet on: ${line}`)
  }

  // The original noise cases, unchanged - the reason the rule exists at all.
  assert.deepEqual(findTerms('const here = dirname(fileURLToPath(import.meta.url))', ['Meta']), [])
  assert.deepEqual(findTerms('.row-meta { color: red }', ['Meta']), [])
  assert.equal(findTerms('shipped it to Meta.', ['Meta']).length, 1, 'and the sentence-final case works for any term')
})

/*
 * The fifth exception, and the rule that replaces the first four.
 *
 * Four times a push was refused over a word that was already in the repository hundreds of
 * times - `meta`, `conversation`, `decisions`, `ownership` - and each time the fix was to add
 * that word to a hand-maintained list AFTER it had cost a push. The obvious generalisation,
 * "drop common English words", does not work: `meta` is jargon and `ownership` is not a
 * frequent word, so a frequency list would have caught none of them.
 *
 * What the four actually share is written in `conversation`'s own note: "It appeared
 * ninety-three times in already-published source before it was ever flagged." They are the
 * CODEBASE'S OWN VOCABULARY. That is measurable, so it is measured instead of listed.
 *
 * The dangerous half is the one these checks care most about: a genuine name that is already
 * public a hundred times must still be REPORTED. Refusing the hundred-and-first occurrence
 * protects nothing, but going quiet about it would hide a real leak - which is the one thing
 * this file must never do.
 */

test('a word the repository already uses everywhere is not something this gate can guard', () => {
  /*
   * Measured against what the remote publishes, which is why this builds a remote and pushes
   * to it. The version of this test that counted against HEAD passed just as happily on
   * content that had never left the machine, and that was the false pass.
   */
  const { dir, work, git } = repoWithRemote('keel-pervasive-')
  try {
    // The codebase's own vocabulary: spread across files, the way a subject word is.
    for (const n of [1, 2, 3, 4]) {
      writeFileSync(join(work, `module${n}.js`), Array.from({ length: 5 }, (_, i) => `// ownership rule ${i}`).join('\n'))
    }
    // A real name, mentioned once. This is the control: without it, a lookup that called
    // everything pervasive would pass every assertion above it.
    writeFileSync(join(work, 'fixture.js'), 'const who = "Testperson"\n')
    // A name repeated inside ONE file. Occurrences alone would call this vocabulary; it is
    // a leak, and the file count is what tells the two apart.
    writeFileSync(join(work, 'leak.js'), Array.from({ length: 20 }, () => 'Realperson').join('\n'))
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', '-u', 'origin', 'main')

    const remote = publishedBaseline(work)
    assert.ok(remote.ref, `the remote branch is the baseline (${remote.why})`)

    const vocabulary = alreadyInRepo(work, 'ownership', remote.ref)
    assert.equal(vocabulary.pervasive, true, 'a word across four files and twenty lines is the codebase talking about itself')
    assert.ok(vocabulary.count >= PERVASIVE_MIN_HITS, `counted ${vocabulary.count} occurrences`)
    assert.ok(vocabulary.files >= PERVASIVE_MIN_FILES, `across ${vocabulary.files} files`)

    assert.equal(alreadyInRepo(work, 'Testperson', remote.ref).pervasive, false, 'a name mentioned once is still guardable')
    assert.equal(
      alreadyInRepo(work, 'Realperson', remote.ref).pervasive,
      false,
      'twenty occurrences in ONE file is a leak, not vocabulary - both thresholds have to be met'
    )
    assert.equal(alreadyInRepo(work, 'Neverwritten', remote.ref).pervasive, false, 'a word that is not there at all is not pervasive')

    // The teeth stay in when there is no baseline to discount against. A caller that resolves
    // nothing gets a gate that guards everything, never one that guards nothing.
    assert.equal(alreadyInRepo(work, 'ownership', null).pervasive, false, 'no baseline, no discount')
    assert.equal(alreadyInRepo(work, 'ownership').pervasive, false, 'and the same when the argument is simply left out')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a pervasive term stops blocking but is still reported', () => {
  const hits = [
    { file: 'src/a.js', term: 'ownership', text: 'rather than on ownership.', kind: 'file' },
    { file: 'commit abc12345 (message)', term: 'ownership', text: 'Ownership applies', kind: 'message' },
    { file: 'src/b.js', term: 'Testperson', text: 'const who = "Testperson"', kind: 'file' }
  ]
  const split = partitionHits(hits, (term) =>
    term === 'ownership' ? { pervasive: true, count: 93, files: 12 } : { pervasive: false, count: 0, files: 0 }
  )

  assert.deepEqual(
    split.hits.map((h) => h.term),
    ['Testperson'],
    'only the guardable term still refuses the push'
  )
  // The half that matters most. Dropping these silently is how a guard hides a real leak.
  assert.equal(split.published.length, 2, 'both pervasive hits are kept and reported, not discarded')
  assert.deepEqual(split.pervasive, [{ term: 'ownership', pervasive: true, count: 93, files: 12 }], 'with the count, so the reader can judge')

  // A push carrying ONLY pervasive terms must not be refused - and must not go quiet either.
  const onlyPervasive = partitionHits(hits.slice(0, 2), () => ({ pervasive: true, count: 93, files: 12 }))
  assert.equal(onlyPervasive.hits.length, 0, 'nothing left to block on')
  assert.equal(onlyPervasive.published.length, 2, 'but the reader is still told what is in there')

  // And the reverse: a lookup that finds nothing must change nothing.
  const nothingKnown = partitionHits(hits, () => ({ pervasive: false, count: 0, files: 0 }))
  assert.equal(nothingKnown.hits.length, 3, 'with no pervasive terms the gate keeps all its teeth')
  assert.equal(nothingKnown.published.length, 0, 'and reports nothing as already-published')
})

test('the hook reports a pervasive term without refusing the push', () => {
  /*
   * Source-level, because reaching this for real needs a public remote and an outgoing push.
   * What is pinned is the decision: the report runs BEFORE the exit-0 clean path, so a push
   * that is otherwise clean still says what it carried, and nothing in that branch exits 1.
   */
  const hook = readFileSync(join(HOOKS, 'no-private-names.mjs'), 'utf8')
  const reportAt = hook.indexOf('result.pervasive')
  const cleanExit = hook.indexOf('if (result.hits.length === 0)')
  assert.ok(reportAt > 0, 'the hook looks at the pervasive terms at all')
  assert.ok(reportAt < cleanExit, 'and reports them before the clean-push early exit, or an otherwise clean push says nothing')
  const between = hook.slice(reportAt, cleanExit)
  assert.equal(/process\.exit\(1\)/.test(between), false, 'reporting a pervasive term never refuses the push')
  assert.ok(/history/.test(between), 'and the message says what to do if it IS private - the history, not this push')
})

/*
 * The hole in the pervasiveness measure, and the case it let through.
 *
 * Pervasiveness was measured against HEAD. At pre-push time HEAD IS THE COMMIT BEING PUSHED,
 * so the content of the push counted as already being in the repository. A term introduced by
 * the very push under inspection, in enough files to clear both thresholds, was classified as
 * the codebase's own vocabulary and waved through - which is the one case the whole check
 * exists for.
 *
 * It happened. A session introduced a fixture name across three files in a single commit, the
 * name matched a derived private term, and the hook allowed the push into a public repository.
 * The follow-up commit could rename going forward but could not take it out of the history.
 *
 * The baseline has to be WHAT THE REMOTE ALREADY PUBLISHES. The tests below pin the three
 * halves of that: the false pass is gone, the behaviour that was deliberate survives, and a
 * branch with no published baseline fails towards blocking rather than towards passing.
 */

/**
 * A working repository with a bare remote beside it, and no private data in reach.
 *
 * A real remote rather than a stub, because the bug was a wrong TREE: anything that fakes the
 * git plumbing would have agreed with the broken version just as readily as with the fixed one.
 *
 * @param {string} prefix
 */
function repoWithRemote(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const remote = join(dir, 'remote.git')
  const work = join(dir, 'work')
  execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true })
  execFileSync('git', ['init', '-q', '-b', 'main', work], { windowsHide: true })
  const git = (...args) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8', windowsHide: true })
  git('config', 'user.email', 'test@keel.local')
  git('config', 'user.name', 'keel test')
  git('remote', 'add', 'origin', remote)
  return { dir, remote, work, git }
}

/**
 * The shape that clears both pervasiveness thresholds: spread across files, repeated in each.
 *
 * @param {string} root
 * @param {string} term
 * @param {number} files
 */
function spread(root, term, files = 4) {
  for (let n = 1; n <= files; n += 1) {
    writeFileSync(
      join(root, `fixture${n}.js`),
      Array.from({ length: 5 }, (_, i) => `const owner${i} = "${term}"`).join('\n')
    )
  }
}

/** The private data sources, pointed at nothing, so only the passed-in term is checked. */
function onlyExtraTerms(dir) {
  process.env.TEND_DATA_DIR = join(dir, 'no-tend')
  process.env.NIB_DATA_DIR = join(dir, 'no-nib')
  process.env.HELM_META_HOME = join(dir, 'no-meta')
}

function forgetPrivateData() {
  delete process.env.TEND_DATA_DIR
  delete process.env.NIB_DATA_DIR
  delete process.env.HELM_META_HOME
}

test('a term the PUSH itself makes pervasive is not "already public"', () => {
  const { dir, work, git } = repoWithRemote('keel-baseline-push-')
  try {
    // What the remote publishes, and it does not contain the term.
    writeFileSync(join(work, 'readme.md'), 'a repository about nothing in particular\n')
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', '-u', 'origin', 'main')

    // One commit, four files, twenty occurrences: past both thresholds in a single push.
    spread(work, 'Quenmark')
    git('add', '-A')
    git('commit', '-qm', 'add the fixtures')

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: work, extra: ['Quenmark'] })

    assert.equal(result.checked, true, 'a repository whose visibility cannot be read is treated as public')
    assert.deepEqual(
      result.pervasive ?? [],
      [],
      'the push under inspection is not evidence that the term was already published'
    )
    assert.ok(
      result.hits.some((hit) => hit.term === 'Quenmark'),
      `the term the push introduces still blocks it (${JSON.stringify(result)})`
    )
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a term the REMOTE already publishes everywhere is still waved through', () => {
  /*
   * The half that must survive the fix. Four pushes were refused over a word that was already
   * in the repository hundreds of times, and refusing the ninety-fourth occurrence of an
   * already-public word protects nothing. Fixing the false pass by deleting the pervasiveness
   * idea would have traded one broken gate for another.
   */
  const { dir, work, git } = repoWithRemote('keel-baseline-remote-')
  try {
    spread(work, 'Quenmark')
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', '-u', 'origin', 'main')

    // One more mention, in a push that is not what put the word there.
    writeFileSync(join(work, 'another.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'one more use of the same word')

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: work, extra: ['Quenmark'] })

    assert.equal(result.checked, true)
    assert.deepEqual(result.hits, [], 'a word the remote already publishes in force does not refuse the push')
    assert.equal(result.published?.length, 1, 'but it is still reported rather than dropped in silence')
    assert.equal(result.pervasive?.[0]?.term, 'Quenmark', 'with the count, so the reader can judge')
    assert.ok((result.pervasive?.[0]?.count ?? 0) >= PERVASIVE_MIN_HITS)
    assert.ok((result.pervasive?.[0]?.files ?? 0) >= PERVASIVE_MIN_FILES)
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a branch with no published baseline blocks rather than passes', () => {
  /*
   * A first push has no baseline at all, and that is the most dangerous moment rather than a
   * reason to relax: everything on the branch is new. The old measure got this exactly
   * backwards - with no remote it read HEAD, found the term everywhere in the very commits
   * about to leave, and called it vocabulary.
   */
  const dir = mkdtempSync(join(tmpdir(), 'keel-baseline-none-'))
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { windowsHide: true })
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true })
    git('config', 'user.email', 'test@keel.local')
    git('config', 'user.name', 'keel test')
    spread(dir, 'Quenmark')
    git('add', '-A')
    git('commit', '-qm', 'everything on this branch is new')

    // This used to be staged rather than committed, because the diff then fell back to the
    // working tree and a committed file was invisible - the workaround was the bug, and it is
    // pinned on its own further down. Committed now, which is the shape a push actually has.
    writeFileSync(join(dir, 'fixture5.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'one more')

    onlyExtraTerms(dir)
    const push = checkOutgoing({ cwd: dir, extra: ['Quenmark'] })
    assert.equal(push.checked, true)
    assert.deepEqual(push.pervasive ?? [], [], 'nothing is published yet, so nothing counts as already published')
    assert.ok(push.hits.some((hit) => hit.term === 'Quenmark'), `the push is refused (${JSON.stringify(push)})`)

    // Same question asked of text that has not been written yet, same answer.
    const text = checkText({ text: 'const owner = "Quenmark"', cwd: dir, extra: ['Quenmark'] })
    assert.equal(text.hits.length, 1, 'and a caller asking before the commit gets the same verdict')

    assert.equal(publishedBaseline(dir).ref, null, 'and there is no baseline to be had')
    // Said out loud, because otherwise a first push looks like a broken guard: the discount
    // that normally waves ordinary vocabulary through is gone, and nobody would know why.
    assert.match(report(push), /no baseline/, `the refusal explains itself (${report(push)})`)
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('only a ref the remote could have written counts as a baseline', () => {
  /*
   * The trap inside the obvious fix. "Use @{upstream}" is right until an upstream is a LOCAL
   * branch - `git branch --set-upstream-to=main feature` is an ordinary thing to type, and
   * `branch.feature.remote` is then `.` rather than a remote. A local branch can be sitting on
   * commits that have never left the machine, so trusting the symbolic name would rebuild the
   * same false pass one rung further up.
   */
  const { dir, work, git } = repoWithRemote('keel-baseline-ladder-')
  try {
    writeFileSync(join(work, 'readme.md'), 'the seed\n')
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', '-u', 'origin', 'main')
    // A clone gets origin/HEAD for free; a repository built with `git remote add` does not.
    git('remote', 'set-head', 'origin', 'main')
    const remoteTip = git('rev-parse', 'origin/main').trim()

    // Unpushed, and therefore not published however a branch points at it.
    writeFileSync(join(work, 'secret.js'), 'const who = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'not pushed')
    const localTip = git('rev-parse', 'HEAD').trim()

    git('checkout', '-q', '-b', 'feature')
    git('branch', '--set-upstream-to=main', 'feature')
    const resolved = publishedBaseline(work)
    assert.notEqual(resolved.ref, localTip, 'a local branch as an upstream is not a published baseline')
    assert.equal(resolved.ref, remoteTip, `it falls through to the remote's default branch (${resolved.why})`)

    // What a pre-push hook is handed on stdin: the remote ref and the sha the remote has.
    assert.equal(publishedBaseline(work, remoteTip).ref, remoteTip, 'a baseline the caller supplies is used as given')
    // And what it is handed when it is CREATING that ref, which means nothing is there.
    assert.equal(
      publishedBaseline(work, '0000000000000000000000000000000000000000').ref,
      remoteTip,
      'the all-zero sha means the remote ref does not exist, so it is ignored rather than trusted'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/*
 * The second hole, and the worse one.
 *
 * `outgoingDiff` decides WHAT IS LEAVING. Its range ladder ended in a bare `git diff HEAD`,
 * which compares the WORKING TREE against HEAD - and that is empty when everything is
 * committed. So a repository with no upstream, no `origin/HEAD` and fewer than twenty-one
 * commits produced an empty diff, and the gate reported a clean push it had never looked at.
 *
 * `outgoingMessages` ended in `git log -1`, which reads only the newest message, and both
 * ladders carried `HEAD~20..HEAD`, which silently drops everything older than the twentieth
 * commit.
 *
 * Worse than the pervasiveness false pass in three ways. It printed nothing, so there was no
 * line to notice. It needed no threshold to be cleared - any content at all went unseen. And
 * it lands on a FIRST PUSH TO A NEW REMOTE, which is both the moment the guard is meant to be
 * installed and the moment when every line in the repository is unreviewed.
 *
 * The fix is to ask publishedBaseline what the remote has, and when the answer is "nothing",
 * to diff against the EMPTY TREE rather than against the working tree. Nothing published means
 * the whole repository is outgoing, so the whole repository is what gets read.
 */

/**
 * A repository with no remote at all, which is where a guard is installed.
 *
 * @param {string} prefix
 */
function repoWithNoRemote(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { windowsHide: true })
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true })
  git('config', 'user.email', 'test@keel.local')
  git('config', 'user.name', 'keel test')
  return { dir, git }
}

test('a first push scans the whole repository, because nothing in it has been published', () => {
  /*
   * THE BUG, as small as it goes. One commit, no upstream, no origin/HEAD, a clean working
   * tree, and a private name sitting in a committed file. Every range in the old ladder failed
   * down to `git diff HEAD`, which compares the working tree against HEAD and is empty when
   * there is nothing uncommitted - so the check returned zero hits and the push went through
   * without anything having been read.
   */
  const { dir, git } = repoWithNoRemote('keel-firstpush-')
  try {
    writeFileSync(join(dir, 'fixture.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'the only commit')

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: dir, extra: ['Quenmark'] })

    assert.equal(result.checked, true)
    assert.equal(result.baseline?.ref, null, 'nothing is published from here')
    assert.ok(
      result.hits.some((hit) => hit.term === 'Quenmark' && hit.file === 'fixture.js'),
      `a committed file is outgoing when nothing is published (${JSON.stringify(result)})`
    )
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with nothing published, every commit message is outgoing - not only the newest', () => {
  /*
   * The mirror of the same fallback. `git log -1` reads one message, so a name in the message
   * of the first of three commits was invisible, and a commit message is the half no amount of
   * editing the working tree can fix.
   */
  const { dir, git } = repoWithNoRemote('keel-firstpush-msg-')
  try {
    writeFileSync(join(dir, 'a.js'), 'const a = 1\n')
    git('add', '-A')
    git('commit', '-qm', 'pairing with Quenmark on the loader')
    writeFileSync(join(dir, 'b.js'), 'const b = 2\n')
    git('add', '-A')
    git('commit', '-qm', 'second')
    writeFileSync(join(dir, 'c.js'), 'const c = 3\n')
    git('add', '-A')
    git('commit', '-qm', 'third')

    const messages = outgoingMessages(dir)
    assert.equal(messages.length, 3, `all three commits are outgoing (${JSON.stringify(messages.map((m) => m.text))})`)

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: dir, extra: ['Quenmark'] })
    const message = result.hits.find((hit) => hit.kind === 'message')
    assert.ok(message, `the oldest message is read too (${JSON.stringify(result.hits)})`)
    assert.equal(message.term, 'Quenmark')
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('more than twenty outgoing commits are all read, not the most recent twenty', () => {
  /*
   * `HEAD~20..HEAD` was a guess at "recent" standing in for a baseline nobody had resolved.
   * Twenty-one outgoing commits is not exotic - a branch worked on for an afternoon gets
   * there - and everything older than the twentieth was dropped without a word. With the
   * baseline resolved properly the rung has nothing left to do, so it is gone: either the
   * remote has a ref, and that ref is the left side, or it has none, and the empty tree is.
   */
  const { dir, git } = repoWithNoRemote('keel-twenty-')
  try {
    writeFileSync(join(dir, 'early.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'the first commit mentions Quenmark in its message too')
    for (let n = 2; n <= 25; n += 1) {
      writeFileSync(join(dir, 'churn.js'), `let churn = ${n}\n`)
      git('add', '-A')
      git('commit', '-qm', `ordinary commit ${n}`)
    }
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '25', 'more than twenty commits are outgoing')

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: dir, extra: ['Quenmark'] })

    assert.ok(
      result.hits.some((hit) => hit.kind === 'file' && hit.file === 'early.js'),
      `the file from the first commit is still outgoing (${JSON.stringify(result.hits)})`
    )
    assert.ok(
      result.hits.some((hit) => hit.kind === 'message'),
      `and so is the message of the first commit (${JSON.stringify(result.hits)})`
    )
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a push bigger than a megabyte is read rather than silently abandoned', () => {
  /*
   * Found while fixing the fallback above, and independent of it. Neither git read set
   * `maxBuffer`, and node's default is one megabyte: a larger diff threw ENOBUFS, which the
   * ladder caught and treated exactly like "this range does not exist", falling through to the
   * empty working-tree diff. A push of any size at all was therefore unchecked, on a branch
   * with a perfectly good upstream. Same silent-empty-diff failure, a different way in.
   */
  const { dir, work, git } = repoWithRemote('keel-bigdiff-')
  try {
    writeFileSync(join(work, 'readme.md'), 'the seed\n')
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', '-u', 'origin', 'main')

    // Comfortably past node's one-megabyte default, in ordinary text lines.
    writeFileSync(join(work, 'bulk.js'), Array.from({ length: 60000 }, (_, i) => `const filler${i} = ${i}`).join('\n'))
    writeFileSync(join(work, 'fixture.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'a large change')

    const diff = outgoingDiff(work)
    assert.ok(diff.length > 1024 * 1024, `the diff really is over a megabyte (${diff.length} chars)`)

    onlyExtraTerms(dir)
    const result = checkOutgoing({ cwd: work, extra: ['Quenmark'] })
    assert.ok(
      result.hits.some((hit) => hit.term === 'Quenmark'),
      `a name in a large push is still found (${JSON.stringify(result.hits)})`
    )
  } finally {
    forgetPrivateData()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a branch pushed without -u still has a published baseline to measure against', () => {
  /*
   * The cost control for the fix above. Scanning the whole repository is the honest answer
   * when nothing is published, and it is only the honest answer while that stays true.
   * `git push origin main` without `-u` sets no upstream, so before this rung every such push
   * would keep paying the whole-tree scan for ever - and a gate that is slow on every push is
   * a gate that gets `--no-verify`. That push writes `refs/remotes/origin/main` all the same,
   * and a remote-tracking ref is by definition something the remote has already shown this
   * clone: the same guarantee origin/HEAD rests on, and a more precise one.
   */
  const { dir, work, git } = repoWithRemote('keel-nou-')
  try {
    writeFileSync(join(work, 'readme.md'), 'the seed\n')
    git('add', '-A')
    git('commit', '-qm', 'seed')
    git('push', '-q', 'origin', 'main')
    const remoteTip = git('rev-parse', 'refs/remotes/origin/main').trim()

    let hasUpstream = true
    try {
      git('rev-parse', '--symbolic-full-name', '@{upstream}')
    } catch {
      hasUpstream = false
    }
    assert.equal(hasUpstream, false, 'pushing without -u sets no upstream, which is the case under test')

    const resolved = publishedBaseline(work)
    assert.equal(resolved.ref, remoteTip, `the remote-tracking ref for this branch is the baseline (${resolved.why})`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a real push into a real remote is refused by the real hook', () => {
  /*
   * Not a unit test. The bug was that the gate looked at the wrong thing and said nothing, and
   * every layer between `git push` and the comparison is a place that can go on saying nothing:
   * the hook resolving keel out of node_modules, the environment a hook inherits, git's own
   * exit handling. So this installs the canonical hook into a repository, points the private
   * data at a directory holding one invented term, and runs `git push` for real.
   *
   * Before the fix this push SUCCEEDED, with `[privacy] clean` on stdout.
   */
  const { dir, work, git } = repoWithRemote('keel-e2e-')
  try {
    // The canonical hooks, copied the way a sibling carries them - a hook cannot be loaded out
    // of node_modules, because it has to run in a clone where nothing is installed.
    mkdirSync(join(work, '.githooks'), { recursive: true })
    copyFileSync(join(HOOKS, 'pre-push'), join(work, '.githooks', 'pre-push'))
    copyFileSync(join(HOOKS, 'no-private-names.mjs'), join(work, '.githooks', 'no-private-names.mjs'))
    git('config', 'core.hooksPath', '.githooks')

    // `keel/privacy` has to resolve from inside the repository, as it does in a sibling.
    mkdirSync(join(work, 'node_modules'), { recursive: true })
    symlinkSync(keelRoot, join(work, 'node_modules', 'keel'), process.platform === 'win32' ? 'junction' : 'dir')

    // One term, in the file that exists for terms no roster knows.
    const tend = join(dir, 'tend')
    mkdirSync(tend, { recursive: true })
    writeFileSync(join(tend, 'private-terms.txt'), 'Quenmark\n')

    writeFileSync(join(work, 'fixture.js'), 'const owner = "Quenmark"\n')
    git('add', '-A')
    git('commit', '-qm', 'the only commit')

    const env = {
      ...process.env,
      TEND_DATA_DIR: tend,
      NIB_DATA_DIR: join(dir, 'no-nib'),
      HELM_META_HOME: join(dir, 'no-meta')
    }

    let pushed = true
    let output = ''
    try {
      output = execFileSync('git', ['-C', work, 'push', '-u', 'origin', 'main'], {
        encoding: 'utf8',
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      pushed = false
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }

    assert.equal(pushed, false, `the push is refused (${output})`)
    assert.match(output, /Quenmark/, `and says which term (${output})`)
    assert.match(output, /no baseline/, `and why a first push has no vocabulary discount (${output})`)

    // And the remote really did not get it - the point of a pre-push hook.
    const onRemote = execFileSync('git', ['-C', join(dir, 'remote.git'), 'branch', '--list'], {
      encoding: 'utf8',
      windowsHide: true
    })
    assert.equal(onRemote.trim(), '', 'nothing reached the remote')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
