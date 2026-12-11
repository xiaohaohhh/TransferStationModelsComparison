package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var webhookURL = ""

func main() {
	providerName := flag.String("provider", "all", "all|aicat|wanju|aicodelink|tuoyuan")
	output := flag.String("output", "output", "output directory")
	configDir := flag.String("config-dir", "configs/providers", "provider configuration directory")
	settingsURL := flag.String("settings-url", os.Getenv("SETTINGS_API_URL"), "public settings API URL")
	flag.Parse()
	if *providerName != "all" && *providerName != "aicat" && *providerName != "wanju" && *providerName != "aicodelink" && *providerName != "tuoyuan" {
		fmt.Fprintln(os.Stderr, "invalid -provider")
		os.Exit(1)
	}
	if err := os.MkdirAll(*output, 0755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	unlock, err := acquireLock(filepath.Join(*output, ".lock"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer unlock()
	configs, err := loadProviderConfigs(*configDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	registry := map[string]Provider{}
	if cfg, ok := configs["aicat"]; ok {
		registry["aicat"] = aicatProvider{config: cfg}
	}
	if cfg, ok := configs["wanju"]; ok {
		registry["wanju"] = wanjuProvider{config: cfg}
	}
	if cfg, ok := configs["aicodelink"]; ok {
		registry["aicodelink"] = newAPIProvider{config: cfg}
	}
	if cfg, ok := configs["tuoyuan"]; ok {
		registry["tuoyuan"] = tuoyuanProvider{config: cfg}
	}
	selected := []string{"aicat", "wanju", "aicodelink", "tuoyuan"}
	if *providerName != "all" {
		selected = []string{*providerName}
	}
	for _, name := range selected {
		if _, ok := registry[name]; !ok {
			fmt.Fprintf(os.Stderr, "未找到中转站配置: %s\n", name)
			os.Exit(1)
		}
	}
	snapshot := loadSnapshot(filepath.Join(*output, "current.json"))
	settings := fetchPublicSettings(*settingsURL)
	if snapshot.Providers == nil {
		snapshot.Providers = map[string]ProviderResult{}
	}
	for name := range snapshot.Providers {
		if providerDispositionFor(name, settings) == deleteProvider {
			delete(snapshot.Providers, name)
		}
	}
	failed := false
	for _, name := range selected {
		switch providerDispositionFor(name, settings) {
		case deleteProvider:
			delete(snapshot.Providers, name)
			fmt.Printf("%s 已删除，跳过采集\n", name)
			continue
		case disableProvider:
			old := snapshot.Providers[name]
			old.Status = "disabled"
			old.Error = ""
			old.HTTPStatus = 0
			old.Attempts = 0
			if old.Items == nil {
				old.Items = []Item{}
			}
			snapshot.Providers[name] = old
			fmt.Printf("%s 已禁用，跳过采集\n", name)
			continue
		}
		result, err := fetchWithRetry(registry[name])
		now := nowShanghai().Format(timeFormat)
		old := snapshot.Providers[name]
		if err != nil {
			failed = true
			failure := ProviderResult{Status: "failed", FetchedAt: now, HTTPStatus: result.HTTPStatus, Attempts: result.Attempts, Error: err.Error(), Items: old.Items}
			failure.DataFetchedAt = old.DataFetchedAt
			if failure.DataFetchedAt == "" {
				failure.DataFetchedAt = old.FetchedAt
			}
			snapshot.Providers[name] = failure
			fmt.Fprintf(os.Stderr, "%s 失败: %v\n", name, err)
			if webhookURL != "" {
				notify(name, failure)
			}
			continue
		}
		mappings := configs[name].ModelMappings
		if settings.ModelMappings != nil {
			mappings = *settings.ModelMappings
		}
		applyModelMappings(result.Items, mappings)
		result.Items = applyGovernance(snapshot, name, result.Items, settings.IgnoreRules, mappings...)
		snapshot.Providers[name] = ProviderResult{
			Status: "success", FetchedAt: now, DataFetchedAt: now,
			HTTPStatus: result.HTTPStatus, Attempts: result.Attempts, Items: result.Items,
		}
		fmt.Printf("%s 成功: %d 条\n", name, len(result.Items))
	}
	snapshot.GeneratedAt = nowShanghai().Format(timeFormat)
	snapshot.Items = nil
	for _, provider := range snapshot.Providers {
		if provider.Status == "success" {
			snapshot.Items = append(snapshot.Items, provider.Items...)
		}
	}
	sortItems(snapshot.Items)
	if err := writeSnapshot(filepath.Join(*output, "current.json"), snapshot); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if failed {
		os.Exit(1)
	}
}

type fetched struct {
	FetchResult
	Attempts int
}

func fetchWithRetry(provider Provider) (fetched, error) {
	var last error
	var lastResult FetchResult
	for attempt := 1; attempt <= 3; attempt++ {
		result, err := provider.Fetch()
		if err == nil {
			return fetched{result, attempt}, nil
		}
		last = err
		lastResult = result
		if attempt < 3 && (strings.Contains(err.Error(), "HTTP 401") || strings.Contains(err.Error(), "HTTP 403") || strings.Contains(err.Error(), "HTTP 404")) {
			return fetched{FetchResult: lastResult, Attempts: attempt}, last
		}
		if attempt < 3 {
			time.Sleep(time.Duration([]int{2, 5}[attempt-1]) * time.Second)
		}
	}
	return fetched{FetchResult: lastResult, Attempts: 3}, last
}
func loadSnapshot(path string) Snapshot {
	data, err := os.ReadFile(path)
	if err != nil {
		return Snapshot{}
	}
	var s Snapshot
	if json.Unmarshal(data, &s) != nil {
		return Snapshot{}
	}
	return s
}
func writeSnapshot(path string, s Snapshot) error {
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err = os.WriteFile(tmp, append(data, '\n'), 0644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
func notify(name string, result ProviderResult) {
	body, _ := json.Marshal(map[string]any{"provider": name, "status": result.Status, "http_status": result.HTTPStatus, "attempts": result.Attempts, "time": nowShanghai().Format(timeFormat), "error": result.Error})
	req, err := http.NewRequest(http.MethodPost, webhookURL, strings.NewReader(string(body)))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Webhook 失败:", err)
		return
	}
	resp.Body.Close()
}

const timeFormat = "2006-01-02T15:04:05-07:00"

func acquireLock(path string) (func(), error) {
	data := []byte(strconv.Itoa(os.Getpid()) + " " + nowShanghai().Format(timeFormat))
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err == nil {
		_, _ = f.Write(data)
		_ = f.Close()
		return func() { _ = os.Remove(path) }, nil
	}
	old, _ := os.ReadFile(path)
	fields := strings.Fields(string(old))
	if len(fields) > 0 {
		if pid, e := strconv.Atoi(fields[0]); e == nil && pid > 0 {
			return nil, errors.New("锁已存在，无法确认进程状态")
		}
	}
	return nil, errors.New("无法获取锁")
}
