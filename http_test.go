package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLogin(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/login" || r.Method != http.MethodPost {
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		var input map[string]string
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Fatal(err)
		}
		if input["email"] != "user@example.com" || input["password"] != "pass" {
			t.Fatal("login payload mismatch")
		}
		http.SetCookie(w, &http.Cookie{Name: "session", Value: "test-session", Path: "/"})
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"test-token"}`))
	}))
	defer server.Close()

	token, cookie, err := login(server.URL, "user@example.com", "pass", "")
	if err != nil {
		t.Fatal(err)
	}
	if token != "test-token" || !strings.Contains(cookie, "session=test-session") {
		t.Fatalf("got token/cookie %q/%q", token, cookie)
	}
}

func TestLoginFailureDoesNotExposePassword(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"invalid credentials"}`))
	}))
	defer server.Close()

	_, _, err := login(server.URL, "user@example.com", "secret-pass", "")
	if err == nil || strings.Contains(err.Error(), "secret-pass") {
		t.Fatalf("unexpected sensitive error: %v", err)
	}
}
