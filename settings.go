package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type PublicSettings struct {
	IgnoreRules       []IgnoreRule    `json:"ignoreRules"`
	DisabledProviders []string        `json:"disabledProviders"`
	DeletedProviders  []string        `json:"deletedProviders"`
	ModelMappings     *[]ModelMapping `json:"model_mappings"`
}

type providerDisposition int

const (
	collectProvider providerDisposition = iota
	disableProvider
	deleteProvider
)

func fetchPublicSettings(endpoint string) PublicSettings {
	if strings.TrimSpace(endpoint) == "" {
		return PublicSettings{}
	}
	endpoint = strings.TrimRight(endpoint, "/") + "/api/settings"
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(endpoint)
	if err != nil {
		return PublicSettings{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return PublicSettings{}
	}
	var settings PublicSettings
	if json.NewDecoder(resp.Body).Decode(&settings) != nil {
		return PublicSettings{}
	}
	return settings
}

func providerListed(name string, providers []string) bool {
	for _, provider := range providers {
		if strings.EqualFold(strings.TrimSpace(name), strings.TrimSpace(provider)) {
			return true
		}
	}
	return false
}

func providerDispositionFor(name string, settings PublicSettings) providerDisposition {
	if providerListed(name, settings.DeletedProviders) {
		return deleteProvider
	}
	if providerListed(name, settings.DisabledProviders) {
		return disableProvider
	}
	return collectProvider
}
