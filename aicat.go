package main

const aicatBaseURL = "https://aicat.api.sumnece.com"
const aicatURL = aicatBaseURL + "/api/v1/channels/available?timezone=Asia%2FShanghai"
const aicatEmail = "1044018070@qq.com"
const aicatPassword = "123456789"
const aicatCookie = ""

type aicatProvider struct{}

func (aicatProvider) Name() string { return "aicat" }
func (aicatProvider) Fetch() (FetchResult, error) {
	token, cookie, err := login(aicatBaseURL, aicatEmail, aicatPassword, aicatCookie)
	if err != nil {
		return FetchResult{HTTPStatus: 401}, err
	}
	body, status, err := requestJSON(aicatURL, map[string]string{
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
