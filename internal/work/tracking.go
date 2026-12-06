package work

import (
	"fmt"
	"strings"
	"time"
)

type Criterion struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type Objective struct {
	Objective   string      `json:"objective"`
	Constraints []string    `json:"constraints,omitempty"`
	NonGoals    []string    `json:"non_goals,omitempty"`
	Decisions   []string    `json:"decisions,omitempty"`
	Acceptance  []Criterion `json:"acceptance"`
}

type Mission struct {
	Confirmed    []Objective            `json:"confirmed,omitempty"`
	Proposal     *Objective             `json:"proposal,omitempty"`
	Evidence     map[string]string      `json:"evidence,omitempty"`
	ManualChecks map[string]ManualCheck `json:"manual_checks,omitempty"`
}

// ManualCheck is a request for a user observation of a current criterion.
type ManualCheck struct {
	Reason        string `json:"reason"`
	Steps         string `json:"steps"`
	Expected      string `json:"expected"`
	PriorEvidence string `json:"prior_evidence"`
	Status        string `json:"status"`
	Observation   string `json:"observation,omitempty"`
}

func (c ManualCheck) validate() error {
	if strings.TrimSpace(c.Reason) == "" || strings.TrimSpace(c.Steps) == "" || strings.TrimSpace(c.Expected) == "" || strings.TrimSpace(c.PriorEvidence) == "" {
		return fmt.Errorf("manual check requires reason, steps, expected result and prior evidence")
	}
	switch c.Status {
	case "pending":
		if c.Observation == "" {
			return nil
		}
	case "passed", "failed":
		if strings.TrimSpace(c.Observation) != "" {
			return nil
		}
	}
	return fmt.Errorf("invalid manual check status or observation")
}

type Task struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Status     string   `json:"status"`
	Phase      string   `json:"phase,omitempty"`
	Blocker    string   `json:"blocker,omitempty"`
	Evidence   string   `json:"evidence,omitempty"`
	Notes      string   `json:"notes,omitempty"`
	Acceptance []string `json:"acceptance,omitempty"`
}

func (o Objective) validate() error {
	if strings.TrimSpace(o.Objective) == "" || len(o.Acceptance) == 0 {
		return fmt.Errorf("mission requires an objective and acceptance criteria")
	}
	seen := map[string]bool{}
	for _, c := range o.Acceptance {
		if strings.TrimSpace(c.ID) == "" || strings.TrimSpace(c.Text) == "" || seen[c.ID] {
			return fmt.Errorf("invalid or duplicate acceptance ID %q", c.ID)
		}
		seen[c.ID] = true
	}
	return nil
}

func (i Item) validateTracking() error {
	if i.Mission != nil {
		m := i.Mission
		for _, o := range m.Confirmed {
			if err := o.validate(); err != nil {
				return err
			}
		}
		if m.Proposal != nil {
			if err := m.Proposal.validate(); err != nil {
				return err
			}
		}
		for id, evidence := range m.Evidence {
			if !m.hasCriterion(id) || strings.TrimSpace(evidence) == "" {
				return fmt.Errorf("invalid acceptance evidence %q", id)
			}
		}
		for id, check := range m.ManualChecks {
			if !m.hasCriterion(id) || check.validate() != nil || (check.Status == "passed") != (m.Evidence[id] != "") {
				return fmt.Errorf("invalid manual check %q", id)
			}
		}
	}
	seen := map[string]bool{}
	for _, t := range i.Checklist {
		if strings.TrimSpace(t.ID) == "" || strings.TrimSpace(t.Title) == "" || seen[t.ID] {
			return fmt.Errorf("invalid or duplicate task ID %q", t.ID)
		}
		seen[t.ID] = true
		for _, id := range t.Acceptance {
			if !i.Mission.hasCriterion(id) {
				return fmt.Errorf("task %q references unknown acceptance criterion %q", t.ID, id)
			}
		}
		switch t.Status {
		case "pending", "working", "skipped":
		case "blocked":
			if strings.TrimSpace(t.Blocker) == "" {
				return fmt.Errorf("blocked task requires a reason")
			}
		case "completed":
			if strings.TrimSpace(t.Evidence) == "" {
				return fmt.Errorf("completed task requires evidence")
			}
		default:
			return fmt.Errorf("invalid task status %q", t.Status)
		}
	}
	if i.Status == "completed" {
		return i.ready()
	}
	return nil
}

func (m *Mission) hasCriterion(id string) bool {
	if m == nil || len(m.Confirmed) == 0 {
		return false
	}
	for _, c := range m.Confirmed[len(m.Confirmed)-1].Acceptance {
		if c.ID == id {
			return true
		}
	}
	return false
}

func (i *Item) Propose(o Objective) error {
	if err := o.validate(); err != nil {
		return err
	}
	if i.Mission == nil {
		i.Mission = &Mission{}
	}
	i.Mission.Proposal = &o
	return nil
}

func (i *Item) Confirm() error {
	if i.Mission == nil || i.Mission.Proposal == nil {
		return fmt.Errorf("no mission proposal")
	}
	m := i.Mission
	m.Confirmed = append(m.Confirmed, *m.Proposal)
	m.Proposal = nil
	m.Evidence = nil
	m.ManualChecks = nil
	// Task links belong to the old objective; retain only links still present.
	for n := range i.Checklist {
		task := &i.Checklist[n]
		links := task.Acceptance[:0]
		for _, id := range task.Acceptance {
			if m.hasCriterion(id) {
				links = append(links, id)
			}
		}
		task.Acceptance = links
	}
	i.Status = "active"
	return nil
}

func (i *Item) SetEvidence(id, evidence string) error {
	if !i.Mission.hasCriterion(id) {
		return fmt.Errorf("unknown confirmed acceptance criterion %q", id)
	}
	if i.Mission.Evidence == nil {
		i.Mission.Evidence = map[string]string{}
	}
	if strings.TrimSpace(evidence) == "" {
		delete(i.Mission.Evidence, id)
		delete(i.Mission.ManualChecks, id)
	} else {
		if _, exists := i.Mission.ManualChecks[id]; exists {
			return fmt.Errorf("criterion has a manual check; submit its result or explicitly clear it first")
		}
		i.Mission.Evidence[id] = evidence
	}
	return nil
}

func (i *Item) RequestManualCheck(id string, check ManualCheck) error {
	if i.Status != "active" || !i.Mission.hasCriterion(id) || i.Mission.Proposal != nil {
		return fmt.Errorf("manual check requires an active confirmed criterion without a proposal")
	}
	if i.Mission.Evidence[id] != "" {
		return fmt.Errorf("criterion already has acceptance evidence")
	}
	if previous, exists := i.Mission.ManualChecks[id]; exists && previous.Status == "failed" {
		check.PriorEvidence = previous.PriorEvidence + "\nPrevious user verification failed: " + previous.Observation + "\n" + check.PriorEvidence
	}
	check.Status = "pending"
	check.Observation = ""
	if err := check.validate(); err != nil {
		return err
	}
	if i.Mission.ManualChecks == nil {
		i.Mission.ManualChecks = map[string]ManualCheck{}
	}
	i.Mission.ManualChecks[id] = check
	return nil
}

func (i *Item) SubmitManualCheck(id, result, observation string) error {
	if i.Status != "active" || !i.Mission.hasCriterion(id) || i.Mission.Proposal != nil {
		return fmt.Errorf("manual result requires an active confirmed criterion without a proposal")
	}
	check, exists := i.Mission.ManualChecks[id]
	if !exists || check.Status != "pending" {
		return fmt.Errorf("no pending manual check for %q", id)
	}
	if result != "passed" && result != "failed" {
		return fmt.Errorf("manual result must be passed or failed")
	}
	check.Status = result
	check.Observation = strings.TrimSpace(observation)
	if err := check.validate(); err != nil {
		return err
	}
	i.Mission.ManualChecks[id] = check
	if result == "passed" {
		if i.Mission.Evidence == nil {
			i.Mission.Evidence = map[string]string{}
		}
		i.Mission.Evidence[id] = "User manual verification: " + check.Observation
	}
	return nil
}

func (i *Item) SetTask(t Task, add bool) error {
	for n, existing := range i.Checklist {
		if existing.ID == t.ID {
			if add {
				return fmt.Errorf("task already exists: %s", t.ID)
			}
			i.Checklist[n] = t
			return nil
		}
	}
	if !add {
		return fmt.Errorf("unknown task %q", t.ID)
	}
	i.Checklist = append(i.Checklist, t)
	if i.Status == "draft" && i.Mission == nil {
		i.Status = "active"
	}
	return nil
}

func (i *Item) RemoveTask(id string) error {
	for n, t := range i.Checklist {
		if t.ID == id {
			i.Checklist = append(i.Checklist[:n], i.Checklist[n+1:]...)
			return nil
		}
	}
	return fmt.Errorf("unknown task %q", id)
}

func (i Item) ready() error {
	if i.Mission != nil {
		if len(i.Mission.Confirmed) == 0 || i.Mission.Proposal != nil {
			return fmt.Errorf("completion requires a confirmed mission with no pending proposal")
		}
		for _, c := range i.Mission.Confirmed[len(i.Mission.Confirmed)-1].Acceptance {
			if strings.TrimSpace(i.Mission.Evidence[c.ID]) == "" {
				return fmt.Errorf("missing acceptance evidence: %s", c.ID)
			}
		}
	}
	if i.Mission == nil && len(i.Checklist) == 0 {
		return fmt.Errorf("completion requires a mission or checklist")
	}
	for _, t := range i.Checklist {
		if t.Status != "completed" && t.Status != "skipped" {
			return fmt.Errorf("unfinished task: %s", t.ID)
		}
	}
	return nil
}

func (i *Item) Complete() error {
	if i.Status == "completed" || i.Status == "archived" {
		return fmt.Errorf("work is already closed")
	}
	if err := i.ready(); err != nil {
		return err
	}
	i.Status = "completed"
	now := time.Now().UTC()
	i.CompletedAt = &now
	return nil
}
