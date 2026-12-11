package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseItemsTokenRateAndNullPricing(t *testing.T) {
	body := []byte(`{
		"code": 0,
		"data": [{
			"name": "main",
			"platforms": [{
				"groups": [{
					"name": "vip",
					"rate_multiplier": 1.25,
					"supported_models": [
						{"name": "keep", "pricing": {"billing_mode": "token", "input_price": 0.00000123456, "output_price": 0.00000234567}},
						{"name": "skip", "pricing": null}
					]
				}]
			}]
		}]
	}`)

	items, err := parseItems("test", body, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 {
		t.Fatalf("got %d items, want 1", len(items))
	}
	if got := *items[0].InputPrice; got != 1.5432 {
		t.Fatalf("input price = %v, want 1.5432", got)
	}
	if got := *items[0].OutputPrice; got != 2.9321 {
		t.Fatalf("output price = %v, want 2.9321", got)
	}
}

func TestParseItemsBusinessFailure(t *testing.T) {
	if _, err := parseItems("test", []byte(`{"code": 1, "message": "denied"}`), false); err == nil {
		t.Fatal("expected business error")
	}
}

func TestApplyModelMappingsPrecedenceAndValidation(t *testing.T) {
	items := []Item{{Model: "Vendor-Exact"}, {Model: "vendor-fast-v2"}, {Model: "Vendor-other"}, {Model: "VENDOR-fast"}}
	mappings := []ModelMapping{
		{Pattern: "vendor-*", OfficialName: "wildcard-name"},
		{Pattern: "Vendor-*", OfficialName: "Vendor-family"},
		{Pattern: "Vendor-Exact", OfficialName: "Official-Exact"},
		{Pattern: "vendor-fast-*", OfficialName: "Official-Fast"},
	}
	if err := validateModelMappings(mappings); err != nil {
		t.Fatal(err)
	}
	applyModelMappings(items, mappings)
	wantModels := []string{"Official-Exact", "wildcard-name", "Vendor-family", "VENDOR-fast"}
	for i, want := range wantModels {
		if items[i].Model != want {
			t.Errorf("item %d model = %q, want %q", i, items[i].Model, want)
		}
	}
	if items[0].ProviderModel != "Vendor-Exact" || items[1].ProviderModel != "vendor-fast-v2" || items[2].ProviderModel != "Vendor-other" || items[3].ProviderModel != "" {
		t.Fatalf("unexpected provider models: %#v", items)
	}
	applyModelMappings(items, nil)
	if items[0].Model != "Vendor-Exact" || items[0].ProviderModel != "" {
		t.Fatalf("cleared rule did not restore the provider model: %#v", items[0])
	}
	if !modelPatternMatches("vendor-*-fast", "vendor-fast-fast") {
		t.Fatal("suffix must match the end even if repeated")
	}
	for _, invalid := range [][]ModelMapping{
		{{Pattern: " ", OfficialName: "x"}},
		{{Pattern: "x", OfficialName: ""}},
		{{Pattern: "x", OfficialName: "*"}},
		{{Pattern: "x", OfficialName: "a"}, {Pattern: "x", OfficialName: "b"}},
	} {
		if err := validateModelMappings(invalid); err == nil {
			t.Errorf("validateModelMappings(%#v) succeeded, want error", invalid)
		}
	}
}

func TestParseItemsSub2APIGroupModelsAndRates(t *testing.T) {
	body := []byte(`{
		"code": 0,
		"data": [{
			"name": "channel",
			"platforms": [{
				"supported_models": [{"name": "platform-model", "pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}}],
				"groups": [{
					"name": "group",
					"rate_multiplier": 2,
					"user_rate_multiplier": 0.5,
					"peak_rate_enabled": false,
					"models": [{"model": "group-model", "pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}}]
				}]
			}]
		}]
	}`)

	items, err := parseItems("test", body, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "group-model" {
		t.Fatalf("got %#v, want the group model", items)
	}
	if items[0].RateMultiplier != 0.5 || items[0].BaseRateMultiplier != 2 || items[0].EffectiveRateMultiplier != 0.5 {
		t.Fatalf("unexpected rates: %#v", items[0])
	}
	if *items[0].InputPrice != 500000 || *items[0].OutputPrice != 1000000 {
		t.Fatalf("unexpected prices: %v/%v", *items[0].InputPrice, *items[0].OutputPrice)
	}
}

func TestParseItemsSub2APIAvailableChannelsEnvelope(t *testing.T) {
	body := []byte(`{
		"success": true,
		"data": [{
			"name": "active-channel",
			"status": "active",
			"platforms": [{
				"platform": "openai",
				"groups": [{"name": "vip", "rate_multiplier": 1}],
				"supported_models": [{
					"name": "available-model",
					"pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}
				}]
			}]
		}, {
			"name": "inactive-channel",
			"status": "inactive",
			"platforms": [{
				"groups": [{"name": "vip", "rate_multiplier": 1}],
				"supported_models": [{
					"name": "stale-model",
					"pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}
				}]
			}]
		}]
	}`)

	items, err := parseItems("test", body, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "available-model" || items[0].Channel != "active-channel" {
		t.Fatalf("got %#v, want only active channel model", items)
	}
}

func TestParseItemsFiltersInactiveGroupPlatform(t *testing.T) {
	body := []byte(`{
		"success": true,
		"data": [{
			"name": "channel",
			"platforms": [
				{
					"platform": "openai",
					"groups": [{"name": "vip", "platform": "openai", "rate_multiplier": 1}],
					"supported_models": [{"name": "available-model", "pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}}]
				},
				{
					"platform": "anthropic",
					"groups": [{"name": "vip", "platform": "openai", "rate_multiplier": 1}],
					"supported_models": [{"name": "wrong-platform-model", "pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}}]
				}
			]
		}]
	}`)

	items, err := parseItems("test", body, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "available-model" {
		t.Fatalf("got %#v, want only the model in its group platform", items)
	}
}

func TestParseNewAPIPublicPricing(t *testing.T) {
	body := []byte(`{
		"success": true,
		"data": [
			{"model_name":"gpt-test","model_ratio":2,"completion_ratio":1.5,"quota_type":0,"enable_group":["vip"]},
			{"model_name":"image-test","model_price":0.3,"quota_type":1,"enable_group":["vip"]}
		],
		"group_ratio": {"vip": 0.5},
		"usable_group": {"vip":"公开分组"}
	}`)
	items, err := parseNewAPIPublicPricing(body)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("got %d items, want 2", len(items))
	}
	if items[0].BillingMode != "token" || *items[0].InputPrice != 2 || *items[0].OutputPrice != 3 {
		t.Fatalf("unexpected token item: %#v", items[0])
	}
	if items[1].BillingMode != "per_request" || *items[1].PerRequestPrice != 0.15 {
		t.Fatalf("unexpected per-request item: %#v", items[1])
	}
}

func TestParseNewAPIItemsFiltersDeletedModels(t *testing.T) {
	groupsBody := []byte(`{"success":true,"data":{"vip":{"ratio":0.5}}}`)
	pricingBody := []byte(`{
		"success": true,
		"data": [
			{"model_name":"deleted-model","model_ratio":2,"enable_group":["vip"]},
			{"model_name":"available-model","model_ratio":2,"enable_group":["vip"]}
		],
		"group_ratio": {"vip": 0.5}
	}`)
	modelsBody := []byte(`{"success":true,"data":["available-model"]}`)

	items, err := parseNewAPIItems(groupsBody, pricingBody, modelsBody)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "available-model" {
		t.Fatalf("got %#v, want only available-model", items)
	}
}

func TestParseNewAPIItemsDoesNotAssignUnscopedModelsToEveryGroup(t *testing.T) {
	groupsBody := []byte(`{"success":true,"data":{"vip":{"ratio":1},"qwen":{"ratio":0.5}}}`)
	pricingBody := []byte(`{
		"success": true,
		"data": [
			{"model_name":"qwen3.8-flash","model_ratio":2,"enable_group":[]},
			{"model_name":"qwen3.8-max","model_ratio":3,"enable_group":["qwen"]}
		],
		"group_ratio": {"vip": 1, "qwen": 0.5}
	}`)

	items, err := parseNewAPIItems(groupsBody, pricingBody, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "qwen3.8-max" || items[0].Group != "qwen" {
		t.Fatalf("got %#v, want only the model explicitly scoped to qwen", items)
	}
}

func TestParseNewAPIItemsUsesPluralEnableGroups(t *testing.T) {
	groupsBody := []byte(`{"success":true,"data":{"qwen":{"ratio":0.5},"codex":{"ratio":1}}}`)
	pricingBody := []byte(`{
		"success": true,
		"data": [
			{"model_name":"qwen3.8-flash","model_ratio":2,"enable_groups":["qwen"]}
		]
	}`)

	items, err := parseNewAPIItems(groupsBody, pricingBody, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Model != "qwen3.8-flash" || items[0].Group != "qwen" {
		t.Fatalf("got %#v, want qwen3.8-flash only in qwen", items)
	}
}

func TestParseNewAPIItemsHonorsExplicitAllGroup(t *testing.T) {
	groupsBody := []byte(`{"success":true,"data":{"qwen":{"ratio":0.5},"codex":{"ratio":1}}}`)
	pricingBody := []byte(`{
		"success": true,
		"data": [
			{"model_name":"all-model","model_ratio":2,"enable_groups":["all"]}
		]
	}`)

	items, err := parseNewAPIItems(groupsBody, pricingBody, nil)
	if err != nil {
		t.Fatal(err)
	}
	groups := make(map[string]bool, len(items))
	for _, item := range items {
		groups[item.Group] = true
	}
	if len(groups) != 2 || !groups["qwen"] || !groups["codex"] {
		t.Fatalf("got %#v, want all-model in qwen and codex", items)
	}
}

func TestParseNewAPIItemsRejectsMalformedGroupRelationship(t *testing.T) {
	groupsBody := []byte(`{"success":true,"data":{"qwen":{"ratio":0.5}}}`)
	pricingBody := []byte(`{
		"success": true,
		"data": [
			{"model_name":"qwen3.8-flash","model_ratio":2,"enable_groups":"qwen"}
		]
	}`)

	if _, err := parseNewAPIItems(groupsBody, pricingBody, nil); err == nil {
		t.Fatal("expected malformed group relationship to fail")
	}
}

func TestNewAPIHTTPErrorIdentifiesCloudflareChallenge(t *testing.T) {
	resp := &http.Response{
		StatusCode: http.StatusForbidden,
		Header:     http.Header{"Cf-Mitigated": []string{"challenge"}},
	}
	if err := newAPIHTTPError(resp); err == nil || !strings.Contains(err.Error(), "Cloudflare challenge HTTP 403") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestNewAPIConfiguredCredentialsDoNotFallBackToAnonymousPricing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/user/login":
			http.Error(w, "unavailable", http.StatusUnauthorized)
		case "/api/pricing":
			_, _ = w.Write([]byte(`{"success":true,"data":[],"group_ratio":{"vip":1}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	provider := newAPIProvider{config: ProviderConfig{
		BaseURL:  server.URL,
		Username: "user",
		Password: "password",
	}}
	if _, err := provider.Fetch(); err == nil {
		t.Fatal("expected authentication failure instead of anonymous pricing fallback")
	}
}

func TestNewAPIFetchUsesAuthoritativeUserModels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/user/self/groups":
			_, _ = w.Write([]byte(`{"success":true,"data":{"vip":{"ratio":0.5}}}`))
		case "/api/pricing":
			_, _ = w.Write([]byte(`{"success":true,"data":[{"model_name":"deleted-model","model_ratio":2,"enable_group":["vip"]},{"model_name":"available-model","model_ratio":2,"enable_group":["vip"]}],"group_ratio":{"vip":0.5}}`))
		case "/api/user/models":
			_, _ = w.Write([]byte(`{"success":true,"data":["available-model"]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	provider := newAPIProvider{config: ProviderConfig{BaseURL: server.URL, PersonalToken: "token", UserID: "1"}}
	result, err := provider.Fetch()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 1 || result.Items[0].Model != "available-model" {
		t.Fatalf("got %#v, want only authoritative model", result.Items)
	}
}

func TestSub2APIFetchUsesAvailableChannels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/login":
			_, _ = w.Write([]byte(`{"access_token":"token"}`))
		case "/api/v1/channels/available":
			_, _ = w.Write([]byte(`{
				"success": true,
				"data": [{
					"name": "active-channel",
					"platforms": [{
						"platform": "openai",
						"groups": [{"name": "vip", "rate_multiplier": 1}],
						"supported_models": [{
							"name": "available-model",
							"pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}
						}]
					}]
				}]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	provider := aicatProvider{config: ProviderConfig{
		BaseURL:       server.URL,
		AvailablePath: "/api/v1/channels/available",
		Email:         "user",
		Password:      "password",
	}}
	result, err := provider.Fetch()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 1 || result.Items[0].Model != "available-model" {
		t.Fatalf("got %#v, want available channel model", result.Items)
	}
}

func TestTuoyuanFetchUsesAvailableChannels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/login":
			_, _ = w.Write([]byte(`{"code":0,"data":{"access_token":"token"}}`))
		case "/api/v1/channels/available":
			if got := r.Header.Get("Authorization"); got != "Bearer token" {
				t.Fatalf("authorization = %q", got)
			}
			_, _ = w.Write([]byte(`{
				"code": 0,
				"data": [{
					"name": "tuoyuan-channel",
					"platforms": [{
						"platform": "openai",
						"groups": [{"name": "vip", "rate_multiplier": 1}],
						"supported_models": [{
							"name": "tuoyuan-model",
							"pricing": {"billing_mode": "token", "input_price": 1, "output_price": 2}
						}]
					}]
				}]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	provider := tuoyuanProvider{config: ProviderConfig{
		BaseURL:       server.URL,
		AvailablePath: "/api/v1/channels/available",
		Email:         "user",
		Password:      "password",
	}}
	result, err := provider.Fetch()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 1 || result.Items[0].Provider != "tuoyuan" || result.Items[0].Model != "tuoyuan-model" {
		t.Fatalf("got %#v, want tuoyuan model", result.Items)
	}
}
