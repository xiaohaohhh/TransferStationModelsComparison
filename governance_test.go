package main

import "testing"

func TestGPTVariantIgnoreRulesAreSeparate(t *testing.T) {
	rules := []IgnoreRule{{Provider: "wanju", Kind: "series", Values: []string{"GPT5.6 SOL"}}}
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
	rules := []IgnoreRule{{Provider: "wanju", Kind: "series", Values: []string{"codex-auto-review"}}}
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

func TestGovernanceRestoresProviderModelWhenMappingsAreCleared(t *testing.T) {
	old := Item{Group: "vip", Model: "official", ProviderModel: "vendor-a"}
	previous := Snapshot{Providers: map[string]ProviderResult{"aicat": {Items: []Item{old}}}}
	got := applyGovernance(previous, "aicat", []Item{{Group: "vip", Model: "vendor-a"}}, nil)
	if len(got) != 1 || got[0].Model != "vendor-a" || got[0].ProviderModel != "" || got[0].MissingSuccesses != 0 {
		t.Fatalf("got %#v, want one current quote under the supplier name", got)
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

func TestGovernanceExpiresRemovedGroupAfterSameSeriesCollected(t *testing.T) {
	previous := Snapshot{Providers: map[string]ProviderResult{"aicodelink": {Items: []Item{
		{Group: "codex", Model: "qwen3.8-flash"},
		{Group: "qwen", Model: "qwen3.8-flash"},
	}}}}
	got := applyGovernance(previous, "aicodelink", []Item{{Group: "qwen", Model: "qwen3.8-flash"}}, nil)
	if len(got) != 2 {
		t.Fatalf("got %#v", got)
	}
	for _, item := range got {
		wantExpired := item.Group == "codex"
		if item.SuspectedExpired != wantExpired {
			t.Fatalf("group %q expired = %v, want %v", item.Group, item.SuspectedExpired, wantExpired)
		}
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
	rules := []IgnoreRule{{Provider: "aicat", Kind: "group", Values: []string{"kiro"}}}
	previous := Snapshot{Providers: map[string]ProviderResult{}}
	got := applyGovernance(previous, "aicat", []Item{{Group: "kiro", Model: "gpt-5-pro"}, {Group: "other", Model: "gpt-5-pro"}}, rules)
	if !got[0].Ignored || got[1].Ignored {
		t.Fatalf("unexpected ignore states: %#v", got)
	}
}

func TestIgnoreRulesMatchAnySeriesOrGroupValue(t *testing.T) {
	seriesRules := []IgnoreRule{{Provider: "wanju", Kind: "series", Values: []string{"gpt-5.1", "gpt-5.6 SOL"}}}
	for _, model := range []string{"gpt-5.1", "gpt-5.6-sol"} {
		if !matchesIgnoreRule("wanju", Item{Model: model}, seriesRules) {
			t.Fatalf("series rule did not match %q", model)
		}
	}
	if matchesIgnoreRule("wanju", Item{Model: "gpt-5.6-luna"}, seriesRules) {
		t.Fatal("series rule matched a model outside its values")
	}

	groupRules := []IgnoreRule{{Provider: "aicat", Kind: "group", Values: []string{" Kiro ", "另一个组"}}}
	for _, group := range []string{"kiro", "另一个组"} {
		if !matchesIgnoreRule("aicat", Item{Group: group}, groupRules) {
			t.Fatalf("group rule did not match %q", group)
		}
	}
	if matchesIgnoreRule("aicat", Item{Group: "other"}, groupRules) {
		t.Fatal("group rule matched a group outside its values")
	}
}

func TestCombinedIgnoreRuleMatchesModelsOrGroups(t *testing.T) {
	rule := IgnoreRule{Provider: "aicat", Models: []string{"gpt-5.1"}, Groups: []string{"VIP"}}
	for _, item := range []Item{
		{Model: "GPT-5.1", Group: "other"},
		{Model: "claude-4", Group: " vip "},
	} {
		if !matchesIgnoreRule("aicat", item, []IgnoreRule{rule}) {
			t.Fatalf("combined rule did not match %#v", item)
		}
	}
	if matchesIgnoreRule("aicat", Item{Model: "claude-4", Group: "other"}, []IgnoreRule{rule}) {
		t.Fatal("combined rule matched an item outside both value lists")
	}
	if matchesIgnoreRule("wanju", Item{Model: "gpt-5.1", Group: "VIP"}, []IgnoreRule{rule}) {
		t.Fatal("combined rule matched outside its provider")
	}
}

func TestIgnoreRuleWildcardProviderMatchesAllProviders(t *testing.T) {
	rules := []IgnoreRule{{Provider: "*", Kind: "series", Values: []string{"gpt-5.1", "gpt-5.6-sol"}}}
	for _, provider := range []string{"wanju", "aicat"} {
		for _, model := range []string{"gpt-5.1", "gpt-5.6-sol"} {
			if !matchesIgnoreRule(provider, Item{Model: model}, rules) {
				t.Fatalf("wildcard rule did not match %q on %q", model, provider)
			}
		}
	}
	if matchesIgnoreRule("wanju", Item{Model: "claude-4"}, rules) {
		t.Fatal("wildcard rule matched a model outside its values")
	}
}
