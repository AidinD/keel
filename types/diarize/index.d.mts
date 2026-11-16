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
/** The folder under the whisper root, and the two files in it. */
export declare const DIARIZE_FOLDER = "diarize";
export declare const DIARIZE_MODELS: {
    segmentation: string;
    embedding: string;
};
/**
 * Where each model comes from, so an error can say how to fix itself.
 *
 * The segmentation model ships inside an archive, as `model.onnx`; it is renamed
 * on the way in because two files both called `model.onnx` in one folder is how
 * the wrong one gets replaced.
 */
export declare const DIARIZE_DOWNLOADS: ({
    file: string;
    url: string;
    inside: string;
    sha256: string;
    licence: string;
} | {
    file: string;
    url: string;
    inside: null;
    sha256: string;
    licence: string;
})[];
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
export declare const DIARIZE_SETTINGS: {
    threshold: number;
    minDurationOn: number;
    minDurationOff: number;
};
export type DiarizeStatus = {
    ready: true;
    folder: string;
    segmentation: string;
    embedding: string;
} | {
    ready: false;
    folder: string;
    why: string;
};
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
export declare function diarizeStatus(options?: {
    env?: NodeJS.ProcessEnv;
    roots?: string[];
}): DiarizeStatus;
/**
 * The configuration sherpa-onnx's `OfflineSpeakerDiarization` takes.
 *
 * @param {{ segmentation: string, embedding: string }} models
 * @param {number} threads
 */
export declare function diarizeConfig(models: {
    segmentation: string;
    embedding: string;
}, threads: number): {
    segmentation: {
        pyannote: {
            model: string;
        };
        numThreads: number;
    };
    embedding: {
        model: string;
        numThreads: number;
    };
    clustering: {
        numClusters: number;
        threshold: number;
    };
    minDurationOn: number;
    minDurationOff: number;
};
export type VoiceTurn = {
    start: number;
    end: number;
    speaker: number;
};
export type SpokenSegment = {
    start: string;
    end: string;
    startMs?: number;
    endMs?: number;
    text: string;
};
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
export declare function sentences(text: string): string[];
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
export declare function labelSegments<S extends SpokenSegment>(segments: S[], turns: VoiceTurn[]): {
    segments: (S & {
        voice?: number;
    })[];
    voices: number;
};
