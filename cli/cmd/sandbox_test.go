/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

package cmd

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/spf13/cobra"

	"github.com/huaweicloud/devspace-devbox/cli/api/rest/manager"
)

// newLifecycleFlagCmd builds a command carrying only the flags buildCreateRequest reads
// for lifecycle handling, so tests never touch the global sandbox create command state.
func newLifecycleFlagCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "create"}
	cmd.Flags().StringVar(&sandboxCreateOnTimeout, "lifecycle.ontimeout", "", "")
	cmd.Flags().StringVar(&sandboxCreateSnapshot, "lifecycle.snapshot", "", "")
	cmd.Flags().BoolVar(&sandboxCreateAutoResume, "lifecycle.autoresume", false, "")
	return cmd
}

func resetLifecycleFlagVars() {
	sandboxCreateOnTimeout = ""
	sandboxCreateSnapshot = ""
	sandboxCreateAutoResume = false
}

func TestBuildCreateRequestLifecycleSnapshot(t *testing.T) {
	t.Cleanup(resetLifecycleFlagVars)

	tests := []struct {
		name    string
		args    []string
		want    manager.SandboxLifecycleSnapshot
		wantErr string
	}{
		{
			name: "filesystem snapshot with pause",
			args: []string{"--lifecycle.ontimeout", "pause", "--lifecycle.snapshot", "filesystem"},
			want: manager.SnapshotFilesystem,
		},
		{
			name: "memory snapshot with pause",
			args: []string{"--lifecycle.ontimeout", "pause", "--lifecycle.snapshot", "memory"},
			want: manager.SnapshotMemory,
		},
		{
			name: "omitted snapshot stays unset",
			args: []string{"--lifecycle.ontimeout", "pause"},
			want: "",
		},
		{
			name:    "filesystem requires pause",
			args:    []string{"--lifecycle.ontimeout", "kill", "--lifecycle.snapshot", "filesystem"},
			wantErr: "requires --lifecycle.ontimeout pause",
		},
		{
			name: "filesystem conflicts with auto resume",
			args: []string{
				"--lifecycle.ontimeout", "pause",
				"--lifecycle.snapshot", "filesystem",
				"--lifecycle.autoresume",
			},
			wantErr: "auto_resume_requires_memory_snapshot",
		},
		{
			name:    "invalid snapshot",
			args:    []string{"--lifecycle.ontimeout", "pause", "--lifecycle.snapshot", "disk"},
			wantErr: "invalid --lifecycle.snapshot",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			resetLifecycleFlagVars()
			cmd := newLifecycleFlagCmd()
			if err := cmd.ParseFlags(tt.args); err != nil {
				t.Fatalf("ParseFlags: %v", err)
			}
			req, _, err := buildCreateRequest(cmd, "base")
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("error = %v, want containing %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if req.Lifecycle == nil {
				t.Fatal("lifecycle is nil")
			}
			if req.Lifecycle.Snapshot != tt.want {
				t.Errorf("snapshot = %q, want %q", req.Lifecycle.Snapshot, tt.want)
			}
		})
	}
}

func TestBuildCreateRequestLifecycleJSON(t *testing.T) {
	t.Cleanup(resetLifecycleFlagVars)
	resetLifecycleFlagVars()

	cmd := newLifecycleFlagCmd()
	if err := cmd.ParseFlags([]string{
		"--lifecycle.ontimeout", "pause",
		"--lifecycle.snapshot", "filesystem",
	}); err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	req, _, err := buildCreateRequest(cmd, "base")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	lifecycle, ok := decoded["lifecycle"].(map[string]any)
	if !ok {
		t.Fatalf("lifecycle missing from body: %s", body)
	}
	if lifecycle["snapshot"] != "filesystem" {
		t.Errorf("snapshot = %v, want filesystem", lifecycle["snapshot"])
	}
}
