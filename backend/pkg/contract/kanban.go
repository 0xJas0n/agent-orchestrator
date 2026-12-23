package contract

import (
	"strings"
	"time"
)

// KanbanColumn is the derived delivery-lifecycle placement of a session. It
// answers where the session sits between first commit and merge. It is independent of the display SessionStatus and is
// never persisted.
type KanbanColumn string

// KanbanColumn values shown as board lanes by AO clients.
const (
	// KanbanBuilding is a session with no PR yet, or one a person prompted
	// again after all of its PRs merged or closed.
	KanbanBuilding KanbanColumn = "building"
	// KanbanValidating is a draft PR, or a session whose output is files
	// rather than a PR.
	KanbanValidating KanbanColumn = "validating"
	// KanbanNeedsReview is a PR that left draft and has no approval that can
	// take it further: nobody approved it, or merge conflicts, failing CI,
	// requested changes or an open stack parent hold it. AO's own review and fix
	// loops run inside this column.
	KanbanNeedsReview KanbanColumn = "needs_review"
	// KanbanReady is a PR merged, closed, or approved by AO's pass on the
	// current head or on the provider, with nothing above holding it.
	KanbanReady KanbanColumn = "ready"
	// KanbanArchive is a terminated session.
	KanbanArchive KanbanColumn = "archive"
)

// KanbanSessionFacts are the session-level durable facts the Kanban reducers
// read: the worker facts DeriveStatus already reads, plus which follow-up loops
// AO drives on the session's behalf. Those flags only shape the display status;
// the embedded worker facts are what a session with no PR yet, or a worker that stopped mid-loop,
// has to report.
type KanbanSessionFacts struct {
	SessionFacts
	// Interrupted reports that the worker's latest Chat turn settled as
	// interrupted, the same state the timeline shows. That is usually the
	// person pressing Stop, but an account switch can settle a turn the same
	// way. It only speaks while the worker is idle: a new turn supersedes it.
	Interrupted       bool
	HasArtifactOutput bool
	AutoReview        bool
	AutoInjectReview  bool
	AutoInjectCI      bool
	// HumanPromptAt is when a person last prompted the worker. Messages from
	// other sessions (an orchestrator's wrap-up note, a report) and passive
	// changes such as PR polls, CI results, previews and artifact writes never
	// move it. Zero when unknown.
	HumanPromptAt time.Time
}

// KanbanReviewRunFacts summarize AO's own review passes against one PR's
// current head commit. Passes recorded for an earlier head are excluded before
// this struct is built, so a stale run can never decide the column.
type KanbanReviewRunFacts struct {
	// Present reports that AO recorded at least one pass for the current head.
	Present bool
	// Running reports that a pass for the current head is still in flight.
	Running bool
	// ChangesRequested reports that a pass for the current head asked the
	// worker for changes.
	ChangesRequested bool
	// Outcome reports that a pass for the current head returned a verdict.
	// Present without Outcome is a head AO tried and failed to review, which
	// still owes the PR the pass auto review promised it.
	Outcome bool
	// Failed reports that a pass for the current head ended without producing
	// a verdict.
	Failed bool
	// Cancelled reports that a pass for the current head was cancelled.
	Cancelled bool
	// RetryExhausted reports that auto review will not try a failed pass again
	// on this commit: it reached its retry limit, or an earlier pass on the
	// head was cancelled or returned a verdict.
	RetryExhausted bool
}

// KanbanExternalReviewFacts are the provider review verdicts on one PR that AO
// did not author. AO's own provider reviews are matched by review id and
// excluded, because the aggregate ReviewDecision mixes both sources. Approved
// includes bot accounts; ChangesRequested and Comments are people only.
type KanbanExternalReviewFacts struct {
	Approved         bool
	ChangesRequested bool
	Comments         bool
}

// KanbanPRFacts are the per-PR facts the column reducer reads.
type KanbanPRFacts struct {
	URL string
	// Host and Repo locate the PR. StackParent is a PR number in the same
	// repository, so a session's PRs in different repositories can share a
	// number without being one another's parent.
	Host string
	Repo string
	// Number is the provider's PR number, which StackParent refers to; 0 when
	// unknown.
	Number       int
	Draft        bool
	Merged       bool
	Closed       bool
	CI           CIState
	Review       ReviewDecision
	Mergeability Mergeability
	UpdatedAt    time.Time
	// SettledAt is when the PR merged or closed: the time its current
	// lifecycle state began. Zero while it is open, or when that time is
	// unknown.
	SettledAt      time.Time
	ReviewRun      KanbanReviewRunFacts
	ExternalReview KanbanExternalReviewFacts
	// StackParent is the number of the open PR whose branch this PR targets,
	// or 0 when no open PR owns its base branch. The provider judges a
	// stacked PR's mergeability against that parent branch, so a clean
	// stacked PR still cannot reach the default branch until the parent lands.
	StackParent int
}

// derivePRKanbanColumn places one PR. A PR that would be ready on its own but
// is stacked on an open parent waits in review instead: it is mergeable only
// into the parent's branch, which is not where the work has to land.
func derivePRKanbanColumn(pr KanbanPRFacts) KanbanColumn {
	column := prKanbanColumnOnItsOwn(pr)
	if column == KanbanReady && waitsOnStackParent(pr) {
		return KanbanNeedsReview
	}
	return column
}

// placeSessionPR places one of a session's PRs. A child stacked on a parent
// the session also owns is placed on its own: the parent is in the same pool
// and speaks for the stack, and landing it is the session's next step, so the
// child waiting on it must not pull the session back into review.
func placeSessionPR(pr KanbanPRFacts, owned map[kanbanPRKey]bool) KanbanColumn {
	if pr.StackParent > 0 && owned[kanbanPRKeyOf(pr, pr.StackParent)] {
		return prKanbanColumnOnItsOwn(pr)
	}
	return derivePRKanbanColumn(pr)
}

// kanbanPRKey names a PR by repository and number. Repository names compare
// case-insensitively, like the stack-parent lookup.
type kanbanPRKey struct {
	host, repo string
	number     int
}

func kanbanPRKeyOf(pr KanbanPRFacts, number int) kanbanPRKey {
	return kanbanPRKey{host: pr.Host, repo: strings.ToLower(pr.Repo), number: number}
}

// waitsOnStackParent reports a live PR whose base branch belongs to another
// open PR.
func waitsOnStackParent(pr KanbanPRFacts) bool {
	return pr.StackParent > 0 && !pr.Merged && !pr.Closed
}

func prKanbanColumnOnItsOwn(pr KanbanPRFacts) KanbanColumn {
	switch {
	case pr.Merged || pr.Closed:
		return KanbanReady
	case pr.Draft:
		return KanbanValidating
	case approved(pr) && !mergeBlockedByPR(pr) && !providerRequestsChanges(pr):
		return KanbanReady
	default:
		return KanbanNeedsReview
	}
}

// approved reports an approval from anyone. AO posts its provider reviews as
// comments, so its own verdict only counts through the pass on the current head.
// The aggregate Review is not enough: GitHub keeps it approved after new commits.
func approved(pr KanbanPRFacts) bool {
	approvedByAO := pr.ReviewRun.Outcome && !pr.ReviewRun.ChangesRequested
	return approvedByAO || pr.ExternalReview.Approved
}

func providerRequestsChanges(pr KanbanPRFacts) bool {
	return pr.ExternalReview.ChangesRequested || pr.Review == ReviewChangesRequest
}

// mergeBlockedByPR reports facts on the PR itself that stop it merging and
// that someone has to fix: merge conflicts or failing CI.
func mergeBlockedByPR(pr KanbanPRFacts) bool {
	return pr.Mergeability == MergeConflicting || pr.CI == CIFailing
}

func liveKanbanPRs(prs []KanbanPRFacts) []KanbanPRFacts {
	live := make([]KanbanPRFacts, 0, len(prs))
	for _, pr := range prs {
		if !pr.Merged && !pr.Closed {
			live = append(live, pr)
		}
	}
	return live
}

// outranksKanban picks the least ready of two placements: a session is only as
// far along as its furthest-behind live PR, so one mergeable PR must not make
// a session whose other PRs still need review read as ready to merge. Within a
// column, a PR something is wrong with (conflicts, failing CI, changes
// requested) speaks before one that is simply waiting, and a PR waiting on a
// stack parent speaks last. Remaining ties break on the most recently updated
// PR and finally on URL so the board never flickers between equal PRs.
func outranksKanban(candidate KanbanColumn, pr KanbanPRFacts, current KanbanColumn, chosen KanbanPRFacts) bool {
	if kanbanPriority(candidate) != kanbanPriority(current) {
		return kanbanPriority(candidate) < kanbanPriority(current)
	}
	if a, b := prNeedsFixing(pr), prNeedsFixing(chosen); a != b {
		return a
	}
	if a, b := waitsOnStackParent(pr), waitsOnStackParent(chosen); a != b {
		return b
	}
	if !pr.UpdatedAt.Equal(chosen.UpdatedAt) {
		return pr.UpdatedAt.After(chosen.UpdatedAt)
	}
	return pr.URL < chosen.URL
}

// kanbanPriority orders columns from least to most ready. A PR out of draft
// that still needs an approval speaks before a draft.
func kanbanPriority(column KanbanColumn) int {
	switch column {
	case KanbanNeedsReview:
		return 0
	case KanbanValidating:
		return 1
	case KanbanReady:
		return 2
	default:
		return 3
	}
}

// prNeedsFixing reports a live PR that something is wrong with, as opposed to
// one that is only waiting on a review, a check, or a parent.
func prNeedsFixing(pr KanbanPRFacts) bool {
	if pr.Merged || pr.Closed {
		return false
	}
	return mergeBlockedByPR(pr) || changesRequestedOn(pr)
}

// DisplayStatus is the short phrase shown inside a session's Kanban column. It
// answers what is happening right now in the column the session already sits
// in, so it changes with CI, review runs, activity, and approvals while the
// column stays put. Values are already renderable: clients print them as-is.
type DisplayStatus string

// DisplayStatus values shown on AO session cards. The worker phrases (Working,
// Blocked, Needs input, Exited, No signal) can appear in any live column.
const (
	// Worker.
	DisplayWorking     DisplayStatus = "Working"
	DisplayBlocked     DisplayStatus = "Blocked"
	DisplayNeedsInput  DisplayStatus = "Needs input"
	DisplayExited      DisplayStatus = "Exited"
	DisplayNoSignal    DisplayStatus = "No signal"
	DisplayInterrupted DisplayStatus = "Interrupted"
	DisplayIdle        DisplayStatus = "Idle"
	// Validating and In review.
	DisplayFixingCI           DisplayStatus = "Fixing CI failures"
	DisplayAddressingComments DisplayStatus = "Addressing comments"
	DisplayReviewing          DisplayStatus = "Reviewing"
	DisplayDraft              DisplayStatus = "Draft"
	// In review.
	DisplayReviewScheduled  DisplayStatus = "Review scheduled"
	DisplayRetryingReview   DisplayStatus = "Retrying review"
	DisplayAwaitingReview   DisplayStatus = "Awaiting review"
	DisplayReviewFailed     DisplayStatus = "Review failed"
	DisplayReviewCancelled  DisplayStatus = "Review cancelled"
	DisplayCIFailing        DisplayStatus = "CI failing"
	DisplayMergeConflicts   DisplayStatus = "Merge conflicts"
	DisplayCommented        DisplayStatus = "Commented"
	DisplayChangesRequested DisplayStatus = "Changes requested"
	// DisplayWaitingOnBasePR is a PR that is clean against its base, but that
	// base is another open PR's branch, so it lands only after that PR.
	DisplayWaitingOnBasePR DisplayStatus = "Waiting on base PR"
	// Ready.
	DisplayMergeable DisplayStatus = "Mergeable"
	DisplayApproved  DisplayStatus = "Approved"
	DisplayMerged    DisplayStatus = "Merged"
	DisplayClosed    DisplayStatus = "Closed without merge"
	// Archive.
	DisplayTerminated DisplayStatus = "Terminated"
)

// KanbanPresentation is a session's derived board presentation: the column it
// belongs to and the display status derived inside that column.
type KanbanPresentation struct {
	Column        KanbanColumn
	DisplayStatus DisplayStatus
}

// DeriveKanbanPresentation derives a session's board placement and the phrase
// shown on its card, in that order. The column is chosen first from lifecycle
// facts; the display status is then derived from the facts that column cares
// about, so a session never shows a phrase belonging to a stage it is not in.
//
// With several PRs the column is picked per PR and the least ready live PR
// wins; its facts are the ones the display status reads. A merged or closed
// PR therefore cannot speak for a session that still has live work, and one
// mergeable PR cannot speak for a session whose other PRs are still in review.
// Within a stack the session owns, the parent speaks: a child waiting only on
// it is ranked on its own and, tied, yields to the parent.
func DeriveKanbanPresentation(
	session KanbanSessionFacts,
	prs []KanbanPRFacts,
	now time.Time,
	noSignalGrace time.Duration,
) KanbanPresentation {
	if session.IsTerminated {
		return KanbanPresentation{Column: KanbanArchive, DisplayStatus: DisplayTerminated}
	}
	if len(prs) == 0 && session.HasArtifactOutput {
		return KanbanPresentation{
			Column:        KanbanValidating,
			DisplayStatus: artifactDisplayStatus(session, now, noSignalGrace),
		}
	}
	if len(prs) == 0 {
		return KanbanPresentation{
			Column:        KanbanBuilding,
			DisplayStatus: buildingDisplayStatus(session, now, noSignalGrace),
		}
	}
	// A terminal PR must not hide a live one still moving through either loop;
	// merged/closed placements count only once nothing is live.
	pool := liveKanbanPRs(prs)
	if len(pool) == 0 {
		// Prompted again after every PR landed: the session is building its
		// next change, so it reads as building rather than done. Its merged
		// and closed PRs stay on the card as history. HasArtifactOutput is
		// deliberately not consulted here: it says the session has ever
		// written an artifact, not that the resumed work did, so honouring it
		// would park every resumed session with older files in Validating.
		if resumedAfterPRsSettled(session, prs) {
			return KanbanPresentation{
				Column:        KanbanBuilding,
				DisplayStatus: buildingDisplayStatus(session, now, noSignalGrace),
			}
		}
		pool = prs
	}
	owned := make(map[kanbanPRKey]bool, len(pool))
	for _, pr := range pool {
		if pr.Number > 0 {
			owned[kanbanPRKeyOf(pr, pr.Number)] = true
		}
	}

	column := KanbanColumn("")
	var chosen KanbanPRFacts
	for _, pr := range pool {
		candidate := placeSessionPR(pr, owned)
		if column == "" || outranksKanban(candidate, pr, column, chosen) {
			column, chosen = candidate, pr
		}
	}
	return KanbanPresentation{
		Column:        column,
		DisplayStatus: displayStatusInColumn(column, session, chosen, now, noSignalGrace),
	}
}

// resumedAfterPRsSettled reports a session whose PRs are all merged or closed
// and that a person prompted again after the last of them settled. A PR whose
// settle time is unknown keeps the session done: without it, a prompt cannot
// be shown to come after the merge.
func resumedAfterPRsSettled(session KanbanSessionFacts, prs []KanbanPRFacts) bool {
	if session.HumanPromptAt.IsZero() || len(prs) == 0 {
		return false
	}
	for _, pr := range prs {
		if pr.SettledAt.IsZero() || !session.HumanPromptAt.After(pr.SettledAt) {
			return false
		}
	}
	return true
}

func displayStatusInColumn(
	column KanbanColumn,
	session KanbanSessionFacts,
	pr KanbanPRFacts,
	now time.Time,
	noSignalGrace time.Duration,
) DisplayStatus {
	switch column {
	case KanbanValidating:
		return validatingDisplayStatus(session, pr, now, noSignalGrace)
	case KanbanNeedsReview:
		return inReviewDisplayStatus(session, pr, now, noSignalGrace)
	case KanbanReady:
		return readyDisplayStatus(session, pr, now, noSignalGrace)
	default:
		return buildingDisplayStatus(session, now, noSignalGrace)
	}
}

// workerNeedsAttention reports a worker that cannot carry on by itself: it is
// blocked, asked a question, exited, or never reported. That outranks whatever
// the column would otherwise say about the PR.
func workerNeedsAttention(session KanbanSessionFacts, now time.Time, noSignalGrace time.Duration) (DisplayStatus, bool) {
	switch {
	case session.Activity == ActivityBlocked:
		return DisplayBlocked, true
	case session.Activity == ActivityWaitingInput:
		return DisplayNeedsInput, true
	case session.Activity == ActivityExited:
		return DisplayExited, true
	case silentPastGrace(session.SessionFacts, now, noSignalGrace):
		return DisplayNoSignal, true
	default:
		return "", false
	}
}

// buildingDisplayStatus explains worker progress, because a session with no PR
// has produced no delivery facts to report yet.
func buildingDisplayStatus(session KanbanSessionFacts, now time.Time, noSignalGrace time.Duration) DisplayStatus {
	return noPRDisplayStatus(session, now, noSignalGrace, DisplayIdle)
}

// artifactDisplayStatus is the same reading for a session whose output is
// files rather than a PR: once the worker settles, the files wait on a person.
func artifactDisplayStatus(session KanbanSessionFacts, now time.Time, noSignalGrace time.Duration) DisplayStatus {
	return noPRDisplayStatus(session, now, noSignalGrace, DisplayAwaitingReview)
}

func noPRDisplayStatus(session KanbanSessionFacts, now time.Time, noSignalGrace time.Duration, settled DisplayStatus) DisplayStatus {
	if session.Activity == ActivityActive {
		return DisplayWorking
	}
	if status, ok := workerNeedsAttention(session, now, noSignalGrace); ok {
		return status
	}
	if interruptedWhileIdle(session) {
		return DisplayInterrupted
	}
	return settled
}

// validatingDisplayStatus reports a draft. A worker that needs a person
// outranks everything, and the work AO is doing outranks the review pass that
// asked for it. "Addressing comments" and "Fixing CI" mean the worker is busy on
// them right now, so an idle worker reads as the outcome it is sitting on.
func validatingDisplayStatus(session KanbanSessionFacts, pr KanbanPRFacts, now time.Time, noSignalGrace time.Duration) DisplayStatus {
	if status, ok := workerNeedsAttention(session, now, noSignalGrace); ok {
		return status
	}
	active := session.Activity == ActivityActive
	switch {
	case pr.CI == CIFailing && session.AutoInjectCI && active:
		return DisplayFixingCI
	case changesRequestedOn(pr) && active:
		return DisplayAddressingComments
	case pr.ReviewRun.Running:
		return DisplayReviewing
	case active:
		return DisplayWorking
	case pr.CI == CIFailing:
		return DisplayCIFailing
	case pr.ReviewRun.ChangesRequested:
		return DisplayChangesRequested
	default:
		return DisplayDraft
	}
}

// interruptedWhileIdle reports a worker the person stopped mid-turn. Without
// it, an idle worker with nothing delivered reads as if it had finished and
// was waiting on its own PR or review.
func interruptedWhileIdle(session KanbanSessionFacts) bool {
	return session.Interrupted && session.Activity == ActivityIdle
}

// inReviewDisplayStatus reports what is happening to, or holding up, a PR that
// is out of draft. A worker that needs a person, or one that is
// working right now, outranks it; crediting AO's auto-fix loops requires the
// worker to actually be active, so a stale flag on an idle worker falls
// through to the plain CI/review-facts reading below.
func inReviewDisplayStatus(session KanbanSessionFacts, pr KanbanPRFacts, now time.Time, noSignalGrace time.Duration) DisplayStatus {
	if status, ok := workerNeedsAttention(session, now, noSignalGrace); ok {
		return status
	}
	active := session.Activity == ActivityActive
	switch {
	case pr.CI == CIFailing && session.AutoInjectCI && active:
		return DisplayFixingCI
	case changesRequestedOn(pr) && active:
		return DisplayAddressingComments
	case pr.ExternalReview.Comments && session.AutoInjectReview && active:
		return DisplayAddressingComments
	case pr.ReviewRun.Running:
		return DisplayReviewing
	case active:
		return DisplayWorking
	case pr.CI == CIFailing:
		return DisplayCIFailing
	case pr.Mergeability == MergeConflicting:
		return DisplayMergeConflicts
	case changesRequestedOn(pr):
		return DisplayChangesRequested
	case pr.ExternalReview.Comments:
		return DisplayCommented
	case pr.ReviewRun.Failed && !pr.ReviewRun.Outcome:
		if session.AutoReview && !pr.ReviewRun.RetryExhausted {
			return DisplayRetryingReview
		}
		return DisplayReviewFailed
	case pr.ReviewRun.Cancelled:
		return DisplayReviewCancelled
	// In review only because of its stack: on its own it would be ready.
	case waitsOnStackParent(pr) && prKanbanColumnOnItsOwn(pr) == KanbanReady:
		return DisplayWaitingOnBasePR
	case session.AutoReview && !pr.ReviewRun.Present:
		return DisplayReviewScheduled
	default:
		return DisplayAwaitingReview
	}
}

// changesRequestedOn reports whether anyone asked the worker for changes on the
// PR, whether that was AO's own pass or a person.
func changesRequestedOn(pr KanbanPRFacts) bool {
	return pr.ReviewRun.ChangesRequested || pr.ExternalReview.ChangesRequested
}

// readyDisplayStatus reports how the PR landed, or what is left between an
// approval and the merge button. Merged and closed come first: they are what
// happened to the PR, and nothing the worker does now can override them.
func readyDisplayStatus(session KanbanSessionFacts, pr KanbanPRFacts, now time.Time, noSignalGrace time.Duration) DisplayStatus {
	switch {
	case pr.Merged:
		return DisplayMerged
	case pr.Closed:
		return DisplayClosed
	}
	if status, ok := workerNeedsAttention(session, now, noSignalGrace); ok {
		return status
	}
	switch {
	case session.Activity == ActivityActive:
		return DisplayWorking
	case pr.Mergeability == MergeMergeable:
		return DisplayMergeable
	default:
		return DisplayApproved
	}
}
