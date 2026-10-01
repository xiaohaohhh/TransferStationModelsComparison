package main

import (
	"net/http"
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

func TestNewAPIHTTPErrorIdentifiesCloudflareChallenge(t *testing.T) {
	resp := &http.Response{
		StatusCode: http.StatusForbidden,
		Header:     http.Header{"Cf-Mitigated": []string{"challenge"}},
	}
	if err := newAPIHTTPError(resp); err == nil || !strings.Contains(err.Error(), "Cloudflare challenge HTTP 403") {
		t.Fatalf("unexpected error: %v", err)
	}
}
