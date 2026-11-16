/**
 * Tests for putting whisper's words together with the voices a diarization found.
 *
 * What is guarded: a segment goes to whoever spoke longest in it; a segment that
 * spans a change of voice is cut only between sentences; voices are numbered in
 * the order they first speak; and a missing model is reported by name rather
 * than as a bare "not ready".
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DIARIZE_FOLDER,
  DIARIZE_MODELS,
  diarizeConfig,
  diarizeStatus,
  labelSegments,
  sentences
} from '../src/diarize/index.mjs'

/** A whisper segment, given in seconds for readability. */
const seg = (/** @type {number} */ from, /** @type {number} */ to, /** @type {string} */ text) => ({
  start: '00:00:00',
  end: '00:00:00',
  startMs: from * 1000,
  endMs: to * 1000,
  text
})

describe('labelSegments', () => {
  it('gives each segment to whoever spoke longest in it', () => {
    const { segments, voices } = labelSegments(
      [seg(0, 4, 'Hej och välkomna.'), seg(4.2, 9, 'Tack, kul att vara här.')],
      [
        { start: 0.1, end: 4.1, speaker: 7 },
        { start: 4.3, end: 9, speaker: 3 }
      ]
    )
    assert.equal(voices, 2)
    assert.deepEqual(
      segments.map((s) => s.voice),
      [1, 2]
    )
  })

  it('numbers voices in the order they first speak, not as the clustering did', () => {
    const { segments } = labelSegments(
      [seg(0, 2, 'Ett.'), seg(2, 4, 'Två.'), seg(4, 6, 'Tre.')],
      [
        { start: 0, end: 2, speaker: 5 },
        { start: 2, end: 4, speaker: 0 },
        { start: 4, end: 6, speaker: 5 }
      ]
    )
    assert.deepEqual(
      segments.map((s) => s.voice),
      [1, 2, 1]
    )
  })

  it('cuts a segment that spans a change of voice, between sentences only', () => {
    // Whisper ran a short answer into the question before it.
    const { segments } = labelSegments(
      [seg(10, 16, 'Kan du skicka den till fredag? Ja, till fredag.')],
      [
        { start: 10, end: 13.4, speaker: 0 },
        { start: 13.8, end: 16, speaker: 1 }
      ]
    )
    assert.deepEqual(
      segments.map((s) => [s.voice, s.text]),
      [
        [1, 'Kan du skicka den till fredag?'],
        [2, 'Ja, till fredag.']
      ]
    )
    assert.ok(segments[1].startMs > 10000 && segments[1].startMs < 16000)
  })

  it('does not cut a single sentence, however the voices fall', () => {
    const { segments } = labelSegments(
      [seg(0, 6, 'det här är en enda mening som korsar ett byte')],
      [
        { start: 0, end: 4, speaker: 0 },
        { start: 4, end: 6, speaker: 1 }
      ]
    )
    assert.equal(segments.length, 1)
    assert.equal(segments[0].voice, 1)
  })

  it('treats a sliver of a second voice as an edge, not a turn', () => {
    const { segments } = labelSegments(
      [seg(0, 5, 'Första meningen. Andra meningen.')],
      [
        { start: 0, end: 4.8, speaker: 0 },
        { start: 4.8, end: 5, speaker: 1 }
      ]
    )
    assert.equal(segments.length, 1)
  })

  it('gives words in a short gap to the nearest voice, and none beyond a second', () => {
    const { segments } = labelSegments(
      [seg(5.2, 5.6, 'Mm.'), seg(20, 21, 'Hallå?')],
      [{ start: 0, end: 5, speaker: 2 }]
    )
    assert.equal(segments[0].voice, 1)
    assert.equal('voice' in segments[1], false)
  })

  it("moves whisper's whole-second edges onto the voice turns before deciding", () => {
    // Whisper printed the reply as starting at 26.0; the reply really starts at
    // 26.9, so most of its first second overlaps the previous speaker.
    const { segments } = labelSegments(
      [seg(24, 26, 'Kan vi låta det stå?'), seg(26, 30, 'Ja, det går. Det får plats.')],
      [
        { start: 24.3, end: 26.6, speaker: 0 },
        { start: 26.9, end: 30.2, speaker: 1 }
      ]
    )
    assert.deepEqual(
      segments.map((s) => [s.voice, s.text]),
      [
        [1, 'Kan vi låta det stå?'],
        [2, 'Ja, det går. Det får plats.']
      ]
    )
  })

  it('falls back on the clock strings when there are no milliseconds', () => {
    const { segments } = labelSegments(
      [{ start: '00:01:00', end: '00:01:04', text: 'Gammal sort.' }],
      [{ start: 59, end: 65, speaker: 4 }]
    )
    assert.equal(segments[0].voice, 1)
  })

  it('reports no voices when the diarization found nothing', () => {
    const { segments, voices } = labelSegments([seg(0, 2, 'Hej.')], [])
    assert.equal(voices, 0)
    assert.equal('voice' in segments[0], false)
  })
})

describe('sentences', () => {
  it('splits after the end of a sentence and keeps the punctuation', () => {
    assert.deepEqual(sentences('Bra. Sedan vattningen! Eller hur? Ja'), [
      'Bra.',
      'Sedan vattningen!',
      'Eller hur?',
      'Ja'
    ])
  })
})

describe('diarizeStatus', () => {
  it('names the missing model and the folder it belongs in', () => {
    const root = mkdtempSync(join(tmpdir(), 'keel-diarize-'))
    try {
      mkdirSync(join(root, DIARIZE_FOLDER))
      writeFileSync(join(root, DIARIZE_FOLDER, DIARIZE_MODELS.segmentation), '')
      const status = diarizeStatus({ env: { WHISPER_DIR: root } })
      assert.equal(status.ready, false)
      assert.ok(!status.ready && status.why.includes(DIARIZE_MODELS.embedding))
      assert.ok(!status.ready && !status.why.includes(DIARIZE_MODELS.segmentation))
      assert.equal(status.folder, join(root, DIARIZE_FOLDER))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is ready when both are there, and the config points at them', () => {
    const root = mkdtempSync(join(tmpdir(), 'keel-diarize-'))
    try {
      mkdirSync(join(root, DIARIZE_FOLDER))
      for (const name of Object.values(DIARIZE_MODELS)) {
        writeFileSync(join(root, DIARIZE_FOLDER, name), '')
      }
      const status = diarizeStatus({ env: { WHISPER_DIR: root } })
      assert.equal(status.ready, true)
      if (status.ready) {
        const config = diarizeConfig(status, 4)
        assert.equal(config.embedding.model, status.embedding)
        assert.equal(config.segmentation.pyannote.model, status.segmentation)
        assert.equal(config.clustering.numClusters, -1)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
