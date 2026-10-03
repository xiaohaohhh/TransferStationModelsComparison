package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func fetchIgnoreRules(endpoint string) []IgnoreRule {
	endpoint = strings.TrimRight(endpoint, "/") + "/api/settings"
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(endpoint)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	var settings struct {
		IgnoreRules []IgnoreRule `json:"ignoreRules"`
	}
	if json.NewDecoder(resp.Body).Decode(&settings) != nil {
		return nil
	}
	return settings.IgnoreRules
}
