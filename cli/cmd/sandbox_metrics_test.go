/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

package cmd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/spf13/pflag"

	"github.com/huaweicloud/devspace-devbox/cli/internal/config"
)

const metricsTestSandboxID = "11111111-1111-1111-1111-111111111111"

func TestSandboxMetricsPrintsSingleLineSummary(t *testing.T) {
	server, requests := metricsServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/metrics") {
			writeMetrics(t, w, 2, 1_765_324_800)
			return true
		}
		return false
	})
	defer server.Close()

	out := runMetricsCommand(t, []string{metricsTestSandboxID})

	if !strings.Contains(out, "2 samples") || !strings.Contains(out, "CPU avg") {
		t.Fatalf("unexpected summary output:\n%s", out)
	}
	if got := atomic.LoadInt32(requests); got != 1 {
		t.Fatalf("expected one metrics request, got %d", got)
	}
}

func TestSandboxMetricsPrintsJSONArray(t *testing.T) {
	server, _ := metricsServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/metrics") {
			writeMetrics(t, w, 2, 1_765_324_800)
			return true
		}
		return false
	})
	defer server.Close()

	out := runMetricsCommand(t, []string{metricsTestSandboxID, "--json"})

	var points []map[string]any
	if err := json.Unmarshal([]byte(out), &points); err != nil {
		t.Fatalf("output is not a JSON array: %v\n%s", err, out)
	}
	if len(points) != 2 {
		t.Fatalf("expected 2 points, got %d", len(points))
	}
	if points[0]["timestampUnix"] != float64(1_765_324_800) {
		t.Fatalf("unexpected first point: %v", points[0])
	}
}

func TestSandboxMetricsFollowExitsWhenSandboxStops(t *testing.T) {
	var stateCalls int32
	server, _ := metricsServer(t, func(w http.ResponseWriter, r *http.Request) bool {
		switch {
		case strings.HasSuffix(r.URL.Path, "/metrics"):
			writeMetrics(t, w, 1, 1_765_324_900)
			return true
		case strings.Contains(r.URL.Path, "/sandboxes/"):
			call := atomic.AddInt32(&stateCalls, 1)
			state := "running"
			if call > 1 {
				state = "paused"
			}
			_, _ = fmt.Fprintf(w, `{"state":%q}`, state)
			return true
		}
		return false
	})
	defer server.Close()

	out := runMetricsCommand(t, []string{metricsTestSandboxID, "--follow", "--interval", "1ms"})

	if !strings.Contains(out, "stopped") {
		t.Fatalf("expected follow to report the stopped sandbox:\n%s", out)
	}
}

func TestSandboxMetricsRejectsInvalidBoundsBeforeRequest(t *testing.T) {
	server, requests := metricsServer(t, func(http.ResponseWriter, *http.Request) bool { return false })
	defer server.Close()

	if err := executeMetricsCommand([]string{metricsTestSandboxID, "--start", "20", "--end", "10"}); err == nil {
		t.Fatal("expected an invalid bounds error")
	}
	if got := atomic.LoadInt32(requests); got != 0 {
		t.Fatalf("expected no HTTP requests, got %d", got)
	}
}

func metricsServer(
	t *testing.T, handler func(w http.ResponseWriter, r *http.Request) bool,
) (*httptest.Server, *int32) {
	t.Helper()
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		w.Header().Set("Content-Type", "application/json")
		if handler(w, r) {
			return
		}
		http.NotFound(w, r)
	}))
	previous := config.DefaultServer
	config.DefaultServer = server.URL
	t.Cleanup(func() { config.DefaultServer = previous })
	return server, &requests
}

func writeMetrics(t *testing.T, w http.ResponseWriter, count int, firstUnix int64) {
	t.Helper()
	points := make([]map[string]any, 0, count)
	for i := range count {
		points = append(points, map[string]any{
			"timestamp":         time.Unix(firstUnix+int64(i), 0).UTC().Format(time.RFC3339),
			"timestampUnix":     firstUnix + int64(i),
			"cpuCount":          2,
			"cpuUsedPct":        8.25 + float64(i),
			"memTotal":          1024,
			"memUsed":           512 + i,
			"memCache":          128,
			"diskTotal":         2048,
			"diskUsed":          1024,
			"cpuPossible":       16,
			"cpuTarget":         8,
			"cpuTargetAttempts": 3,
			"cpuWritePendingMs": 1500,
			"envdVersion":       "1.2.3",
		})
	}
	if err := json.NewEncoder(w).Encode(points); err != nil {
		t.Fatalf("encode metrics: %v", err)
	}
}

func runMetricsCommand(t *testing.T, args []string) string {
	t.Helper()
	var out bytes.Buffer
	resetMetricsCommand(t)
	RootCmd.SetOut(&out)
	RootCmd.SetErr(&out)
	RootCmd.SetArgs(append([]string{"sandbox", "metrics"}, args...))
	if err := RootCmd.Execute(); err != nil {
		t.Fatalf("metrics command failed: %v\n%s", err, out.String())
	}
	return out.String()
}

func executeMetricsCommand(args []string) error {
	resetMetricsCommand(nil)
	var out bytes.Buffer
	RootCmd.SetOut(&out)
	RootCmd.SetErr(&out)
	RootCmd.SetArgs(append([]string{"sandbox", "metrics"}, args...))
	return RootCmd.Execute()
}

func resetMetricsCommand(t *testing.T) {
	if t != nil {
		t.Helper()
	}
	sandboxMetricsStart = 0
	sandboxMetricsEnd = 0
	sandboxMetricsJSON = false
	sandboxMetricsFollow = false
	sandboxMetricsInterval = 5 * time.Second
	sandboxMetricsCmd.Flags().VisitAll(func(f *pflag.Flag) {
		f.Changed = false
		if err := f.Value.Set(f.DefValue); err != nil && t != nil {
			t.Fatalf("reset flag %s: %v", f.Name, err)
		}
	})
}
