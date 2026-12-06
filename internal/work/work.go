package work

import (
	"crypto/rand"
	"fmt"
	"regexp"
	"strings"
	"time"
)

const SchemaVersion = 1

var (
	projectID = regexp.MustCompile(`^[0-9a-f]{64}$`)
	workID    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
)

type Item struct {
	SchemaVersion int        `json:"schema_version"`
	Revision      uint64     `json:"revision"`
	ID            string     `json:"id"`
	ProjectID     string     `json:"project_id"`
	Title         string     `json:"title"`
	Status        string     `json:"status"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	Worktree      string     `json:"worktree,omitempty"`
	CompletedAt   *time.Time `json:"completed_at,omitempty"`
	Mission       *Mission   `json:"mission,omitempty"`
	Checklist     []Task     `json:"checklist,omitempty"`
}

func ValidProjectID(id string) bool { return projectID.MatchString(id) }
func ValidID(id string) bool        { return workID.MatchString(id) }

func New(project, title string) (Item, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return Item{}, err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	id := fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
	now := time.Now().UTC()
	item := Item{SchemaVersion: SchemaVersion, Revision: 1, ID: id, ProjectID: project, Title: strings.TrimSpace(title), Status: "draft", CreatedAt: now, UpdatedAt: now}
	return item, item.Validate()
}

func (i Item) Validate() error {
	if i.SchemaVersion != SchemaVersion || i.Revision == 0 || !ValidID(i.ID) || !ValidProjectID(i.ProjectID) {
		return fmt.Errorf("invalid work item identity or schema")
	}
	if strings.TrimSpace(i.Title) == "" || i.CreatedAt.IsZero() || i.UpdatedAt.Before(i.CreatedAt) {
		return fmt.Errorf("invalid work item metadata")
	}
	switch i.Status {
	case "draft", "active", "completed", "archived":
		return i.validateTracking()
	default:
		return fmt.Errorf("invalid work item status %q", i.Status)
	}
}
