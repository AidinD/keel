/**
 * Who spoke, on a recording that has one microphone to go on.
 *
 * Nib labels its own recordings by channel - the microphone on the left, the
 * machine's output on the right - which is bookkeeping, not recognition. A
 * meeting recorded on a phone in the middle of a table has none of that: one
 * microphone, everybody in one channel. The only thing left that tells people
 * apart is what their voices sound like, so this module is the part that
 * listens for that, and it does so on this machine. Colleagues' voices going to
 * a third party to be told apart is the reason the cloud note-takers were
 * rejected in the first place.
 *
 * ## What does the work
 *
 * sherpa-onnx's offline diarization: pyannote's segmentation-3.0 model finds
 * where somebody is speaking and where the speaker changes, NVIDIA's TitaNet-small
 * turns each stretch into a voice fingerprint, and the fingerprints are
 * clustered. Both run on the CPU through onnxruntime, neither knows any language
 * - they hear voices, not words - so Swedish costs nothing extra.
 *
 * Measured on 2026-11-16 against meetings built from known voices with known
 * change points (Nib's DECISIONS.md has the numbers and what lost): the embedding
 * models were close on accuracy and far apart on stability. TitaNet-small found
 * the right number of voices at every clustering threshold from 0.5 to 0.8 on
 * two-voice files, which is what a default that nobody tunes needs.
 *
 * ## Why only the models are named here
 *
 * The engine itself is a native addon (`sherpa-onnx-node`) that the APP depends
 * on, because only the app knows how it is packaged and which process should
 * carry a computation that holds a CPU for minutes. keel stays dependency-free:
 * it says where the weights are, how to configure them, and how to put the
 * answer together with whisper's words. The weights sit beside whisper's, outside
 * every repo, for the same reason whisper's do - see `keel/whisper`.
 *
 *   <whisper root>/diarize/pyannote-segmentation-3.0.onnx   5.7 MB, MIT
 *   <whisper root>/diarize/nemo_en_titanet_small.onnx      38.4 MB, Apache-2.0 (NeMo)
 *
 * Both come from the sherpa-onnx GitHub releases; `DIARIZE_DOWNLOADS` has the
 * addresses and the hashes they were measured with.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { whisperRoot } from '../whisper/index.mjs'

/** The folder under the whisper root, and the two files in it. */
export const DIARIZE_FOLDER = 'diarize'

export const DIARIZE_MODELS = {
  segmentation: 'pyannote-segmentation-3.0.onnx',
  embedding: 'nemo_en_titanet_small.onnx'
}

/**
 * Where each model comes from, so an error can say how to fix itself.
 *
 * The segmentation model ships inside an archive, as `model.onnx`; it is renamed
 * on the way in because two files both called `model.onnx` in one folder is how
 * the wrong one gets replaced.
 */
export const DIARIZE_DOWNLOADS = [
  {
    file: DIARIZE_MODELS.segmentation,
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
    inside: 'sherpa-onnx-pyannote-segmentation-3-0/model.onnx',
    sha256: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
    licence: 'MIT (pyannote, CNRS)'
  },
  {
    file: DIARIZE_MODELS.embedding,
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx',
    inside: null,
    sha256: 'ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e',
    licence: 'Apache-2.0 (NVIDIA NGC ties it to the NeMo toolkit licence)'
  }
]

/**
 * How the clustering is set, and why these numbers.
 *
 * `threshold` is the distance at which two stretches count as different people.
 * 0.7 is the middle of the range where TitaNet-small got the count right on the
 * test meetings; below it a long meeting starts splitting one person into two,
 * above it two similar voices merge. Neither failure is silent - both show up as
 * a name to rename or a name that covers two people - but splitting is the more
 * common one in a long recording, which is why this leans high.
 *
 * `minDurationOff` merges a pause shorter than half a second back into the turn
 * around it, so a breath is not a change of speaker.
 */
export const DIARIZE_SETTINGS = {
  threshold: 0.7,
  minDurationOn: 0.2,
  minDurationOff: 0.5
}

/**
 * @typedef {{ ready: true, folder: string, segmentation: string, embedding: string }
 *   | { ready: false, folder: string, why: string }} DiarizeStatus
 */

/**
 * Whether the voice models are here, and if not, which one and where it should be.
 *
 * @param {{ env?: NodeJS.ProcessEnv, roots?: string[] }} [options] As for `keel/whisper`.
 * @returns {DiarizeStatus}
 */
export function diarizeStatus(options = {}) {
  const folder = join(whisperRoot(options), DIARIZE_FOLDER)
  const segmentation = join(folder, DIARIZE_MODELS.segmentation)
  const embedding = join(folder, DIARIZE_MODELS.embedding)
  const missing = [segmentation, embedding].filter((path) => !existsSync(path))
  if (missing.length > 0) {
    const names = missing.map((path) => path.slice(folder.length + 1)).join(' and ')
    return { ready: false, folder, why: `the voice models are not installed: ${names} missing from ${folder}` }
  }
  return { ready: true, folder, segmentation, embedding }
}

/**
 * The configuration sherpa-onnx's `OfflineSpeakerDiarization` takes.
 *
 * @param {{ segmentation: string, embedding: string }} models
 * @param {number} threads
 */
export function diarizeConfig(models, threads) {
  return {
    segmentation: { pyannote: { model: models.segmentation }, numThreads: threads },
    embedding: { model: models.embedding, numThreads: threads },
    clustering: { numClusters: -1, threshold: DIARIZE_SETTINGS.threshold },
    minDurationOn: DIARIZE_SETTINGS.minDurationOn,
    minDurationOff: DIARIZE_SETTINGS.minDurationOff
  }
}

/** @typedef {{ start: number, end: number, speaker: number }} VoiceTurn */

/**
 * @typedef {{ start: string, end: string, startMs?: number, endMs?: number, text: string }} SpokenSegment
 */

/** A gap this short next to a voice is still that voice: whisper's edges are loose. */
const NEAR = 1
/** Less than this of a second voice inside one segment is an edge, not a turn. */
const MIN_SHARE = 0.5
/** How far a whisper boundary may be moved onto a voice boundary. */
const SNAP = 1

/** `HH:MM:SS` as seconds. */
function clockSeconds(/** @type {string} */ clock) {
  return clock.split(':').map(Number).reduce((total, part) => total * 60 + part, 0)
}

/** Seconds as the `HH:MM:SS` whisper prints. */
function secondsClock(/** @type {number} */ seconds) {
  const whole = Math.max(0, Math.floor(seconds))
  return [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}

/**
 * The sentences in one segment, punctuation kept.
 *
 * Split only where a sentence ends. A segment is cut at a change of voice only
 * on a sentence boundary, because cutting inside a sentence would be placing a
 * word by a time estimate - and a word given to the wrong person reads as that
 * person having said it.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function sentences(text) {
  return text
    .split(/(?<=[.!?…])\s+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/**
 * Put whisper's words together with the voices.
 *
 * Each segment goes to the voice that spoke longest inside it. A segment that
 * spans a change of speaker - whisper runs a quick reply into the line before it
 * when the pause is short - is cut at its sentence boundaries, each sentence
 * placed in time by its share of the characters, and each given to whoever was
 * speaking then. That estimate only has to pick between the two or three voices
 * the diarization already found inside the segment, which is a far smaller
 * guess than placing words from nothing.
 *
 * Each segment's edges are first moved onto the nearest edge of a voice turn,
 * when one is within a second. Whisper's Swedish model only places segments to
 * the whole second - every boundary it printed on the test meetings ended in
 * .000 - while the voice turns are measured to a few hundredths. A reply that
 * starts at 26.9 s and is printed as 26.0 overlaps the previous speaker for most
 * of its first second, which is enough to hand a short "Ja, det går." to the
 * wrong person. Measured on a three-voice meeting: 23 of 26 lines right before,
 * see DECISIONS.md for after.
 *
 * A segment no voice overlaps - whisper heard words in what the segmentation
 * took for silence - goes to the nearest voice within a second, and is left
 * unlabelled beyond that. Unlabelled is shown as a question mark, which is the
 * honest answer.
 *
 * Voices are numbered 1, 2, 3 in the order they first speak, so "Speaker 1" is
 * whoever opened the meeting rather than whatever the clustering called them.
 *
 * @template {SpokenSegment} S
 * @param {S[]} segments  whisper's, in order.
 * @param {VoiceTurn[]} turns  the diarization's, in seconds.
 * @returns {{ segments: (S & { voice?: number })[], voices: number }}
 */
export function labelSegments(segments, turns) {
  const sorted = turns.filter((turn) => turn.end > turn.start).sort((a, b) => a.start - b.start)

  /** Who spoke most between two moments, or the nearest voice when nobody did. */
  const loudest = (/** @type {number} */ from, /** @type {number} */ to) => {
    /** @type {Map<number, number>} */
    const totals = new Map()
    for (const turn of sorted) {
      const overlap = Math.min(to, turn.end) - Math.max(from, turn.start)
      if (overlap > 0) {
        totals.set(turn.speaker, (totals.get(turn.speaker) ?? 0) + overlap)
      }
    }
    if (totals.size > 0) {
      return [...totals].sort((a, b) => b[1] - a[1])[0][0]
    }
    let best = /** @type {number | undefined} */ (undefined)
    let distance = NEAR
    for (const turn of sorted) {
      const gap = Math.max(turn.start - to, from - turn.end)
      if (gap <= distance) {
        distance = gap
        best = turn.speaker
      }
    }
    return best
  }

  /** Every voice with a real share of the time between two moments. */
  const voicesIn = (/** @type {number} */ from, /** @type {number} */ to) => {
    /** @type {Map<number, number>} */
    const totals = new Map()
    for (const turn of sorted) {
      const overlap = Math.min(to, turn.end) - Math.max(from, turn.start)
      if (overlap > 0) {
        totals.set(turn.speaker, (totals.get(turn.speaker) ?? 0) + overlap)
      }
    }
    return [...totals].filter(([, share]) => share >= MIN_SHARE).length
  }

  const starts = sorted.map((turn) => turn.start)
  const ends = sorted.map((turn) => turn.end)
  /** The nearest of `edges` within a second of `at`, or `at` itself. */
  const snap = (/** @type {number} */ at, /** @type {number[]} */ edges) => {
    let best = at
    let distance = SNAP
    for (const edge of edges) {
      if (Math.abs(edge - at) <= distance) {
        distance = Math.abs(edge - at)
        best = edge
      }
    }
    return best
  }

  /** @type {(S & { voice?: number })[]} */
  const placed = []
  for (const segment of segments) {
    const printedFrom = (segment.startMs ?? clockSeconds(segment.start) * 1000) / 1000
    const printedTo = Math.max(printedFrom, (segment.endMs ?? clockSeconds(segment.end) * 1000) / 1000)
    const snappedFrom = snap(printedFrom, starts)
    const snappedTo = snap(printedTo, ends)
    // A snap that would turn the segment inside out is not a better guess.
    const usable = snappedTo - snappedFrom > 0.1
    const from = usable ? snappedFrom : printedFrom
    const to = usable ? snappedTo : printedTo
    const parts = sentences(segment.text)

    if (parts.length < 2 || voicesIn(from, to) < 2) {
      placed.push({ ...segment, voice: loudest(from, to) })
      continue
    }

    const total = parts.reduce((sum, part) => sum + part.length, 0)
    let cursor = from
    /** @type {{ text: string, from: number, to: number, voice: number | undefined }[]} */
    const pieces = []
    for (const part of parts) {
      const end = cursor + ((to - from) * part.length) / total
      const voice = loudest(cursor, end)
      const last = pieces[pieces.length - 1]
      if (last !== undefined && last.voice === voice) {
        last.text = `${last.text} ${part}`
        last.to = end
      } else {
        pieces.push({ text: part, from: cursor, to: end, voice })
      }
      cursor = end
    }
    for (const piece of pieces) {
      placed.push({
        ...segment,
        start: secondsClock(piece.from),
        end: secondsClock(piece.to),
        startMs: Math.round(piece.from * 1000),
        endMs: Math.round(piece.to * 1000),
        text: piece.text,
        voice: piece.voice
      })
    }
  }

  /** @type {Map<number, number>} */
  const numbers = new Map()
  for (const segment of placed) {
    if (segment.voice === undefined) {
      delete segment.voice
      continue
    }
    if (!numbers.has(segment.voice)) {
      numbers.set(segment.voice, numbers.size + 1)
    }
    segment.voice = numbers.get(segment.voice)
  }
  return { segments: placed, voices: numbers.size }
}
