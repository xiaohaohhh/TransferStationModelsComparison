package main

const wanjuBaseURL = "https://wanjckn.xyz"
const wanjuURL = wanjuBaseURL + "/api/v1/channels/available?timezone=Asia%2FShanghai"
const wanjuEmail = "1044018070@qq.com"
const wanjuPassword = "zt7194985316"
const wanjuCookie = ""

type wanjuProvider struct{}

func (wanjuProvider) Name() string { return "wanju" }
func (wanjuProvider) Fetch() (FetchResult, error) {
	token, cookie, err := login(wanjuBaseURL, wanjuEmail, wanjuPassword, wanjuCookie)
	if err != nil {
		return FetchResult{HTTPStatus: 401}, err
	}
	body, status, err := requestJSON(wanjuURL, map[string]string{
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
