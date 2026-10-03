package main

import "testing"

func TestGovernancePreservesIgnoredAndRestoresReappearingOffer(t *testing.T) {
	old := Item{Group: " Kiro ", Model: "gpt-5", Ignored: true, SuspectedExpired: true, MissingSuccesses: 3}
	previous := Snapshot{Providers: map[string]ProviderResult{"aicat": {Items: []Item{old}}}}
	current := []Item{{Group: "kiro", Model: "gpt-5-pro"}}
	got := applyGovernance(previous, "aicat", current, nil)
	if len(got) != 1 || !got[0].Ignored || got[0].SuspectedExpired || got[0].MissingSuccesses != 0 {
		t.Fatalf("got %#v", got)
	}
}

func TestGovernanceMarksMissingOnlyAfterThreeSuccessfulLists(t *testing.T) {
	previous := Snapshot{Providers: map[string]ProviderResult{"aicat": {Items: []Item{{Group: "g", Model: "gpt-5"}}}}}
	for i := 1; i <= 3; i++ {
		got := applyGovernance(previous, "aicat", nil, nil)
		if len(got) != 1 || got[0].MissingSuccesses != i || got[0].SuspectedExpired != (i >= 3) {
			t.Fatalf("after success %d: %#v", i, got)
		}
		previous.Providers["aicat"] = ProviderResult{Items: got}
	}
}

func TestGovernanceSeparatesGroupsAndProviders(t *testing.T) {
	previous := Snapshot{Providers: map[string]ProviderResult{"aicat": {Items: []Item{{Group: "one", Model: "gpt-5", Ignored: true}}}}}
	got := applyGovernance(previous, "wanju", []Item{{Group: "one", Model: "gpt-5"}}, nil)
	if got[0].Ignored {
		t.Fatal("state leaked across providers")
	}
	got = applyGovernance(previous, "aicat", []Item{{Group: "two", Model: "gpt-5"}}, nil)
	if got[0].Ignored {
		t.Fatal("state leaked across groups")
	}
}

func TestIgnoreRulesAreScopedByProviderAndGroup(t *testing.T) {
	rules := []IgnoreRule{{Provider: "aicat", Series: "gpt-5", Group: "kiro"}}
	previous := Snapshot{Providers: map[string]ProviderResult{}}
	got := applyGovernance(previous, "aicat", []Item{{Group: "kiro", Model: "gpt-5-pro"}, {Group: "other", Model: "gpt-5-pro"}}, rules)
	if !got[0].Ignored || got[1].Ignored {
		t.Fatalf("unexpected ignore states: %#v", got)
	}
}
