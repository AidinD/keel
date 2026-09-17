/**
 * Refuse a push that would put a private name into a public repository.
 *
 * Runs as a pre-push hook, which is the last moment anything is still local. A
 * pre-commit hook would be earlier and worse: a commit is fixable with an amend,
 * a push to a public repository is not - it is in somebody's clone, in a fork,
 * and in GitHub's caches within seconds.
 *
 * It only looks at what is about to leave. Scanning the whole tree on every push
 * would turn a hook into a chore and, worse, would fail on history it cannot
 * change, teaching everybody to pass `--no-verify`.
 *
 * "What is about to leave" is measured against what the remote has already shown this clone,
 * and it therefore means the WHOLE REPOSITORY on a first push, when the remote has shown it
 * nothing. That is not an exception to the paragraph above: on a first push there is no
 * history it cannot change, and one slow push in a repository's life is the price of the
 * guard being able to see anything at all at the moment everything is new.
 */
/**
 * Is this repository visible to anybody?
 *
 * Checked rather than assumed, because the answer changes and the day it changes
 * is exactly the day nobody re-reads the hook. A repository whose visibility
 * cannot be determined is treated as public: guessing wrong in that direction
 * costs a moment, and guessing wrong in the other direction is the whole
 * problem.
 *
 * @param {string} cwd
 * @returns {{ public: boolean, why: string }}
 */
export declare function isPublic(cwd: string): {
    public: boolean;
    why: string;
};
/**
 * The diff about to be pushed, as text.
 *
 * ## The silent empty diff this replaces (2026-09-17)
 *
 * There used to be a ladder of guessed ranges here - `@{push}..HEAD`, then `origin/HEAD..HEAD`,
 * then `HEAD~20..HEAD`, then a bare `git diff HEAD` - each rung tried in turn and each failure
 * swallowed. The last rung is the one that mattered: `git diff HEAD` compares the WORKING TREE
 * against HEAD, and that is EMPTY when everything is committed. So a repository with no
 * upstream, no `origin/HEAD` and fewer than twenty-one commits handed back an empty diff, and
 * the gate reported a clean push having read nothing at all.
 *
 * That is not an exotic shape. It is a repository on its FIRST PUSH TO A NEW REMOTE, which is
 * exactly where the house rule puts this guard - into every repository at creation - and
 * exactly the moment when every line in it is new and none of it has been reviewed. The gate
 * was least able to see at the only moment it had everything to look at, and it printed
 * nothing while failing.
 *
 * ## What the left side is now
 *
 * Whatever publishedBaseline resolved, and nothing guessed. When it resolved a ref, that ref
 * is a thing the remote has already shown this clone, so everything between it and HEAD is
 * what is leaving. When it resolved NOTHING, the honest left side is the EMPTY TREE: if the
 * remote publishes nothing then the whole repository is outgoing, so the whole repository is
 * what gets read. Slower on a first push, and the first push is the one worth being slow for.
 *
 * ## `HEAD~20..HEAD` is gone rather than kept
 *
 * Twenty was a guess at "recent" standing in for a baseline nobody had resolved, and it has
 * nothing left to do: either the remote has a ref, and that beats any guess, or it has none,
 * and the empty tree is the answer rather than an arbitrary depth. Keeping it would leave a
 * rung that silently drops the twenty-first commit and everything behind it, which is the same
 * class of failure as the one above. More than twenty outgoing commits is an ordinary
 * afternoon's work.
 *
 * ## And the working tree is gone too
 *
 * Nothing uncommitted can be pushed, so a comparison against the working tree never answered
 * this function's question. checkText is what asks about content that is not committed yet.
 *
 * @param {string} cwd
 * @param {string | null} [baseline] A ref the remote already publishes, from
 *   publishedBaseline. Left out it is resolved here; `null` means the remote has nothing, and
 *   the whole repository is read.
 * @returns {string}
 */
export declare function outgoingDiff(cwd: string, baseline?: string | null): string;
/**
 * Only the lines being added. A removal that mentions a name is a line being
 * taken out, which is the fix rather than the problem.
 *
 * @param {string} diff
 * @returns {{ file: string, text: string }[]}
 */
export declare function addedLines(diff: string): {
    file: string;
    text: string;
}[];
/**
 * The added lines of one diff, gathered under the file they belong to.
 *
 * Exists so the scan can run once per file instead of once per line - see the note at the
 * call site for the measurement that made that necessary rather than merely tidy.
 *
 * @param {{ file: string, text: string }[]} added
 * @returns {Map<string, string[]>}
 */
export declare function groupByFile(added: {
    file: string;
    text: string;
}[]): Map<string, string[]>;
/**
 * The messages of the commits about to be pushed.
 *
 * A separate read from the diff, because `git diff` does not contain them and never will -
 * and that is the blind spot this project has already been bitten by. GITHUB-PUSH.md states
 * it plainly: "Scrubbing file contents does not scrub commit messages, and the usual
 * verification cannot see them. `git log -S` searches diffs, so a term that exists only in a
 * message returns zero hits and the repo looks clean." An employer's domain sat in a public
 * commit message that way.
 *
 * Found again on 2026-09-01, this time in the guard itself: a public repo carried a private
 * first name in sixteen files AND in two commit messages, and this check could only ever have
 * seen the first kind.
 *
 * Same baseline as the diff, and the same reason for it - see outgoingDiff. It carried the
 * mirror of that function's silent fallback: `git log -1` reads the NEWEST message and nothing
 * else, so with no upstream and no `origin/HEAD` a name in the message of any earlier commit
 * was invisible. With no baseline, every commit's message is outgoing, because every commit is.
 *
 * @param {string} cwd
 * @param {string | null} [baseline] A ref the remote already publishes, from
 *   publishedBaseline. Left out it is resolved here; `null` means the remote has nothing, so
 *   the whole history is read.
 * @returns {{ sha: string, text: string }[]}
 */
export declare function outgoingMessages(cwd: string, baseline?: string | null): {
    sha: string;
    text: string;
}[];
/**
 * @param {string} raw
 * @returns {{ sha: string, text: string }[]}
 */
export declare function parseMessages(raw: string): {
    sha: string;
    text: string;
}[];
/**
 * How much of the repository a term has to already occupy before guarding it is hopeless.
 *
 * Both numbers have to be met. Occurrences alone would catch a single file that happens to
 * repeat a real name twenty times - a leak, not vocabulary. Spread across several files is
 * what says the word belongs to the codebase's own subject matter.
 */
export declare const PERVASIVE_MIN_HITS = 10;
export declare const PERVASIVE_MIN_FILES = 3;
/**
 * What the REMOTE already publishes - the only honest baseline for "is this already public".
 *
 * ## The false pass this replaces (2026-09-17)
 *
 * The pervasiveness measure used to count against `HEAD`, and at pre-push time HEAD IS THE
 * COMMIT BEING PUSHED. So the content of the push counted as evidence that the push was not
 * what put the term there. A name introduced across enough files in one commit cleared both
 * thresholds on its own, was classified as the codebase's own vocabulary, and went through -
 * which is precisely the case this whole check exists for.
 *
 * It was not hypothetical. A session introduced a fixture name across three files in a single
 * commit, the name matched a derived private term, and the push into a public repository was
 * allowed. Renaming afterwards fixes the working tree and not the history.
 *
 * ## Why a REMOTE-TRACKING ref and nothing else
 *
 * A baseline is only worth anything if the push under inspection cannot have written it.
 * `refs/remotes/...` is what this clone last saw on the remote, so it can only contain what
 * has already left. That rules out two tempting answers: HEAD, for the reason above, and
 * `@{upstream}` taken at face value - an upstream may be a LOCAL branch (`branch.x.remote = .`),
 * and a local branch can be sitting on unpushed commits. So the symbolic name is resolved and
 * checked rather than trusted.
 *
 * The ladder, most specific first:
 *  1. A baseline the caller passes in. A pre-push hook is handed the remote ref and its current
 *     sha on stdin, and what the remote says it has beats anything re-derived here.
 *  2. `@{push}`, which is where this branch actually pushes to under a triangular setup.
 *  3. `@{upstream}`, the ordinary case.
 *  4. `refs/remotes/origin/<this branch>`, for a branch that has been pushed but never
 *     tracked. `git push origin main` without `-u` sets no upstream and is an ordinary thing
 *     to type, yet it updates the remote-tracking ref all the same - so the remote HAS shown
 *     this clone that content, and it is this branch's content rather than some other
 *     branch's. Added when the diff started falling back to the whole repository: without it
 *     such a branch would pay a whole-tree scan on every push for ever, and a gate that is
 *     slow every time is a gate that gets `--no-verify`.
 *  5. `origin/HEAD`, for a branch that has no upstream YET. The remote's default branch is
 *     genuinely published, so a word that is all over it is still the codebase's vocabulary,
 *     and refusing a first push over one would be the false positive that gets a gate disabled.
 *
 * ## And when there is none, it blocks
 *
 * A first push to a new remote has no baseline at all, and that is the most dangerous moment
 * rather than a licence to relax: everything on the branch is new. So no baseline means no term
 * is ever pervasive, which means the gate keeps every one of its teeth. Same direction as the
 * `catch` in alreadyInRepo, and for the same reason.
 *
 * @param {string} cwd
 * @param {string} [baseline] A ref or sha the caller knows the remote has, e.g. from pre-push
 *   stdin. The all-zero sha - git's way of saying the remote ref does not exist - is ignored.
 * @returns {{ ref: string | null, why: string }}
 */
export declare function publishedBaseline(cwd: string, baseline?: string): {
    ref: string | null;
    why: string;
};
/**
 * Is this term already all over the published repository?
 *
 * The question this answers is not "is it private" but "can this gate still do anything about
 * it". Four times now a push has been refused over a word that was already in the repository
 * hundreds of times - `meta`, `conversation`, `decisions`, `ownership` - and each time the fix
 * was to add the word to a hand-maintained list AFTER it had cost a push. The common thread
 * was never how common the word is in English: `meta` is jargon and `ownership` is not a
 * frequent word. It is that the word is the CODEBASE'S OWN vocabulary. `conversation`'s own
 * note records the shape exactly: "It appeared ninety-three times in already-published source
 * before it was ever flagged - the guard only reads changed lines, so it went unnoticed until
 * one of those lines was edited."
 *
 * So the signal is measured rather than listed: count what is already committed.
 *
 * THE DANGEROUS CASE IS HANDLED BY REPORTING, NOT BY SILENCE. If a genuine private name is
 * already in the repository ninety-three times, refusing the ninety-fourth protects nothing -
 * the name is public, and what is needed is a history rewrite, not a blocked push. So a
 * pervasive term is still surfaced, with its count, and the message says which of the two
 * situations the reader is in. Dropping it quietly would be the version of this that hides a
 * real leak, and that is the one thing this file must never do.
 *
 * Only ever called for a term that has already HIT, so a clean push pays nothing for it.
 *
 * WHICH TREE IS COUNTED IS THE WHOLE QUESTION. It used to be `HEAD`, and at pre-push time HEAD
 * is the commit being pushed - so a term the push itself introduced across enough files was
 * read back as already published and waved through. See publishedBaseline for the case that
 * caught, and resolve the ref with it: this function counts what it is given and nothing else.
 *
 * No baseline means nothing is pervasive, which means nothing is waved through. A caller that
 * forgets to resolve one gets a gate with all its teeth rather than a gate with none.
 *
 * @param {string} cwd
 * @param {string} term
 * @param {string | null} [baseline] A ref or sha the remote already publishes, from
 *   publishedBaseline. Omitted or empty, no term is pervasive.
 * @returns {{ pervasive: boolean, count: number, files: number }}
 */
export declare function alreadyInRepo(cwd: string, term: string, baseline?: string | null): {
    pervasive: boolean;
    count: number;
    files: number;
};
/**
 * Check what is about to be pushed. Returns what it found; decides nothing.
 *
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {string[]} [opts.extra]
 * @param {string} [opts.baseline] What the remote already publishes, if the caller knows. A
 *   pre-push hook is handed the remote ref and its sha on stdin; passing that in beats having
 *   publishedBaseline re-derive it. Left out, it is derived - see publishedBaseline.
 * `hits` is only what can still be guarded. A term the repository already publishes in force
 * moves to `published` (with a count in `pervasive`) and does NOT block - see alreadyInRepo
 * for why refusing the ninety-fourth occurrence of an already-public word protects nothing.
 *
 * @returns {{ checked: boolean, why: string, sources: string[], terms: number,
 *   hits: { file: string, term: string, text: string, kind: "file" | "message" }[],
 *   baseline?: { ref: string | null, why: string },
 *   published?: { file: string, term: string, text: string, kind: "file" | "message" }[],
 *   pervasive?: { term: string, count: number, files: number }[] }}
 */
export declare function checkOutgoing({ cwd, extra, baseline }?: {
    cwd?: string;
    extra?: string[];
    baseline?: string;
}): {
    checked: boolean;
    why: string;
    sources: string[];
    terms: number;
    hits: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    baseline?: {
        ref: string | null;
        why: string;
    };
    published?: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    pervasive?: {
        term: string;
        count: number;
        files: number;
    }[];
};
/**
 * Would putting this text into this repository publish something private?
 *
 * The push gate answers that question about a diff. This answers it about text that has not
 * been written yet, and it exists because a push is not the only way content enters a
 * repository: an application can generate a file and commit it on the user's behalf, and by
 * the time the push gate sees it the content is already in local history and has to be
 * rewritten out rather than simply not written.
 *
 * The case that prompted it: a session tool saves a handoff note into whichever repository the
 * session is rooted in and commits it itself. Nobody reads it first, and it carries whatever
 * the session was about. Refusing before the commit costs a warning; refusing at the push
 * costs a history rewrite.
 *
 * Same visibility gate, same derived terms and the same pervasiveness split as the push gate,
 * so a caller cannot end up with a second, softer definition of private.
 *
 * WHAT THE CALLER MUST DO WITH A REFUSAL: not commit. It must NOT also discard the text -
 * saving is saving, and a note lost to a guard is a worse outcome than the one being
 * prevented. Uncommitted content in a working tree has not been published.
 *
 * @param {object} args
 * @param {string} args.text The content about to be committed.
 * @param {string} [args.cwd] The repository it would be committed into.
 * @param {string} [args.label] What to call it in the report, e.g. a filename.
 * @param {string[]} [args.extra] Extra terms, as privateTerms takes them.
 * @param {string} [args.baseline] What the remote already publishes, as checkOutgoing takes it.
 * @returns {{ checked: boolean, why: string, sources: string[], terms: number,
 *   hits: { file: string, term: string, text: string, kind: "file" | "message" }[],
 *   baseline?: { ref: string | null, why: string },
 *   published: { file: string, term: string, text: string, kind: "file" | "message" }[],
 *   pervasive: { term: string, count: number, files: number }[] }}
 */
export declare function checkText({ text, cwd, label, extra, baseline }: {
    text: string;
    cwd?: string;
    label?: string;
    extra?: string[];
    baseline?: string;
}): {
    checked: boolean;
    why: string;
    sources: string[];
    terms: number;
    hits: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    baseline?: {
        ref: string | null;
        why: string;
    };
    published: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    pervasive: {
        term: string;
        count: number;
        files: number;
    }[];
};
/**
 * Split hits into what this gate can still do something about, and what the repository
 * already publishes in force.
 *
 * Separate from checkOutgoing and pure, so the rule can be checked without a repository, a
 * remote and a push - the three things that made the old shape untestable.
 *
 * NOTHING IS DROPPED. A pervasive term moves to `published` and is reported; it just stops
 * refusing the push. See alreadyInRepo for why silence would be the dangerous version.
 *
 * @param {{ file: string, term: string, text: string, kind: "file" | "message" }[]} hits
 * @param {(term: string) => { pervasive: boolean, count: number, files: number }} lookUp
 */
export declare function partitionHits(hits: {
    file: string;
    term: string;
    text: string;
    kind: "file" | "message";
}[], lookUp: (term: string) => {
    pervasive: boolean;
    count: number;
    files: number;
}): {
    hits: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    published: {
        file: string;
        term: string;
        text: string;
        kind: "file" | "message";
    }[];
    pervasive: any[];
};
/**
 * What to print when something was found.
 *
 * Names the term and the file rather than telling somebody to go and look, and
 * says how to proceed - a guard with no way past it is a guard that gets
 * disabled rather than obeyed.
 *
 * @param {ReturnType<typeof checkOutgoing>} result
 * @returns {string}
 */
export declare function report(result: ReturnType<typeof checkOutgoing>): string;
