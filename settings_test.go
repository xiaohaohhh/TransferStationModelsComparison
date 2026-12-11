package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPublicSettingsDistinguishesMissingAndEmptyMappings(t *testing.T) {
	var missing, empty PublicSettings
	if err := json.Unmarshal([]byte(`{}`), &missing); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{"model_mappings":[]}`), &empty); err != nil {
		t.Fatal(err)
	}
	if missing.ModelMappings != nil {
		t.Fatal("missing global mappings must allow legacy provider fallback")
	}
	if empty.ModelMappings == nil || len(*empty.ModelMappings) != 0 {
		t.Fatal("an explicit empty global list must disable mappings")
	}
}

func TestFetchPublicSettingsParsesProviderPolicies(t *testing.T) {
	mappings := []ModelMapping{{Pattern: "gpt-*", OfficialName: "gpt"}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/settings" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(PublicSettings{
			IgnoreRules:       []IgnoreRule{{ID: "rule-1", Provider: "aicat", Kind: "series", Values: []string{"gpt-5"}}},
			DisabledProviders: []string{"wanju"},
			DeletedProviders:  []string{"old"},
			ModelMappings:     &mappings,
		})
	}))
	defer server.Close()

	got := fetchPublicSettings(server.URL)
	if len(got.IgnoreRules) != 1 || got.IgnoreRules[0].Provider != "aicat" ||
		got.IgnoreRules[0].Kind != "series" || len(got.IgnoreRules[0].Values) != 1 ||
		got.IgnoreRules[0].Values[0] != "gpt-5" {
		t.Fatalf("unexpected ignore rules: %#v", got.IgnoreRules)
	}
	if len(got.DisabledProviders) != 1 || got.DisabledProviders[0] != "wanju" {
		t.Fatalf("unexpected disabled providers: %#v", got.DisabledProviders)
	}
	if len(got.DeletedProviders) != 1 || got.DeletedProviders[0] != "old" {
		t.Fatalf("unexpected deleted providers: %#v", got.DeletedProviders)
	}
	if got.ModelMappings == nil || len(*got.ModelMappings) != 1 || (*got.ModelMappings)[0].Pattern != "gpt-*" ||
		(*got.ModelMappings)[0].OfficialName != "gpt" {
		t.Fatalf("unexpected model mappings: %#v", got.ModelMappings)
	}
}

func TestProviderDispositionIsCaseInsensitiveAndDeleteWins(t *testing.T) {
	settings := PublicSettings{
		DisabledProviders: []string{" WanJu "},
		DeletedProviders:  []string{"AICAT"},
	}
	if got := providerDispositionFor("wanju", settings); got != disableProvider {
		t.Fatalf("wanju disposition = %v, want disable", got)
	}
	if got := providerDispositionFor("aicat", settings); got != deleteProvider {
		t.Fatalf("aicat disposition = %v, want delete", got)
	}
	if got := providerDispositionFor("aicodelink", settings); got != collectProvider {
		t.Fatalf("aicodelink disposition = %v, want collect", got)
	}
}
