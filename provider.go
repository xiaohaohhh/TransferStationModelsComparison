package main

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

type apiResponse struct {
	Code    int          `json:"code"`
	Message string       `json:"message"`
	Data    []apiChannel `json:"data"`
}
type apiEnvelope struct {
	Success bool            `json:"success"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}
type apiChannel struct {
	Name      string        `json:"name"`
	Status    string        `json:"status"`
	Platforms []apiPlatform `json:"platforms"`
}
type apiPlatform struct {
	Platform string     `json:"platform"`
	Groups   []apiGroup `json:"groups"`
	Models   []apiModel `json:"supported_models"`
}
type apiGroup struct {
	Name      string     `json:"name"`
	Rate      float64    `json:"rate_multiplier"`
	UserRate  *float64   `json:"user_rate_multiplier"`
	Platform  string     `json:"platform"`
	Peak      bool       `json:"peak_rate_enabled"`
	PeakStart string     `json:"peak_start"`
	PeakEnd   string     `json:"peak_end"`
	PeakRate  float64    `json:"peak_rate_multiplier"`
	Models    []apiModel `json:"supported_models"`
	ModelsAlt []apiModel `json:"models"`
}
type apiModel struct {
	Name    string      `json:"name"`
	Model   string      `json:"model"`
	ID      string      `json:"id"`
	Display string      `json:"display_name"`
	Pricing *apiPricing `json:"pricing"`
}
type apiPricing struct {
	Billing     string            `json:"billing_mode"`
	Input       float64           `json:"input_price"`
	Output      float64           `json:"output_price"`
	PerRequest  float64           `json:"per_request_price"`
	ImageOutput float64           `json:"image_output_price"`
	ImageInput  float64           `json:"image_input_price"`
	Intervals   []json.RawMessage `json:"intervals"`
}

func parseItems(provider string, body []byte, allowImage bool) ([]Item, error) {
	var response apiResponse
	if err := decodeResponse(body, &response); err != nil {
		return nil, err
	}
	var envelope apiEnvelope
	if err := json.Unmarshal(body, &envelope); err == nil && envelope.Data != nil {
		var channels []apiChannel
		if err := json.Unmarshal(envelope.Data, &channels); err == nil {
			response.Data = channels
		}
	}
	if response.Code != 0 && (!envelope.Success || envelope.Data == nil) {
		return nil, fmt.Errorf("business code %d: %s", response.Code, response.Message)
	}
	items := make([]Item, 0)
	for _, channel := range response.Data {
		if status := strings.TrimSpace(channel.Status); status != "" && !strings.EqualFold(status, "active") {
			continue
		}
		for _, platform := range channel.Platforms {
			for _, group := range platform.Groups {
				if groupPlatform := strings.TrimSpace(group.Platform); groupPlatform != "" && strings.TrimSpace(platform.Platform) != "" && !strings.EqualFold(groupPlatform, strings.TrimSpace(platform.Platform)) {
					continue
				}
				models := group.Models
				if len(models) == 0 {
					models = group.ModelsAlt
				}
				if len(models) == 0 {
					models = platform.Models
				}
				for _, model := range models {
					modelName := firstNonEmpty(model.Name, model.Model, model.ID, model.Display)
					if modelName == "" {
						continue
					}
					pricing := model.Pricing
					if pricing == nil {
						continue
					}
					billing := pricing.Billing
					if billing == "" {
						billing = "token"
					}
					baseRate := group.Rate
					if baseRate == 0 {
						baseRate = 1
					}
					rate := baseRate
					if group.UserRate != nil {
						rate = *group.UserRate
					}
					peak := 1.0
					if billing == "token" && peakActive(group.Peak, group.PeakStart, group.PeakEnd) {
						if group.PeakRate != 0 {
							peak = group.PeakRate
						}
					}
					effectiveRate := rate * peak
					item := Item{Provider: provider, Channel: strings.TrimSpace(channel.Name), Group: strings.TrimSpace(group.Name), Model: modelName, BillingMode: billing, RateMultiplier: rate, BaseRateMultiplier: baseRate, UserRateMultiplier: group.UserRate, EffectiveRateMultiplier: effectiveRate, Intervals: len(pricing.Intervals), PeakEnabled: group.Peak, PeakMultiplier: strconv.FormatFloat(group.PeakRate, 'f', -1, 64), PeakStart: group.PeakStart, PeakEnd: group.PeakEnd}
					switch billing {
					case "token":
						item.InputPrice = ptr(pricing.Input * effectiveRate * 1000000)
						item.OutputPrice = ptr(pricing.Output * effectiveRate * 1000000)
					case "per_request":
						item.PerRequestPrice = ptr(pricing.PerRequest * rate)
					case "image":
						if allowImage {
							price := pricing.PerRequest
							if price == 0 {
								price = pricing.ImageOutput
							}
							if price == 0 {
								price = pricing.ImageInput
							}
							item.PerRequestPrice = ptr(price * rate)
						} else {
							continue
						}
					default:
						continue
					}
					items = append(items, item)
				}
			}
		}
	}
	return items, nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func peakActive(enabled bool, start, end string) bool {
	if !enabled || start == "" || end == "" {
		return false
	}
	parse := func(value string) (int, bool) {
		parsed, err := time.Parse("15:04", value)
		if err != nil {
			return 0, false
		}
		return parsed.Hour()*60 + parsed.Minute(), true
	}
	begin, okBegin := parse(start)
	finish, okFinish := parse(end)
	if !okBegin || !okFinish || begin >= finish {
		return false
	}
	now := nowShanghai()
	minute := now.Hour()*60 + now.Minute()
	return minute >= begin && minute < finish
}
func ptr(value float64) *float64 { value = float64(int64(value*10000+0.5)) / 10000; return &value }
func sortItems(items []Item) {
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		rank := func(x string) int {
			if x == "token" {
				return 0
			}
			if x == "per_request" {
				return 1
			}
			if x == "image" {
				return 2
			}
			return 3
		}
		if rank(a.BillingMode) != rank(b.BillingMode) {
			return rank(a.BillingMode) < rank(b.BillingMode)
		}
		price := func(x Item) float64 {
			if x.BillingMode == "token" && x.InputPrice != nil {
				return *x.InputPrice
			}
			if x.PerRequestPrice != nil {
				return *x.PerRequestPrice
			}
			return 0
		}
		if price(a) != price(b) {
			return price(a) < price(b)
		}
		if a.Provider != b.Provider {
			return a.Provider < b.Provider
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		return a.Group < b.Group
	})
}
