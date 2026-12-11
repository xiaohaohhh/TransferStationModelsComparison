package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type ProviderConfig struct {
	Name          string         `json:"name"`
	BaseURL       string         `json:"base_url"`
	AvailablePath string         `json:"available_path,omitempty"`
	Email         string         `json:"email,omitempty"`
	Password      string         `json:"password,omitempty"`
	Cookie        string         `json:"cookie,omitempty"`
	PersonalToken string         `json:"personal_token,omitempty"`
	UserID        string         `json:"user_id,omitempty"`
	Username      string         `json:"username,omitempty"`
	ModelMappings []ModelMapping `json:"model_mappings,omitempty"`
}

type ModelMapping struct {
	Pattern      string `json:"pattern"`
	OfficialName string `json:"official_name"`
}

func validateModelMappings(mappings []ModelMapping) error {
	seen := make(map[string]struct{}, len(mappings))
	for i, mapping := range mappings {
		mapping.Pattern = strings.TrimSpace(mapping.Pattern)
		mapping.OfficialName = strings.TrimSpace(mapping.OfficialName)
		if mapping.Pattern == "" || mapping.OfficialName == "" {
			return fmt.Errorf("model_mappings[%d] pattern 和 official_name 不能为空", i)
		}
		if strings.Contains(mapping.OfficialName, "*") {
			return fmt.Errorf("model_mappings[%d] official_name 不能包含 *", i)
		}
		if _, exists := seen[mapping.Pattern]; exists {
			return fmt.Errorf("model_mappings[%d] pattern 重复: %s", i, mapping.Pattern)
		}
		seen[mapping.Pattern] = struct{}{}
		mappings[i] = mapping
	}
	return nil
}

func applyModelMappings(items []Item, mappings []ModelMapping) {
	for i := range items {
		raw := items[i].Model
		if items[i].ProviderModel != "" {
			raw = items[i].ProviderModel
		}
		matched := -1
		for j, mapping := range mappings {
			if !strings.Contains(mapping.Pattern, "*") && raw == mapping.Pattern {
				matched = j
				break
			}
		}
		if matched < 0 {
			for j, mapping := range mappings {
				if strings.Contains(mapping.Pattern, "*") && modelPatternMatches(mapping.Pattern, raw) {
					matched = j
					break
				}
			}
		}
		items[i].Model = raw
		items[i].ProviderModel = ""
		if matched >= 0 && mappings[matched].OfficialName != raw {
			items[i].ProviderModel = raw
			items[i].Model = mappings[matched].OfficialName
		}
	}
}

func modelPatternMatches(pattern, model string) bool {
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == model
	}
	prefix, suffix := parts[0], parts[len(parts)-1]
	end := len(model) - len(suffix)
	if len(prefix) > end || !strings.HasPrefix(model, prefix) || !strings.HasSuffix(model, suffix) {
		return false
	}
	remaining := model[len(prefix):end]
	for _, part := range parts[1 : len(parts)-1] {
		found := strings.Index(remaining, part)
		if found < 0 {
			return false
		}
		remaining = remaining[found+len(part):]
	}
	return true
}

func loadProviderConfigs(dir string) (map[string]ProviderConfig, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		return nil, err
	}
	configs := make(map[string]ProviderConfig, len(files))
	for _, path := range files {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		var cfg ProviderConfig
		if err := json.Unmarshal(data, &cfg); err != nil {
			return nil, fmt.Errorf("读取 %s: %w", path, err)
		}
		if err := validateModelMappings(cfg.ModelMappings); err != nil {
			return nil, fmt.Errorf("读取 %s: %w", path, err)
		}
		cfg = resolveProviderConfig(cfg)
		if cfg.Name == "" {
			cfg.Name = strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
		}
		if cfg.BaseURL == "" {
			return nil, fmt.Errorf("中转站 %s 缺少 base_url", cfg.Name)
		}
		configs[cfg.Name] = cfg
	}
	return configs, nil
}

func resolveProviderConfig(cfg ProviderConfig) ProviderConfig {
	for _, field := range []*string{&cfg.BaseURL, &cfg.AvailablePath, &cfg.Email, &cfg.Password, &cfg.Cookie, &cfg.PersonalToken, &cfg.UserID, &cfg.Username} {
		*field = os.ExpandEnv(*field)
	}
	return cfg
}
