package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type ProviderConfig struct {
	Name          string `json:"name"`
	BaseURL       string `json:"base_url"`
	AvailablePath string `json:"available_path,omitempty"`
	Email         string `json:"email,omitempty"`
	Password      string `json:"password,omitempty"`
	Cookie        string `json:"cookie,omitempty"`
	PersonalToken string `json:"personal_token,omitempty"`
	UserID        string `json:"user_id,omitempty"`
	Username      string `json:"username,omitempty"`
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
