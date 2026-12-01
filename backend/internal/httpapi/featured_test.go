package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
)

func TestListFeaturedDemosUnavailableWithoutDB(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/featured", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未接数据库读精选 = %d，想要 503：%s", rec.Code, rec.Body.String())
	}
	var errBody api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
		t.Fatalf("解析错误体失败: %v", err)
	}
	if errBody.Code != api.Unavailable {
		t.Fatalf("错误码 = %q，想要 %q", errBody.Code, api.Unavailable)
	}
}

func TestListAdminFeaturedUnavailableWithoutServices(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/admin/featured", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未接服务读管理端精选 = %d，想要 503：%s", rec.Code, rec.Body.String())
	}
	var errBody api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
		t.Fatalf("解析错误体失败: %v", err)
	}
	if errBody.Code != api.Unavailable {
		t.Fatalf("错误码 = %q，想要 %q", errBody.Code, api.Unavailable)
	}
}

func TestReplaceAdminFeaturedUnavailableWithoutServices(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/featured", strings.NewReader(`{"slugs":[]}`))
	req.Header.Set("Content-Type", "application/json")
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未接服务写精选 = %d，想要 503：%s", rec.Code, rec.Body.String())
	}
}

func TestReplaceFeaturedRejectsInvalidInputWithoutDB(t *testing.T) {
	svc := &demo.Service{}
	actor := demo.Actor{AccountID: 10, UserID: 20, Role: "admin"}

	if _, err := svc.ReplaceFeatured(context.Background(), actor, nil); !errors.Is(err, demo.ErrInvalidInput) {
		t.Fatalf("nil slugs = %v，想要 ErrInvalidInput", err)
	}
	if _, err := svc.ReplaceFeatured(context.Background(), actor, []string{""}); !errors.Is(err, demo.ErrInvalidInput) {
		t.Fatalf("空 slug = %v，想要 ErrInvalidInput", err)
	}
	if _, err := svc.ReplaceFeatured(context.Background(), actor, []string{"   "}); !errors.Is(err, demo.ErrInvalidInput) {
		t.Fatalf("纯空白 slug = %v，想要 ErrInvalidInput", err)
	}
	if _, err := svc.ReplaceFeatured(context.Background(), actor, []string{"demo-a", "demo-a"}); !errors.Is(err, demo.ErrInvalidInput) {
		t.Fatalf("重复 slug = %v，想要 ErrInvalidInput", err)
	}
	tooMany := make([]string, 51)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("demo-%d", i)
	}
	if _, err := svc.ReplaceFeatured(context.Background(), actor, tooMany); !errors.Is(err, demo.ErrInvalidInput) {
		t.Fatalf("超过 50 条 = %v，想要 ErrInvalidInput", err)
	}
}
