package store

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/tassis/ramblings-core/internal/work"
)

var project = strings.Repeat("a", 64)

func TestStoreLifecycle(t *testing.T) {
	s := Store{Root: t.TempDir()}
	list, err := s.List(project)
	if err != nil || len(list) != 0 {
		t.Fatalf("initial list = %v, %v", list, err)
	}
	item, err := s.Create(project, "Example")
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Get(project, item.ID)
	if err != nil || !reflect.DeepEqual(got, item) {
		t.Fatalf("get = %+v, %v", got, err)
	}
	updated, err := s.Update(project, item.ID, 1, func(i *work.Item) error {
		i.Title = "Updated"
		return nil
	})
	if err != nil || updated.Revision != 2 {
		t.Fatalf("updated = %+v, %v", updated, err)
	}
	if _, err := s.Update(project, item.ID, 1, func(i *work.Item) error {
		t.Fatal("stale update called callback")
		return nil
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	if _, err := s.Update(project, item.ID, 2, func(i *work.Item) error {
		i.Title = ""
		return nil
	}); err == nil {
		t.Fatal("invalid update accepted")
	}
	got, err = s.Get(project, item.ID)
	if err != nil || !reflect.DeepEqual(got, updated) {
		t.Fatalf("failed update changed state: %+v, %v", got, err)
	}
	list, err = s.List(project)
	if err != nil || len(list) != 1 || !reflect.DeepEqual(list[0], updated) {
		t.Fatalf("list = %+v, %v", list, err)
	}
}

func TestCompetingWriters(t *testing.T) {
	s := Store{Root: t.TempDir()}
	item, err := s.Create(project, "Example")
	if err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{})
	release := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, err := s.Update(project, item.ID, 1, func(i *work.Item) error {
			close(entered)
			<-release
			i.Title = "winner"
			return nil
		})
		if err != nil {
			t.Error(err)
		}
	}()
	<-entered
	_, err = s.Update(project, item.ID, 1, func(i *work.Item) error {
		i.Title = "loser"
		return nil
	})
	close(release)
	wg.Wait()
	if !errors.Is(err, ErrLocked) {
		t.Fatalf("expected lock error, got %v", err)
	}
	got, err := s.Get(project, item.ID)
	if err != nil || got.Title != "winner" || got.Revision != 2 {
		t.Fatalf("get = %+v, %v", got, err)
	}
}

func TestInvalidAndMalformed(t *testing.T) {
	s := Store{Root: t.TempDir()}
	if _, err := s.Get(project, "../outside"); err == nil {
		t.Fatal("invalid ID accepted")
	}
	item, err := s.Create(project, "Example")
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(s.Root, "projects", project, item.ID, "work.json")
	if err := os.WriteFile(p, []byte(`{"schema_version":1}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(project, item.ID); err == nil {
		t.Fatal("malformed item accepted")
	}
}

func TestFailedPublication(t *testing.T) {
	dir := t.TempDir()
	item, err := work.New(project, "Example")
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "work.json")
	if err := os.Mkdir(dest, 0700); err != nil {
		t.Fatal(err)
	}
	if err := write(dir, item); err == nil {
		t.Fatal("publication unexpectedly succeeded")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "work.json" || !entries[0].IsDir() {
		t.Fatalf("failed publication left unexpected entries: %v, %v", entries, err)
	}
}
