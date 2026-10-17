package main

import (
	"regexp"
	"strings"
	"unicode"
)

var gptVariantPattern = regexp.MustCompile(`^gpt-?(\d+)(?:[.-](\d+))?-(luna|terra|sol|astra)(?:-|$)`)

type IgnoreRule struct {
	Provider string `json:"provider"`
	Series   string `json:"series,omitempty"`
	Group    string `json:"group,omitempty"`
}

type GovernanceKey struct {
	Provider string
	Series   string
	Group    string
}

func normalizeGovernancePart(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func governanceSeries(model string) string {
	n := strings.Map(func(r rune) rune {
		if r >= '\uff01' && r <= '\uff5e' {
			return r - 0xfee0
		}
		return r
	}, model)
	n = normalizeGovernancePart(n)
	n = strings.Join(strings.FieldsFunc(n, func(r rune) bool {
		return r == '-' || r == '_' || unicode.IsSpace(r) || (r >= '\u2010' && r <= '\u2015') || r == '\u2212'
	}), "-")
	if match := gptVariantPattern.FindStringSubmatch(n); match != nil {
		version := match[1]
		if match[2] != "" {
			version += "." + match[2]
		}
		return "gpt-" + version + "-" + match[3]
	}
	for _, suffix := range []string{"-thinking", "-reasoning", "-reason", "-coder", "-coding", "-code", "-chat", "-instruct", "-preview", "-latest", "-fast", "-flash", "-pro", "-plus", "-mini", "-small", "-large", "-medium", "-turbo", "-sol", "-terra", "-astra"} {
		if strings.HasSuffix(n, suffix) {
			return strings.TrimSuffix(n, suffix)
		}
	}
	return n
}

func governanceKey(provider string, item Item) GovernanceKey {
	return GovernanceKey{Provider: normalizeGovernancePart(provider), Series: governanceSeries(item.Model), Group: normalizeGovernancePart(item.Group)}
}

func matchesIgnoreRule(provider string, item Item, rules []IgnoreRule) bool {
	for _, rule := range rules {
		if normalizeGovernancePart(rule.Provider) != normalizeGovernancePart(provider) {
			continue
		}
		if rule.Series != "" && governanceSeries(rule.Series) != governanceSeries(item.Model) {
			continue
		}
		if rule.Group != "" && normalizeGovernancePart(rule.Group) != normalizeGovernancePart(item.Group) {
			continue
		}
		if rule.Series != "" || rule.Group != "" {
			return true
		}
	}
	return false
}

func applyGovernance(previous Snapshot, provider string, current []Item, rules []IgnoreRule) []Item {
	previousItems := previous.Providers[provider].Items
	previousByKey := make(map[GovernanceKey]Item, len(previousItems))
	currentKeys := make(map[GovernanceKey]struct{}, len(current))
	for _, item := range previousItems {
		previousByKey[governanceKey(provider, item)] = item
	}
	for i := range current {
		key := governanceKey(provider, current[i])
		currentKeys[key] = struct{}{}
		if old, ok := previousByKey[key]; ok {
			current[i].Ignored = old.Ignored
			current[i].MissingSuccesses = 0
			current[i].SuspectedExpired = false
		}
		current[i].Ignored = current[i].Ignored || matchesIgnoreRule(provider, current[i], rules)
	}
	for key, old := range previousByKey {
		if _, exists := currentKeys[key]; exists {
			continue
		}
		old.MissingSuccesses++
		old.SuspectedExpired = old.MissingSuccesses >= 3
		old.Ignored = old.Ignored || matchesIgnoreRule(provider, old, rules)
		current = append(current, old)
	}
	return current
}
