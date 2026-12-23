package chat

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// Bounded because a provider reset holds the settings gate while it waits on sends.
const planSettingsWait = 30 * time.Second

// The header `ao send` and token callers put before a message's own text.
var planSenderHeader = regexp.MustCompile(`^\[(?:from|via) [^\]\n]*\]\s*`)

// cutPlanPrefix removes a leading "/plan" command, keeping any sender header on
// the prompt after it. A bare command leaves nothing.
func cutPlanPrefix(text string) (string, bool) {
	body := strings.TrimLeftFunc(text, unicode.IsSpace)
	header := planSenderHeader.FindString(body)
	rest, ok := strings.CutPrefix(body[len(header):], "/plan")
	if !ok || (rest != "" && strings.TrimLeftFunc(rest, unicode.IsSpace) == rest) {
		return text, false
	}
	if rest = strings.TrimSpace(rest); rest == "" {
		return "", true
	}
	return header + rest, true
}

// applyPlanPrefix enters plan mode for a /plan message and strips the prefix.
// bare reports that nothing is left to send.
func (c *Controller) applyPlanPrefix(ctx context.Context, msg ports.ChatUserMessage) (_ ports.ChatUserMessage, bare bool, _ error) {
	rest, ok := cutPlanPrefix(msg.Text)
	if !ok || c.planMode == nil {
		return msg, false, nil
	}
	supported, err := c.planMode(ctx, c, true)
	if err != nil || !supported {
		return msg, false, err
	}
	msg.Text = rest
	visible := slices.ContainsFunc(msg.Content, func(content ports.ChatContent) bool { return !content.Internal })
	return msg, rest == "" && !visible, nil
}

// isPlanCommand reports a message this provider will treat as /plan.
func (c *Controller) isPlanCommand(ctx context.Context, text string) bool {
	if _, ok := cutPlanPrefix(text); !ok || c.planMode == nil {
		return false
	}
	supported, err := c.planMode(ctx, c, false)
	return err == nil && supported
}

// firstPlanCommand is the index of the first queued /plan message, or len(queue).
func (c *Controller) firstPlanCommand(ctx context.Context, queue []domain.QueuedTurn) int {
	for i, queued := range queue {
		if c.isPlanCommand(ctx, queued.Text) {
			return i
		}
	}
	return len(queue)
}

// planMode reports whether the chat's provider has a plan mode and, with enter,
// switches it on through the same routes as the composer's toggle.
func (s *Service) planMode(ctx context.Context, c *Controller, enter bool) (bool, error) {
	if c.reviewID != "" {
		return false, nil
	}
	native := c.Capabilities().Has(ports.ChatCapabilityPlanMode)
	var configurer ports.ChatConfigOptionController
	var optionID, value string
	if !native {
		var ok bool
		if configurer, ok = c.conv.(ports.ChatConfigOptionController); !ok {
			return false, nil
		}
		options, err := configurer.ListConfigOptions(ctx)
		if errors.Is(err, ErrConfigOptionsUnsupported) {
			return false, nil
		}
		if err != nil {
			return false, errors.Errorf("read plan mode: %w", err)
		}
		optionID, value = planChoice(composerConfigOptions(c.harness, permissionConfigOptions(c.harness, options)))
		if value == "" {
			return false, nil
		}
	}
	if !enter {
		return true, nil
	}
	lockCtx, cancel := context.WithTimeout(ctx, planSettingsWait)
	defer cancel()
	if err := c.settingsGate.lock(lockCtx); err != nil {
		return false, errors.Errorf("enter plan mode: %w", err)
	}
	defer c.settingsGate.unlock()
	var err error
	if native {
		settings := c.Settings()
		settings.PlanMode = true
		_, err = s.setTurnSettingsLocked(ctx, c, c.owner(), settings)
	} else {
		_, err = s.setConfigOptionLocked(ctx, c, configurer, optionID, ports.ChatConfigOptionValue{Select: value})
	}
	if err != nil {
		return false, errors.Errorf("enter plan mode: %w", err)
	}
	return true, nil
}

func planChoice(options []ports.ChatConfigOption) (optionID, value string) {
	for _, option := range options {
		if option.ID != "mode" && option.Category != "mode" {
			continue
		}
		for _, choice := range option.Choices {
			if ports.IsPlanChoice(choice) {
				return option.ID, choice.Value
			}
		}
	}
	return "", ""
}
