package main

import "testing"

func TestGPTVariantIgnoreRulesAreSeparate(t *testing.T) {
	rules := []IgnoreRule{{Provider: "wanju", Series: "GPT5.6 SOL"}}
	if !matchesIgnoreRule("wanju", Item{Model: "gpt-5.6-sol"}, rules) {
		t.Fatal("equivalent GPT spellings did not match")
	}
	for _, model := range []string{"gpt-5.6-luna", "gpt-5.6-terra", "gpt-6-sol", "gpt-6.1-sol"} {
		if matchesIgnoreRule("wanju", Item{Model: model}, rules) {
			t.Fatalf("rule incorrectly matched %q", model)
		}
	}
}

func TestIgnoreRulesNormalizeModelSeparators(t *testing.T) {
	rules := []IgnoreRule{{Provider: "wanju", Series: "codex-auto-review"}}
	for _, model := range []string{"codex auto review", "CODEX_auto_review", "codex--auto-review"} {
		if !matchesIgnoreRule("wanju", Item{Model: model}, rules) {
			t.Fatalf("rule did not match %q", model)
		}
	}
	if governanceSeries("gpt-5.1") == governanceSeries("gpt-5.2") {
		t.Fatal("different versions merged")
	}
}

func TestGovernanceNormalizesFutureModelNames(t *testing.T) {
	want := governanceSeries("future-model-99.2")
	for _, model := range []string{"FUTURE_MODEL_99.2", " future  model 99.2 ", "future\u2013model\u201399.2", "\uff26\uff35\uff34\uff35\uff32\uff25\uff0d\uff2d\uff2f\uff24\uff25\uff2c\uff0d\uff19\uff19\uff0e\uff12"} {
		if got := governanceSeries(model); got != want {
			t.Fatalf("%q normalized to %q, want %q", model, got, want)
		}
	}
}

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
