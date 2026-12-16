/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

package cmd

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/huaweicloud/devspace-devbox/cli/internal/i18n"
)

// executeRoot runs the CLI as a user would (`devbox <args...>`) and returns stdout plus
// the error main turns into an exit code. The parsed flag values survive between calls
// in one process, so the flags these cases touch are restored afterwards.
func executeRoot(t *testing.T, args ...string) (string, string, error) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	defer func() {
		_ = sandboxCmd.Flags().Set("help", "false")
		RootCmd.SetArgs(nil)
		RootCmd.SetOut(nil)
		RootCmd.SetErr(nil)
	}()
	RootCmd.SetArgs(args)
	RootCmd.SetOut(&stdout)
	RootCmd.SetErr(&stderr)
	err := RootCmd.Execute()
	return stdout.String(), stderr.String(), err
}

// TestSandboxUnknownSubcommand covers the reported defect: `sbx <typo>` used to print
// the parent help and exit 0, hiding the mistake from scripts and CI.
func TestSandboxUnknownSubcommand(t *testing.T) {
	cases := []struct {
		name string
		args []string
	}{
		{name: "typo", args: []string{"sbx", "nosuchcmd"}},
		{name: "removed command", args: []string{"sbx", "envs"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stdout, stderr, err := executeRoot(t, tc.args...)
			if err == nil {
				t.Fatalf("%v: expected an error (exit code 1), got nil; stdout:\n%s", tc.args, stdout)
			}
			want := fmt.Sprintf(i18n.T(i18n.Msg.Sandbox.UnknownSubcommand), tc.args[1], sandboxCmd.CommandPath())
			if err.Error() != want {
				t.Errorf("%v: error mismatch:\n got: %q\nwant: %q", tc.args, err.Error(), want)
			}
			if !strings.Contains(stderr, want) {
				t.Errorf("%v: expected %q on stderr, got %q", tc.args, want, stderr)
			}
		})
	}
}

// TestSandboxDefaultPrintsHelp pins the unchanged behaviour: the bare command and its
// help forms still print the parent help and exit 0.
func TestSandboxDefaultPrintsHelp(t *testing.T) {
	cases := []struct {
		name string
		args []string
	}{
		{name: "bare", args: []string{"sbx"}},
		{name: "dash help", args: []string{"sbx", "--help"}},
		{name: "help word", args: []string{"sbx", "help"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stdout, _, err := executeRoot(t, tc.args...)
			if err != nil {
				t.Fatalf("%v: expected exit code 0, got error: %v", tc.args, err)
			}
			for _, want := range []string{"Available Commands:", "create", "metrics"} {
				if !strings.Contains(stdout, want) {
					t.Errorf("%v: help output should contain %q, got:\n%s", tc.args, want, stdout)
				}
			}
		})
	}
}

// TestSandboxSubcommandErrorsUnchanged guards against the parent RunE swallowing the
// existing validation errors of the real subcommands.
func TestSandboxSubcommandErrorsUnchanged(t *testing.T) {
	_, _, err := executeRoot(t, "sbx", "info")
	if err == nil {
		t.Fatal("sbx info without arguments: expected an error, got nil")
	}
	if want := "accepts 1 arg(s), received 0"; !strings.Contains(err.Error(), want) {
		t.Errorf("sbx info without arguments: expected %q in %q", want, err.Error())
	}
	if unknown := fmt.Sprintf(i18n.T(i18n.Msg.Sandbox.UnknownSubcommand), "info", sandboxCmd.CommandPath()); err.Error() == unknown {
		t.Errorf("sbx info must be routed to its own Args validation, got %q", err.Error())
	}
}
