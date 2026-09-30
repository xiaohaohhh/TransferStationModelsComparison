package main

import "strings"

type aicatProvider struct{ config ProviderConfig }

func (p aicatProvider) Name() string { return "aicat" }
func (p aicatProvider) Fetch() (FetchResult, error) {
	endpoint := strings.TrimRight(p.config.BaseURL, "/") + p.config.AvailablePath
	token, cookie, err := login(p.config.BaseURL, p.config.Email, p.config.Password, p.config.Cookie)
	if err != nil {
		return FetchResult{HTTPStatus: 401}, err
	}
	body, status, err := requestJSON(endpoint, map[string]string{
		"Accept":        "application/json, text/plain, */*",
		"Authorization": "Bearer " + token,
		"Cookie":        cookie,
		"User-Agent":    "Mozilla/5.0",
	})
	if err != nil {
		return FetchResult{HTTPStatus: status}, err
	}
	items, err := parseItems("aicat", body, false)
	return FetchResult{HTTPStatus: status, Items: items}, err
}
