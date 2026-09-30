package main

import (
	"strings"
	"testing"
)

func TestNowShanghaiUsesBeijingOffset(t *testing.T) {
	value := nowShanghai()
	if value.Format("-07:00") != "+08:00" {
		t.Fatalf("offset = %s, want +08:00", value.Format("-07:00"))
	}
	if !strings.Contains(value.Location().String(), "Asia/Shanghai") {
		t.Fatalf("location = %s, want Asia/Shanghai", value.Location())
	}
}
