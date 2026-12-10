package httpapi

import (
	"slices"
	"strconv"
	"testing"
)

// 作者筛选的大小写归一只在 handler 里做（SQL 只比 lower(profiles.username)），
// 所以这条必须有单测：集成测试要在真库上才跑，本地默认跳过。
func TestFilterAuthorsFoldsCaseAndDeduplicates(t *testing.T) {
	raw := []string{" Alice ", "alice", "", "BOB"}
	got, ok := filterAuthors(&raw)
	if !ok {
		t.Fatal("4 个值不该超限")
	}
	want := []string{"alice", "bob"}
	if !slices.Equal(got, want) {
		t.Fatalf("filterAuthors = %v，想要 %v", got, want)
	}

	over := make([]string, maxFilterValues+1)
	for i := range over {
		over[i] = "user" + strconv.Itoa(i)
	}
	if _, ok := filterAuthors(&over); ok {
		t.Fatalf("超过 %d 个作者应当返回 false", maxFilterValues)
	}
}
