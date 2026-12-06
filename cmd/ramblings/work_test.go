package main

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/tassis/ramblings-core/internal/project"
	"github.com/tassis/ramblings-core/internal/work"
)

func TestWorkCLI(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	call := func(args ...string) []byte {
		t.Helper()
		var out, stderr bytes.Buffer
		if code := run(args, &out, &stderr); code != 0 {
			t.Fatalf("exit %d: %s", code, stderr.String())
		}
		return out.Bytes()
	}
	var p project.Project
	if err := json.Unmarshal(call("project", "resolve", "--project", dir, "--json"), &p); err != nil {
		t.Fatal(err)
	}
	var item work.Item
	if err := json.Unmarshal(call("work", "create", "Example", "--project", dir, "--json"), &item); err != nil {
		t.Fatal(err)
	}
	var got work.Item
	if err := json.Unmarshal(call("work", "show", item.ID, "--project-id", p.ID, "--json"), &got); err != nil || !reflect.DeepEqual(got, item) {
		t.Fatalf("show = %+v, %v", got, err)
	}
	var list []work.Item
	if err := json.Unmarshal(call("work", "list", "--project", dir, "--json"), &list); err != nil || len(list) != 1 || !reflect.DeepEqual(list[0], item) {
		t.Fatalf("list = %+v, %v", list, err)
	}
}

func TestChecklistOnlyCompletion(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	call := func(ok bool, args ...string) []byte {
		t.Helper()
		var out, stderr bytes.Buffer
		code := run(append(args, "--project", dir, "--json"), &out, &stderr)
		if (code == 0) != ok {
			t.Fatalf("%v: exit %d: %s", args, code, stderr.String())
		}
		return out.Bytes()
	}
	var item work.Item
	if err := json.Unmarshal(call(true, "work", "create", "Small change"), &item); err != nil {
		t.Fatal(err)
	}
	id := item.ID
	call(false, "work", "complete", id, "--revision", "1")
	call(true, "work", "bind", id, dir, "--revision", "1")
	call(true, "checklist", "add", id, `{"id":"T1","title":"Fix","status":"pending"}`, "--revision", "2")
	call(false, "work", "complete", id, "--revision", "3")
	call(true, "checklist", "update", id, `{"id":"T1","title":"Fix","status":"completed","evidence":"verified"}`, "--revision", "3")
	call(true, "work", "complete", id, "--revision", "4")
	call(false, "work", "complete", id, "--revision", "5")
}

func TestTrackingCLI(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	call := func(ok bool, args ...string) []byte {
		t.Helper()
		var out, stderr bytes.Buffer
		args = append(args, "--project", dir, "--json")
		code := run(args, &out, &stderr)
		if (code == 0) != ok {
			t.Fatalf("%v: exit %d: %s", args, code, stderr.String())
		}
		return out.Bytes()
	}
	var item work.Item
	if err := json.Unmarshal(call(true, "work", "create", "Tracking"), &item); err != nil {
		t.Fatal(err)
	}
	id := item.ID
	objective := `{"objective":"Deliver","acceptance":[{"id":"A1","text":"Verified"}]}`
	call(true, "mission", "propose", id, objective, "--revision", "1")
	call(true, "mission", "confirm", id, "--revision", "2")
	call(true, "checklist", "add", id, `{"id":"T1","title":"Build","status":"completed","evidence":"tests"}`, "--revision", "3")
	call(false, "work", "complete", id, "--revision", "4")
	call(true, "acceptance", "record", id, "A1", "test passed", "--revision", "4")
	call(true, "mission", "propose", id, objective, "--revision", "5")
	call(true, "mission", "confirm", id, "--revision", "6")
	call(false, "work", "complete", id, "--revision", "7")
	call(true, "acceptance", "record", id, "A1", "rechecked", "--revision", "7")
	call(true, "artifact", "write", id, "brief", "# Discussion")
	call(true, "work", "complete", id, "--revision", "8")
	before := call(true, "work", "show", id)
	exported := call(true, "work", "export", id)
	if !bytes.Contains(exported, []byte("# Discussion")) {
		t.Fatalf("missing artifact: %s", exported)
	}
	if !bytes.Equal(before, call(true, "work", "show", id)) {
		t.Fatal("export changed canonical state")
	}
	call(true, "work", "archive", id, "--revision", "9")
	call(false, "acceptance", "clear", id, "A1", "--revision", "10")
}

func TestManualAcceptanceCLI(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	call := func(ok bool, args ...string) []byte {
		t.Helper()
		var out, stderr bytes.Buffer
		code := run(append(args, "--project", dir, "--json"), &out, &stderr)
		if (code == 0) != ok {
			t.Fatalf("%v: exit %d: %s", args, code, stderr.String())
		}
		return out.Bytes()
	}
	var item work.Item
	if err := json.Unmarshal(call(true, "work", "create", "Manual verification"), &item); err != nil {
		t.Fatal(err)
	}
	id := item.ID
	objective := `{"objective":"Deliver","acceptance":[{"id":"A1","text":"Automated"},{"id":"A2","text":"Device"}]}`
	request := `{"reason":"Device unavailable","steps":"Open app","expected":"Page renders","prior_evidence":"Unit tests passed"}`
	call(true, "mission", "propose", id, objective, "--revision", "1")
	call(true, "mission", "confirm", id, "--revision", "2")
	call(true, "acceptance", "record", id, "A1", "automated", "--revision", "3")
	call(true, "acceptance", "request-manual", id, "A2", request, "--revision", "4")
	call(false, "acceptance", "record", id, "A2", "invented", "--revision", "5")
	call(false, "work", "complete", id, "--revision", "5")
	call(false, "acceptance", "submit-manual", id, "A2", "passed", "stale", "--revision", "4")
	failed := call(true, "acceptance", "submit-manual", id, "A2", "failed", "Page blank", "--revision", "5")
	if err := json.Unmarshal(failed, &item); err != nil || item.Mission.ManualChecks["A2"].Observation != "Page blank" || item.Mission.Evidence["A1"] != "automated" || item.Mission.Evidence["A2"] != "" {
		t.Fatalf("failed result incorrect: %s (%v)", failed, err)
	}
	call(false, "work", "complete", id, "--revision", "6")
	call(true, "acceptance", "request-manual", id, "A2", request, "--revision", "6")
	call(true, "mission", "propose", id, objective, "--revision", "7")
	call(false, "acceptance", "submit-manual", id, "A2", "passed", "Page shown", "--revision", "8")
	confirmed := call(true, "mission", "confirm", id, "--revision", "8")
	if err := json.Unmarshal(confirmed, &item); err != nil {
		t.Fatal(err)
	}
	// Decode into a fresh value because omitted fields are not cleared by Unmarshal.
	var current work.Item
	if err := json.Unmarshal(confirmed, &current); err != nil || len(current.Mission.ManualChecks) != 0 || len(current.Mission.Evidence) != 0 {
		t.Fatalf("old acceptance retained: %s (%v)", confirmed, err)
	}
	call(true, "acceptance", "record", id, "A1", "rechecked", "--revision", "9")
	call(true, "acceptance", "request-manual", id, "A2", request, "--revision", "10")
	passed := call(true, "acceptance", "submit-manual", id, "A2", "passed", "Page shown", "--revision", "11")
	if err := json.Unmarshal(passed, &current); err != nil || current.Mission.Evidence["A2"] != "User manual verification: Page shown" {
		t.Fatalf("passed result incorrect: %s (%v)", passed, err)
	}
	call(true, "work", "complete", id, "--revision", "12")
	call(true, "work", "archive", id, "--revision", "13")
}
