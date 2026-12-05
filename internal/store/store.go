package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"time"

	"github.com/tassis/ramblings-core/internal/work"
)

var (
	ErrConflict = errors.New("work item revision conflict")
	ErrLocked   = errors.New("work item is locked")
)

type Store struct {
	Root string
}

func (s Store) directory(project, id string) (string, error) {
	if !work.ValidProjectID(project) || !work.ValidID(id) {
		return "", fmt.Errorf("invalid project or work ID")
	}
	return filepath.Join(s.Root, "projects", project, id), nil
}

func (s Store) Create(project, title string) (work.Item, error) {
	item, err := work.New(project, title)
	if err != nil {
		return work.Item{}, err
	}
	dir, err := s.directory(project, item.ID)
	if err != nil {
		return work.Item{}, err
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return work.Item{}, err
	}
	// Build in a private directory; list readers see only published items.
	tmp, err := os.MkdirTemp(filepath.Dir(dir), ".create-")
	if err != nil {
		return work.Item{}, err
	}
	defer os.RemoveAll(tmp)
	if err := write(tmp, item); err != nil {
		return work.Item{}, err
	}
	if err := os.Rename(tmp, dir); err != nil {
		return work.Item{}, err
	}
	return item, nil
}

func (s Store) Get(project, id string) (work.Item, error) {
	dir, err := s.directory(project, id)
	if err != nil {
		return work.Item{}, err
	}
	f, err := os.Open(filepath.Join(dir, "work.json"))
	if err != nil {
		return work.Item{}, err
	}
	defer f.Close()
	decoder := json.NewDecoder(f)
	decoder.DisallowUnknownFields()
	var item work.Item
	if err := decoder.Decode(&item); err != nil {
		return work.Item{}, err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return work.Item{}, fmt.Errorf("unexpected data after work item JSON")
	}
	if err := item.Validate(); err != nil {
		return work.Item{}, err
	}
	if item.ID != id || item.ProjectID != project {
		return work.Item{}, fmt.Errorf("work item identity does not match its location")
	}
	return item, nil
}

func (s Store) List(project string) ([]work.Item, error) {
	if !work.ValidProjectID(project) {
		return nil, fmt.Errorf("invalid project ID")
	}
	result := []work.Item{}
	entries, err := os.ReadDir(filepath.Join(s.Root, "projects", project))
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !work.ValidID(entry.Name()) {
			continue
		}
		item, err := s.Get(project, entry.Name())
		if err != nil {
			return nil, fmt.Errorf("read work item %s: %w", entry.Name(), err)
		}
		result = append(result, item)
	}
	return result, nil
}

// Update holds a per-item lock across read, revision check and publication.
// A lock left by a crashed process requires explicit operator recovery.
func (s Store) Update(project, id string, expected uint64, change func(*work.Item) error) (work.Item, error) {
	if expected == 0 {
		return work.Item{}, fmt.Errorf("mutation requires --revision")
	}
	dir, err := s.directory(project, id)
	if err != nil {
		return work.Item{}, err
	}
	lock := filepath.Join(dir, ".write.lock")
	if err := os.Mkdir(lock, 0700); err != nil {
		if os.IsExist(err) {
			return work.Item{}, ErrLocked
		}
		return work.Item{}, err
	}
	defer os.Remove(lock)
	item, err := s.Get(project, id)
	if err != nil {
		return work.Item{}, err
	}
	if item.Revision != expected {
		return work.Item{}, fmt.Errorf("%w: expected %d, found %d", ErrConflict, expected, item.Revision)
	}
	if item.Status == "archived" {
		return work.Item{}, fmt.Errorf("archived work is read-only")
	}
	before := item
	// The callback may mutate nested values, so retain the original confirmed history.
	var history []work.Objective
	if item.Mission != nil {
		data, err := json.Marshal(item.Mission.Confirmed)
		if err != nil {
			return work.Item{}, err
		}
		if err := json.Unmarshal(data, &history); err != nil {
			return work.Item{}, err
		}
	}
	if err := change(&item); err != nil {
		return work.Item{}, err
	}
	if item.ID != before.ID || item.ProjectID != before.ProjectID || item.SchemaVersion != before.SchemaVersion || !item.CreatedAt.Equal(before.CreatedAt) {
		return work.Item{}, fmt.Errorf("cannot change work item identity")
	}
	if len(history) > 0 && (item.Mission == nil || len(item.Mission.Confirmed) < len(history) || !reflect.DeepEqual(history, item.Mission.Confirmed[:len(history)])) {
		return work.Item{}, fmt.Errorf("confirmed mission history cannot change")
	}
	item.Revision = before.Revision + 1
	item.UpdatedAt = time.Now().UTC()
	if item.UpdatedAt.Before(before.UpdatedAt) {
		item.UpdatedAt = before.UpdatedAt
	}
	if err := item.Validate(); err != nil {
		return work.Item{}, err
	}
	if err := write(dir, item); err != nil {
		return work.Item{}, err
	}
	return item, nil
}

func write(dir string, item work.Item) error {
	f, err := os.CreateTemp(dir, ".work-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	encoder := json.NewEncoder(f)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(item); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, "work.json"))
}
