package httpapi

import (
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
	"github.com/jackc/pgx/v5/pgtype"
)

// ---- 纯函数：从摘要查询行到卡片（DemoSummary）。不起数据库就能单测。----

// summaryCard 把一条摘要查询行摊成 DemoSummary。
//
// 列表 / 榜单 / 相关作品 / 推荐四处产出的是同一种卡片，六个摘要字段
// （no / author / rating / demoType / viewCount / descriptionExcerpt）口径必须一致，
// 所以摊平只写这一处；行类型是 sqlc 生成的四个不同结构体，列集一致但类型不同，
// 只能由各调用方把自己的行拆开传进来。
// 所有字段都来自那一条 SQL 的同一行——这里绝不回库补查，列表逐卡补查就是 N+1。
//
// 恒返回（服务端不省略）：契约把它们声明为可选只是为了滚动发布期间老服务端
// 配新前端时有兜底，不是允许新服务端挑着填。
func summaryCard(
	slug string,
	title, coverURL *string,
	createdAt time.Time,
	no int64,
	authorUsername, authorDisplayName, demoType string,
	ratingAvg float64, ratingCount, viewCount int64,
	description pgtype.Text,
	matchedIn api.DemoSummaryMatchedIn,
	classes []api.ClassificationRef,
) api.DemoSummary {
	rating := api.DemoRating{Average: ratingAvg, Count: int(ratingCount)}
	return api.DemoSummary{
		Slug:           slug,
		Title:          title,
		CoverUrl:       coverURL,
		CreatedAt:      createdAt,
		LifecycleState: api.LifecycleStatePublished,
		// 只在有搜索词时有意义；榜单 / 相关 / 推荐没有搜索词，传 title（见 demos.sql 的注释）。
		MatchedIn: matchedIn,
		// 空数组而不是 nil：契约里这是 required 字段，null 会让前端多一条分支，
		// 而「没打分类」与「加载失败」在界面上本来就该长得不一样。
		Classifications: classes,
		// 档案编号 = demos.id：投稿后不变，只用于展示。
		No:       &no,
		Author:   &api.DemoAuthor{Username: authorUsername, DisplayName: authorDisplayName},
		Rating:   &rating,
		DemoType: &demoType,
		// 列表不带 rating.mine：「我打了几分」只在详情里回显（契约里写明的取舍）。
		ViewCount:          &viewCount,
		DescriptionExcerpt: excerptOf(description),
	}
}

func summaryOf(row store.ListPublishedDemosRow, classes []api.ClassificationRef) api.DemoSummary {
	// 列表查询本身就带了 lifecycle_state = 'published' 的过滤，
	// 所以取出来的行一定是 published——不需要再从结果里读这个字段。
	// 墓碑态不会出现在列表里，descriptionExcerpt 的「墓碑为 null」一格天然走不到。
	return summaryCard(
		row.Slug,
		textPtr(row.Title),
		textPtr(row.CoverUrl),
		row.CreatedAt.Time,
		row.ID,
		row.AuthorUsername,
		row.AuthorDisplayName,
		row.DemoType,
		row.RatingAvg, row.RatingCount, row.ViewCount,
		row.Description,
		// 只在有搜索词时有意义；没搜索词时 SQL 给的也是 title（见 demos.sql 的注释）。
		api.DemoSummaryMatchedIn(row.MatchedIn),
		classes,
	)
}
