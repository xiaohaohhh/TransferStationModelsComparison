package main

import "strings"

type wanjuProvider struct{ config ProviderConfig }

func (p wanjuProvider) Name() string { return "wanju" }
func (p wanjuProvider) Fetch() (FetchResult, error) {
	endpoint := strings.TrimRight(p.config.BaseURL, "/") + p.config.AvailablePath
	token, cookie, err := login(p.config.BaseURL, p.config.Email, p.config.Password, p.config.Cookie)
	if err != nil {
		return FetchResult{HTTPStatus: 401}, err
	}
	body, status, err := requestJSON(endpoint, map[string]string{
		"Accept":            "application/json, text/plain, */*",
		"Authorization":     "Bearer " + token,
		"Cookie":            cookie,
		"Referer":           "https://wanjckn.xyz/available-channels",
		"User-Agent":        "Mozilla/5.0",
		"X-User-UI-Request": "1",
	})
	if err != nil {
		return FetchResult{HTTPStatus: status}, err
	}
	items, err := parseItems("wanju", body, true)
	return FetchResult{HTTPStatus: status, Items: items}, err
}
