/*
 * Which cards count as coming due.
 *
 * Brief and Pip both stand on this rule, so the boundaries are pinned here and in
 * neither of them. Every board is invented; nothing opens the real one.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { candidatesFromJot, daysUntil, localDate, readJotCandidates } from 'keel/commitments'

/** 22 December 2026, 07:00 local. */
const NOW = new Date(2026, 11, 22, 7, 0).getTime()

/** Jot stores a deadline as local midnight, in epoch milliseconds. @param {number} month @param {number} day */
const at = (month, day) => new Date(2026, month - 1, day).getTime()

/** @param {string} text @param {unknown} deadline @param {object} [extra] */
const card = (text, deadline, extra = {}) => ({ id: `id-${text}`, text, status: 'open', categoryId: 'c1', deadline, ...extra })

/** @param {unknown[]} todos */
const board = (todos) => ({ categories: [{ id: 'c1', name: 'Garden' }], todos })

/** @param {import('keel/commitments').JotCandidates} part */
const items = (part) => (part.state === 'ok' ? part.items : [])

test('late cards and cards inside the window are in, later ones are not', () => {
  const found = candidatesFromJot(
    board([
      card('late', at(12, 18)),
      card('today', at(12, 22)),
      card('edge', at(12, 25)),
      card('past the edge', at(12, 26)),
      card('next month', at(13, 30))
    ]),
    NOW
  )
  assert.deepEqual(items(found).map((i) => i.text), ['late', 'today', 'edge'])
})

test('a card is late for a week and then stops counting: 6 and 7 days in, 8 out', () => {
  const found = candidatesFromJot(
    board([card('six days late', at(12, 16)), card('seven days late', at(12, 15)), card('eight days late', at(12, 14)), card('months late', at(9, 1))]),
    NOW
  )
  assert.deepEqual(items(found).map((i) => i.text).sort(), ['seven days late', 'six days late'])
})

test('a done card is not a commitment, a review card still is', () => {
  const found = candidatesFromJot(
    board([
      card('finished', at(12, 20), { status: 'done' }),
      card('awaiting a check', at(12, 21), { status: 'review' }),
      card('under way', at(12, 23), { status: 'in-progress' })
    ]),
    NOW
  )
  assert.deepEqual(items(found).map((i) => i.text), ['awaiting a check', 'under way'])
})

test('a card with no deadline, or one that is not a date, never shows up', () => {
  const found = candidatesFromJot(
    board([card('no date', null), card('text date', '2026-12-23'), card('nan', Number.NaN), card('', at(12, 23))]),
    NOW
  )
  assert.deepEqual(items(found), [])
})

test('a board without todos is unavailable, not empty', () => {
  for (const bad of [null, 'text', {}, { todos: 'no' }]) {
    assert.equal(candidatesFromJot(bad, NOW).state, 'unavailable')
  }
})

test('reading the board never changes it, and a missing one is a stated gap', () => {
  const jotDir = mkdtempSync(join(tmpdir(), 'keel-jot-'))
  assert.equal(readJotCandidates(jotDir, NOW, { app: 'Test' }).state, 'unavailable')
  const path = join(jotDir, 'todos.json')
  writeFileSync(path, '{ not json', 'utf8')
  assert.equal(readJotCandidates(jotDir, NOW, { app: 'Test' }).state, 'unavailable')
  writeFileSync(path, JSON.stringify(board([card('late', at(12, 20))])), 'utf8')
  const before = readFileSync(path)
  assert.equal(readJotCandidates(jotDir, NOW, { app: 'Test' }).state, 'ok')
  assert.deepEqual(readFileSync(path), before)
})

test('day counts do not drift over a daylight-saving change', () => {
  assert.equal(daysUntil('2027-03-29', '2027-03-26'), 3)
  assert.equal(daysUntil('2026-10-27', '2026-10-24'), 3)
})

test('the day is the local one, also just after midnight', () => {
  assert.equal(localDate(new Date(2026, 7, 24, 1, 0).getTime()), '2026-08-24')
})
