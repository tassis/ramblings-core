package main

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"

	"github.com/spf13/cobra"
	"github.com/tassis/ramblings-core/internal/work"
)

func decodeArgument(text string, target any) error {
	d := json.NewDecoder(strings.NewReader(text))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return fmt.Errorf("unexpected trailing JSON")
	}
	return nil
}

func trackingRead(use, short string, selectValue func(work.Item) any) *cobra.Command {
	return workCommand(use, short, 1, false, func(c workContext, a []string) (any, error) {
		i, err := c.store.Get(c.project, a[0])
		if err != nil {
			return nil, err
		}
		return selectValue(i), nil
	})
}

func trackingUpdate(use, short string, count int, change func(*work.Item, []string) error) *cobra.Command {
	return workCommand(use, short, count, true, func(c workContext, a []string) (any, error) {
		return c.store.Update(c.project, a[0], c.revision, func(i *work.Item) error {
			if i.Status == "completed" {
				return fmt.Errorf("completed work is read-only")
			}
			return change(i, a[1:])
		})
	})
}

func newMissionCommand() *cobra.Command {
	group := workGroup("mission", "Manage objectives and revisions")
	show := trackingRead("show <work-id>", "Show mission", func(i work.Item) any { return i.Mission })
	show.Aliases = []string{"list"}
	group.AddCommand(
		show,
		trackingUpdate("propose <work-id> <objective-json>", "Propose an objective", 2, func(i *work.Item, a []string) error {
			var o work.Objective
			if err := decodeArgument(a[0], &o); err != nil {
				return err
			}
			return i.Propose(o)
		}),
		trackingUpdate("confirm <work-id>", "Confirm the proposed objective", 1, func(i *work.Item, a []string) error { return i.Confirm() }),
	)
	return group
}

func newChecklistCommand() *cobra.Command {
	group := workGroup("checklist", "Manage checklist tasks")
	list := trackingRead("list <work-id>", "List tasks", func(i work.Item) any { return i.Checklist })
	list.Aliases = []string{"show"}
	group.AddCommand(list,
		trackingUpdate("add <work-id> <task-json>", "Add a task", 2, func(i *work.Item, a []string) error {
			var t work.Task
			if err := decodeArgument(a[0], &t); err != nil {
				return err
			}
			return i.SetTask(t, true)
		}),
		trackingUpdate("update <work-id> <task-json>", "Replace a task", 2, func(i *work.Item, a []string) error {
			var t work.Task
			if err := decodeArgument(a[0], &t); err != nil {
				return err
			}
			return i.SetTask(t, false)
		}),
		trackingUpdate("remove <work-id> <task-id>", "Remove a task", 2, func(i *work.Item, a []string) error { return i.RemoveTask(a[0]) }),
	)
	return group
}

func newAcceptanceCommand() *cobra.Command {
	group := workGroup("acceptance", "Manage acceptance evidence")
	show := trackingRead("show <work-id>", "Show evidence", func(i work.Item) any {
		if i.Mission == nil {
			return nil
		}
		return i.Mission.Evidence
	})
	show.Aliases = []string{"list"}
	group.AddCommand(show,
		trackingUpdate("record <work-id> <criterion-id> <evidence>", "Record acceptance evidence", 3, func(i *work.Item, a []string) error {
			if strings.TrimSpace(a[1]) == "" {
				return fmt.Errorf("evidence must not be empty")
			}
			return i.SetEvidence(a[0], a[1])
		}),
		trackingUpdate("clear <work-id> <criterion-id>", "Clear acceptance evidence", 2, func(i *work.Item, a []string) error { return i.SetEvidence(a[0], "") }),
		trackingUpdate("request-manual <work-id> <criterion-id> <check-json>", "Request user verification", 3, func(i *work.Item, a []string) error {
			var check work.ManualCheck
			if err := decodeArgument(a[1], &check); err != nil {
				return err
			}
			return i.RequestManualCheck(a[0], check)
		}),
		trackingUpdate("submit-manual <work-id> <criterion-id> <passed|failed> <observation>", "Record an explicit user verification result", 4, func(i *work.Item, a []string) error {
			return i.SubmitManualCheck(a[0], a[1], a[2])
		}),
	)
	return group
}

func newArtifactCommand() *cobra.Command {
	group := workGroup("artifact", "Manage optional Brief and Plan documents")
	group.AddCommand(
		workCommand("show <work-id> <brief|plan>", "Read a document", 2, false, func(c workContext, a []string) (any, error) { return c.store.ReadArtifact(c.project, a[0], a[1]) }),
		workCommand("write <work-id> <brief|plan> <markdown>", "Write a document", 3, false, func(c workContext, a []string) (any, error) {
			return c.store.WriteArtifact(c.project, a[0], a[1], a[2])
		}),
	)
	return group
}
