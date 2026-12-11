package main

import "time"

var beijingLocation = time.FixedZone("Asia/Shanghai", 8*60*60)

type Item struct {
	Provider                string   `json:"provider"`
	Channel                 string   `json:"channel"`
	Group                   string   `json:"group"`
	Model                   string   `json:"model"`
	ProviderModel           string   `json:"provider_model,omitempty"`
	BillingMode             string   `json:"billing_mode"`
	RateMultiplier          float64  `json:"rate_multiplier"`
	BaseRateMultiplier      float64  `json:"base_rate_multiplier,omitempty"`
	UserRateMultiplier      *float64 `json:"user_rate_multiplier,omitempty"`
	EffectiveRateMultiplier float64  `json:"effective_rate_multiplier,omitempty"`
	InputPrice              *float64 `json:"input_price"`
	OutputPrice             *float64 `json:"output_price"`
	PerRequestPrice         *float64 `json:"per_request_price"`
	Intervals               int      `json:"intervals"`
	PeakEnabled             bool     `json:"peak_enabled"`
	PeakMultiplier          string   `json:"peak_multiplier,omitempty"`
	PeakStart               string   `json:"peak_start,omitempty"`
	PeakEnd                 string   `json:"peak_end,omitempty"`
	Ignored                 bool     `json:"ignored,omitempty"`
	SuspectedExpired        bool     `json:"suspected_expired,omitempty"`
	MissingSuccesses        int      `json:"missing_successes,omitempty"`
}

type ProviderResult struct {
	Status        string `json:"status"`
	FetchedAt     string `json:"fetched_at,omitempty"`
	DataFetchedAt string `json:"data_fetched_at,omitempty"`
	HTTPStatus    int    `json:"http_status,omitempty"`
	Attempts      int    `json:"attempts,omitempty"`
	Error         string `json:"error,omitempty"`
	Items         []Item `json:"items"`
}

type Snapshot struct {
	GeneratedAt string                    `json:"generated_at"`
	Providers   map[string]ProviderResult `json:"providers"`
	Items       []Item                    `json:"items"`
}

type FetchResult struct {
	HTTPStatus int
	Items      []Item
}

type Provider interface {
	Name() string
	Fetch() (FetchResult, error)
}

func nowShanghai() time.Time {
	return time.Now().In(beijingLocation)
}
