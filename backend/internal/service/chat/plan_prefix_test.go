package chat_test

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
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
