package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"time"
)

func requestJSON(url string, headers map[string]string) ([]byte, int, error) {
	return requestJSONWithClient(&http.Client{Timeout: 30 * time.Second}, url, headers)
}

func requestJSONWithClient(client *http.Client, url string, headers map[string]string) ([]byte, int, error) {
	var last error
	lastStatus := 0
	for attempt := 1; attempt <= 3; attempt++ {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil {
			return nil, 0, err
		}
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		resp, err := client.Do(req)
		if err != nil {
			last = err
		} else {
			lastStatus = resp.StatusCode
			body, readErr := io.ReadAll(resp.Body)
			resp.Body.Close()
			if readErr != nil {
				last = readErr
			} else if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				return body, resp.StatusCode, nil
			} else {
				last = fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(body))
				if !retryable(resp.StatusCode) {
					return nil, resp.StatusCode, last
				}
			}
		}
		if attempt < 3 {
			time.Sleep(time.Duration([]int{2, 5}[attempt-1]) * time.Second)
		}
	}
	return nil, lastStatus, last
}

type loginResponse struct {
	AccessToken string          `json:"access_token"`
	Token       string          `json:"token"`
	Message     string          `json:"message"`
	Data        json.RawMessage `json:"data"`
}

func login(baseURL, email, password, cookie string) (string, string, error) {
	if email == "" || password == "" {
		return "", "", fmt.Errorf("登录账号或密码未配置")
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		return "", "", err
	}
	client := &http.Client{Timeout: 30 * time.Second, Jar: jar}
	body, err := json.Marshal(map[string]string{"email": email, "password": password})
	if err != nil {
		return "", "", err
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/api/v1/auth/login"
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Mozilla/5.0")
	req.Header.Set("Accept-Language", "zh-CN")
	origin := req.URL.Scheme + "://" + req.URL.Host
	if strings.HasPrefix(req.URL.Hostname(), "aicat.api.") {
		origin = "https://aicat.sumnece.com"
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Referer", origin+"/login")
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", fmt.Errorf("登录 HTTP %d", resp.StatusCode)
	}
	var result loginResponse
	if err := json.Unmarshal(data, &result); err != nil {
		return "", "", fmt.Errorf("登录响应不是有效 JSON")
	}
	if result.AccessToken == "" && len(result.Data) > 0 {
		var nested struct {
			AccessToken string `json:"access_token"`
			Token       string `json:"token"`
		}
		if json.Unmarshal(result.Data, &nested) == nil {
			result.AccessToken = nested.AccessToken
			if result.Token == "" {
				result.Token = nested.Token
			}
		}
	}
	if result.AccessToken == "" {
		result.AccessToken = result.Token
	}
	if result.AccessToken == "" {
		reason := result.Message
		if reason == "" {
			reason = "未返回 access_token"
		}
		return "", "", fmt.Errorf("登录失败: %s（响应未包含 access_token）", reason)
	}
	responseCookie := cookieHeader(jar, req.URL)
	if responseCookie == "" {
		responseCookie = cookie
	} else if cookie != "" {
		responseCookie += "; " + cookie
	}
	return result.AccessToken, responseCookie, nil
}

func cookieHeader(jar http.CookieJar, target *url.URL) string {
	values := jar.Cookies(target)
	parts := make([]string, 0, len(values))
	for _, value := range values {
		parts = append(parts, value.Name+"="+value.Value)
	}
	return strings.Join(parts, "; ")
}

func retryable(status int) bool {
	return status == 408 || status == 429 || status == 500 || status == 502 || status == 503 || status == 504
}

func decodeResponse(body []byte, target any) error {
	if err := json.NewDecoder(bytes.NewReader(body)).Decode(target); err != nil {
		return fmt.Errorf("invalid JSON: %w; body: %s", err, string(body))
	}
	return nil
}
