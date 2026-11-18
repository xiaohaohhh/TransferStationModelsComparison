package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type newAPIProvider struct{ config ProviderConfig }

type newAPIEnvelope struct {
	Success bool            `json:"success"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

type newAPIModelPricing struct {
	ModelName     string   `json:"model_name"`
	EnableGroups  []string `json:"enable_groups"`
	EnableGroup   []string `json:"enable_group"`
	ModelRatio    float64  `json:"model_ratio"`
	Completion    float64  `json:"completion_ratio"`
	ModelPrice    float64  `json:"model_price"`
	QuotaType     int      `json:"quota_type"`
	Description   string   `json:"description"`
}

func (m newAPIModelPricing) groups() []string {
	if m.EnableGroups != nil {
		return m.EnableGroups
	}
	return m.EnableGroup
}

type newAPIGroup struct {
	Ratio any    `json:"ratio"`
	Desc  string `json:"desc"`
}

type newAPIAuthResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	Data    struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
		User        struct {
			ID int `json:"id"`
		} `json:"user"`
	} `json:"data"`
}

func (p newAPIProvider) Name() string { return "aicodelink" }

func (p newAPIProvider) Fetch() (FetchResult, error) {
	token, userID, err := newAPIAccess(p.config.BaseURL, p.config.PersonalToken, p.config.UserID, p.config.Username, p.config.Password)
	if err != nil {
		// Anonymous pricing has no authoritative model list. Use it only
		// when no credentials were configured at all.
		if strings.TrimSpace(p.config.PersonalToken) != "" || (strings.TrimSpace(p.config.Username) != "" && strings.TrimSpace(p.config.Password) != "") {
			return FetchResult{HTTPStatus: 401}, err
		}
		if result, fallbackErr := p.fetchAnonymousPricing(); fallbackErr == nil {
			return result, nil
		}
		return FetchResult{HTTPStatus: 401}, err
	}
	result, authErr := p.fetchAuthenticated(token, userID)
	if authErr == nil {
		return result, nil
	}
	// Some NewAPI deployments reject a personal token after its first use.
	// Retry with a fresh account login before reporting the provider as failed.
	if p.config.PersonalToken != "" && (result.HTTPStatus == http.StatusForbidden || result.HTTPStatus == http.StatusUnauthorized) && p.config.Username != "" && p.config.Password != "" {
		token, userID, err = newAPIAccess(p.config.BaseURL, "", p.config.UserID, p.config.Username, p.config.Password)
		if err == nil {
			return p.fetchAuthenticated(token, userID)
		}
	}
	return result, authErr
}

func (p newAPIProvider) fetchAnonymousPricing() (FetchResult, error) {
	pricingBody, status, err := newAPIGetAnonymous(p.config.BaseURL, "/api/pricing")
	if err != nil {
		return FetchResult{HTTPStatus: status}, err
	}
	items, err := parseNewAPIPublicPricing(pricingBody)
	return FetchResult{HTTPStatus: status, Items: items}, err
}

func (p newAPIProvider) fetchAuthenticated(token, userID string) (FetchResult, error) {

	groupsBody, groupsStatus, err := newAPIGet(p.config.BaseURL, "/api/user/self/groups", token, userID)
	if err != nil {
		return FetchResult{HTTPStatus: groupsStatus}, err
	}
	pricingBody, pricingStatus, err := newAPIGet(p.config.BaseURL, "/api/pricing", token, userID)
	if err != nil {
		return FetchResult{HTTPStatus: pricingStatus}, err
	}
	modelsBody, modelsStatus, err := newAPIGet(p.config.BaseURL, "/api/user/models", token, userID)
	if err != nil {
		return FetchResult{HTTPStatus: modelsStatus}, err
	}

	items, err := parseNewAPIItems(groupsBody, pricingBody, modelsBody)
	if err != nil {
		return FetchResult{HTTPStatus: modelsStatus}, err
	}
	return FetchResult{HTTPStatus: modelsStatus, Items: items}, nil
}

func newAPIGetAnonymous(baseURL, path string) ([]byte, int, error) {
	requestURL := strings.TrimRight(baseURL, "/") + path
	req, err := http.NewRequest(http.MethodGet, requestURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "model-price-collector/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, resp.StatusCode, newAPIHTTPError(resp)
	}
	var envelope newAPIEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, resp.StatusCode, fmt.Errorf("NewAPI 匿名响应不是有效 JSON")
	}
	if !envelope.Success {
		return nil, resp.StatusCode, fmt.Errorf("NewAPI 匿名接口未开启: %s", envelope.Message)
	}
	return body, resp.StatusCode, nil
}

func parseNewAPIPublicPricing(body []byte) ([]Item, error) {
	var pricing struct {
		Success    bool                 `json:"success"`
		Message    string               `json:"message"`
		Data       []newAPIModelPricing `json:"data"`
		GroupRatio map[string]float64   `json:"group_ratio"`
		Usable     map[string]string    `json:"usable_group"`
	}
	if err := json.Unmarshal(body, &pricing); err != nil {
		return nil, fmt.Errorf("NewAPI 公共定价 JSON 无效")
	}
	if !pricing.Success {
		return nil, fmt.Errorf("NewAPI 公共定价接口失败: %s", pricing.Message)
	}
	if len(pricing.GroupRatio) == 0 {
		return nil, fmt.Errorf("NewAPI 公共定价未返回分组倍率")
	}
	groups := make(map[string]newAPIGroup, len(pricing.GroupRatio))
	for name, ratio := range pricing.GroupRatio {
		groups[name] = newAPIGroup{Ratio: ratio, Desc: pricing.Usable[name]}
	}
	groupsEnvelope, err := json.Marshal(newAPIEnvelope{Success: true, Data: mustJSON(groups)})
	if err != nil {
		return nil, err
	}
	return parseNewAPIItemsFromPricing(groupsEnvelope, body, nil)
}

func newAPIAccess(baseURL, personalToken, userID, username, password string) (string, string, error) {
	if strings.TrimSpace(personalToken) != "" {
		return strings.TrimSpace(personalToken), strings.TrimSpace(userID), nil
	}
	if username == "" || password == "" {
		return "", "", fmt.Errorf("NewAPI 未配置个人令牌或账号密码")
	}
	body, err := json.Marshal(map[string]string{"username": username, "password": password})
	if err != nil {
		return "", "", err
	}
	requestURL := strings.TrimRight(baseURL, "/") + "/api/user/login"
	req, err := http.NewRequest(http.MethodPost, requestURL, bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "model-price-collector/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	var result newAPIAuthResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", "", fmt.Errorf("NewAPI 登录响应不是有效 JSON")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !result.Success {
		if result.Message == "" {
			result.Message = "登录失败"
		}
		return "", "", fmt.Errorf("NewAPI 登录失败: %s", result.Message)
	}
	token := result.Data.AccessToken
	if token == "" {
		token = result.Data.Token
	}
	if token == "" {
		return "", "", fmt.Errorf("NewAPI 登录未返回访问令牌")
	}
	if userID == "" && result.Data.User.ID > 0 {
		userID = strconv.Itoa(result.Data.User.ID)
	}
	return token, userID, nil
}

func newAPIGet(baseURL, path, token, userID string) ([]byte, int, error) {
	requestURL := strings.TrimRight(baseURL, "/") + path
	if path == "/api/user/models" {
		requestURL += "?" + url.Values{}.Encode()
	}
	req, err := http.NewRequest(http.MethodGet, requestURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("User-Agent", "model-price-collector/1.0")
	if userID != "" {
		req.Header.Set("New-Api-User", userID)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, resp.StatusCode, newAPIHTTPError(resp)
	}
	var envelope newAPIEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, resp.StatusCode, fmt.Errorf("NewAPI 响应不是有效 JSON")
	}
	if !envelope.Success {
		if envelope.Message == "" {
			envelope.Message = "接口返回失败"
		}
		return nil, resp.StatusCode, fmt.Errorf("NewAPI 接口失败: %s", envelope.Message)
	}
	return body, resp.StatusCode, nil
}

func newAPIHTTPError(resp *http.Response) error {
	if strings.EqualFold(resp.Header.Get("Cf-Mitigated"), "challenge") {
		return fmt.Errorf("NewAPI Cloudflare challenge HTTP %d", resp.StatusCode)
	}
	return fmt.Errorf("NewAPI HTTP %d", resp.StatusCode)
}

func parseNewAPIItems(groupsBody, pricingBody, modelsBody []byte) ([]Item, error) {
	return parseNewAPIItemsFromPricing(groupsBody, pricingBody, modelsBody)
}

func parseNewAPIItemsFromPricing(groupsBody, pricingBody, modelsBody []byte) ([]Item, error) {
	var groupsEnvelope newAPIEnvelope
	var pricingEnvelope struct {
		Success    bool                 `json:"success"`
		Message    string               `json:"message"`
		Data       []newAPIModelPricing `json:"data"`
		GroupRatio map[string]float64   `json:"group_ratio"`
		Usable     map[string]string    `json:"usable_group"`
	}
	var modelsEnvelope struct {
		Success bool     `json:"success"`
		Message string   `json:"message"`
		Data    []string `json:"data"`
	}
	if err := json.Unmarshal(groupsBody, &groupsEnvelope); err != nil {
		return nil, fmt.Errorf("NewAPI 分组 JSON 无效")
	}
	if err := json.Unmarshal(pricingBody, &pricingEnvelope); err != nil {
		return nil, fmt.Errorf("NewAPI 定价 JSON 无效")
	}
	if len(modelsBody) > 0 {
		if err := json.Unmarshal(modelsBody, &modelsEnvelope); err != nil {
			return nil, fmt.Errorf("NewAPI 模型 JSON 无效")
		}
	}
	var groupMap map[string]newAPIGroup
	if err := json.Unmarshal(groupsEnvelope.Data, &groupMap); err != nil {
		return nil, fmt.Errorf("NewAPI 分组结构无效")
	}
	allowedModels := make(map[string]bool, len(modelsEnvelope.Data))
	for _, name := range modelsEnvelope.Data {
		allowedModels[strings.TrimSpace(name)] = true
	}
	items := make([]Item, 0)
	for _, model := range pricingEnvelope.Data {
		modelName := strings.TrimSpace(model.ModelName)
		if modelName == "" || (len(allowedModels) > 0 && !allowedModels[modelName]) {
			continue
		}
		for groupName, group := range groupMap {
			if !containsString(model.groups(), groupName) && !containsString(model.groups(), "all") {
				continue
			}
			rate, ok := numberValue(group.Ratio)
			if !ok {
				if fallback, exists := pricingEnvelope.GroupRatio[groupName]; exists {
					rate = fallback
					ok = true
				}
			}
			if !ok || rate <= 0 {
				continue
			}
			completion := model.Completion
			if completion == 0 {
				completion = 1
			}
			item := Item{Provider: "aicodelink", Channel: "aicodelink", Group: groupName, Model: modelName, RateMultiplier: rate, BaseRateMultiplier: 1, EffectiveRateMultiplier: rate, PeakMultiplier: "1"}
			if model.QuotaType == 1 || model.ModelPrice > 0 {
				item.BillingMode = "per_request"
				price := model.ModelPrice * rate
				item.PerRequestPrice = ptr(price)
			} else {
				item.BillingMode = "token"
				item.InputPrice = ptr(model.ModelRatio * 2 * rate)
				item.OutputPrice = ptr(model.ModelRatio * 2 * completion * rate)
			}
			items = append(items, item)
		}
	}
	return items, nil
}

func mustJSON(value any) json.RawMessage {
	data, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return data
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if strings.TrimSpace(value) == target {
			return true
		}
	}
	return false
}

func numberValue(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, true
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		return parsed, err == nil
	default:
		return 0, false
	}
}
