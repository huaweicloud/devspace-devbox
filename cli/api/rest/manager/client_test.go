/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

package manager

import (
	"encoding/json"
	"io"
	"testing"
)

func TestNewPauseSandboxRequestMemoryBody(t *testing.T) {
	tests := []struct {
		name string
		body PauseSandboxJSONRequestBody
		want string
	}{
		{name: "omitted memory sends empty object", body: PauseOption{}, want: `{}`},
		{name: "memory false is sent verbatim", body: PauseOption{
			Memory: new(false),
		}, want: `{"memory":false}`},
		{name: "memory true is sent verbatim", body: PauseOption{
			Memory: new(true),
		}, want: `{"memory":true}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, err := NewPauseSandboxRequest("https://api.test", "sbx_1", tt.body)
			if err != nil {
				t.Fatalf("NewPauseSandboxRequest: %v", err)
			}
			raw, err := io.ReadAll(req.Body)
			if err != nil {
				t.Fatalf("read body: %v", err)
			}
			if string(raw) != tt.want {
				t.Errorf("body = %s, want %s", raw, tt.want)
			}
		})
	}
}

func TestSandboxLifecycleSnapshotFromWire(t *testing.T) {
	var lifecycle SandboxLifecycle
	if err := json.Unmarshal([]byte(`{"onTimeout":"pause","autoResume":true}`), &lifecycle); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if lifecycle.Snapshot != "" {
		t.Errorf("snapshot = %q, want empty for old servers", lifecycle.Snapshot)
	}
	if err := json.Unmarshal([]byte(`{"onTimeout":"pause","autoResume":false,"snapshot":"filesystem"}`), &lifecycle); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if lifecycle.Snapshot != SnapshotFilesystem {
		t.Errorf("snapshot = %q, want filesystem", lifecycle.Snapshot)
	}
}
