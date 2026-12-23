package chat_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

func TestPlanPrefixEntersPlanMode(t *testing.T) {
	for _, tc := range []struct {
		text     string
		sent     []string
		planning bool
	}{
		{"/plan fix the bug", []string{"fix the bug"}, true},
		{"  /plan\nfix it", []string{"fix it"}, true},
		{"/plan", nil, true},
		{"/plan   ", nil, true},
		{"/planning a trip", []string{"/planning a trip"}, false},
		{"please /plan this", []string{"please /plan this"}, false},
	} {
		for _, native := range []bool{false, true} {
			conv := &modeConversation{fakeConversation: newFakeConversation(), mode: "build"}
			caps := productionCaps()
			caps[ports.ChatCapabilityPlanMode] = native
			conv.setCapabilities(caps)
			h := newHarnessWithConversation(t, conv)

			turn, err := h.svc.Send(context.Background(), testSession, ports.ChatUserMessage{Text: tc.text, Origin: domain.MessageOriginHuman})
			if err != nil {
				t.Fatalf("%q native=%v: %v", tc.text, native, err)
			}
			if got := conv.sentTexts(); !slices.Equal(got, tc.sent) {
				t.Fatalf("%q native=%v: sent %q, want %q", tc.text, native, got, tc.sent)
			}
			planning := conv.mode == "plan"
			if native {
				planning = h.ctrl.Settings().PlanMode
			}
			if planning != tc.planning {
				t.Fatalf("%q native=%v: planning = %v, want %v", tc.text, native, planning, tc.planning)
			}
			if tc.sent == nil && turn.State != domain.TurnStateCompleted {
				t.Fatalf("%q: bare command left turn %q", tc.text, turn.State)
			}
		}
	}
}

func TestPlanPrefixWithoutPlanModeIsSentAsTyped(t *testing.T) {
	h := newHarness(t)
	if _, err := h.svc.Send(context.Background(), testSession, ports.ChatUserMessage{Text: "/plan fix it", Origin: domain.MessageOriginHuman}); err != nil {
		t.Fatal(err)
	}
	if got := h.conv.sentTexts(); !slices.Equal(got, []string{"/plan fix it"}) {
		t.Fatalf("sent %q", got)
	}
}

func TestQueuedPlanCommandSwitchesModeOnlyWhenItRuns(t *testing.T) {
	conv := &modeConversation{fakeConversation: newFakeConversation(), mode: "build"}
	h := newHarnessWithConversation(t, conv)
	ctx := context.Background()
	for _, text := range []string{"first", "second", "/plan", "/plan third"} {
		if _, err := h.svc.Send(ctx, testSession, ports.ChatUserMessage{Text: text, Origin: domain.MessageOriginHuman}); err != nil {
			t.Fatal(err)
		}
	}
	if conv.mode != "build" {
		t.Fatalf("mode = %q while the first turn still runs", conv.mode)
	}
	for turn, next := range []string{"second", "third"} {
		conv.emit(ports.ChatEvent{Kind: ports.ChatEventTurnCompleted, ProviderTurnID: fmt.Sprintf("provider-turn-%d", turn+1), TurnState: domain.TurnStateCompleted})
		for deadline := time.Now().Add(5 * time.Second); !slices.Contains(conv.sentTexts(), next); time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("sent %q, still waiting for %q", conv.sentTexts(), next)
			}
		}
	}
	if got := conv.sentTexts(); !slices.Equal(got, []string{"first", "second", "third"}) || conv.mode != "plan" {
		t.Fatalf("sent %q in mode %q", got, conv.mode)
	}
}

func TestPlanPrefixFromAnAgentIsReadBeforeTextIsFitted(t *testing.T) {
	for text, want := range map[string][]string{
		"/plan fix it":                  {"fix it"},
		"[from mer-2] /plan fix it":     {"[from mer-2] fix it"},
		"[via codex #cli] /plan fix it": {"[via codex #cli] fix it"},
		"[from mer-2] /plan":            nil,
		"[note] /plan fix it":           {"[note] /plan fix it"},
	} {
		conv := newFakeConversation()
		caps := productionCaps()
		caps[ports.ChatCapabilityPlanMode] = true
		conv.setCapabilities(caps)
		h := newHarnessWithConversationAndStoreForHarness(t, conv, func(st *sqlite.Store) chatsvc.Store { return st }, domain.HarnessCodex)

		if _, err := h.svc.Send(context.Background(), testSession, ports.ChatUserMessage{Text: text, Origin: domain.MessageOriginAutomation, SenderSessionID: "mer-2"}); err != nil {
			t.Fatal(err)
		}
		got := conv.sentTexts()
		if strings.HasPrefix(text, "[note]") {
			// An unrecognized header is ordinary agent text, which Codex gets as a file.
			if h.ctrl.Settings().PlanMode || len(got) != 1 {
				t.Fatalf("%q: sent %q, plan mode %v", text, got, h.ctrl.Settings().PlanMode)
			}
			continue
		}
		if !slices.Equal(got, want) || !h.ctrl.Settings().PlanMode {
			t.Fatalf("%q: sent %q, plan mode %v", text, got, h.ctrl.Settings().PlanMode)
		}
	}
}

func TestSteerOrSendGivesPlanCommandItsOwnTurn(t *testing.T) {
	steer := newSteerRecorder()
	conv := &steeringModeConversation{modeConversation: &modeConversation{fakeConversation: steer.fakeConversation, mode: "build"}, steerRecorder: steer}
	h := newHarnessWithConversation(t, conv)
	ctx := context.Background()
	if _, err := h.svc.Send(ctx, testSession, ports.ChatUserMessage{Text: "first", Origin: domain.MessageOriginHuman}); err != nil {
		t.Fatal(err)
	}
	conv.emit(ports.ChatEvent{Kind: ports.ChatEventTurnStarted, ProviderTurnID: "provider-turn-1"})

	result, err := h.svc.SteerOrSend(ctx, testSession, ports.ChatUserMessage{Text: "/plan second", ClientMessageID: "plan-1", Origin: domain.MessageOriginHuman}, false)
	if err != nil {
		t.Fatal(err)
	}
	if result.Steered || result.Turn.State != domain.TurnStateQueued || len(steer.steers()) != 0 {
		t.Fatalf("result = %+v, steers = %d", result, len(steer.steers()))
	}
}

type steeringModeConversation struct {
	*modeConversation
	steerRecorder *steerRecorder
}

func (c *steeringModeConversation) Steer(ctx context.Context, turn string, msg ports.ChatUserMessage) (ports.ChatTurnRef, error) {
	return c.steerRecorder.Steer(ctx, turn, msg)
}
