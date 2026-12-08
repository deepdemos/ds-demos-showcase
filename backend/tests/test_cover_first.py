"""作品库默认排序：有真实封面优先（#678）。

现场口径（issue 原文）：默认打开作品库时，无封面作品（`/media/covers/default.svg`
或空串）与有封面作品混排；最新发布的无图作品会占满第一屏，把有图作品挤到后面。

这里锁四件事：
1. 默认 `newest`：有真实封面的排在无图之前，组内仍按创建时间倒序，且跨页成立；
2. 无图作品仍能被搜索/筛选找到（本排序不改 `q`/`tag` 过滤）；
3. `popular` / `prompt` 等显式排序不被封面优先级污染；
4. `default.svg` 与空串都算「无图」，别把占位图当真实封面。
"""

from __future__ import annotations

import uuid
from datetime import datetime

from app.database import SessionLocal
from app.models import Demo


def _seed(token: str) -> dict[str, str]:
    """造 4 件作品：两张真封面（一新一旧）+ 两张无图（一新一旧）。

    时间与 slug 都按 token 生成，避免与共享测试库里的既有作品互相干扰。
    """
    slugs = {
        "old_cover": f"cf-{token}-old-cover",
        "new_cover": f"cf-{token}-new-cover",
        "new_nocover": f"cf-{token}-new-nocover",
        "old_nocover": f"cf-{token}-old-nocover",
    }
    db = SessionLocal()
    try:
        rows = [
            Demo(
                slug=slugs["old_cover"],
                title=f"封面优先 {token} 旧图",
                description="",
                status="approved",
                cover_url="/media/covers/cf678-old.webp",
                view_count=1,
                created_at=datetime(2026, 1, 1, 0, 0, 0),
                updated_at=datetime(2026, 1, 1, 0, 0, 0),
            ),
            Demo(
                slug=slugs["new_cover"],
                title=f"封面优先 {token} 新图",
                description="",
                status="approved",
                cover_url="/media/covers/cf678-new.webp",
                view_count=2,
                created_at=datetime(2026, 8, 1, 0, 0, 0),
                updated_at=datetime(2026, 8, 1, 0, 0, 0),
            ),
            Demo(
                slug=slugs["new_nocover"],
                title=f"封面优先 {token} 新无图",
                description="",
                status="approved",
                cover_url="/media/covers/default.svg",
                view_count=999,
                prompt="有提示词但无封面",
                created_at=datetime(2026, 9, 1, 0, 0, 0),
                updated_at=datetime(2026, 9, 1, 0, 0, 0),
            ),
            Demo(
                slug=slugs["old_nocover"],
                title=f"封面优先 {token} 旧无图",
                description="",
                status="approved",
                cover_url="",
                view_count=0,
                created_at=datetime(2026, 2, 1, 0, 0, 0),
                updated_at=datetime(2026, 2, 1, 0, 0, 0),
            ),
        ]
        db.add_all(rows)
        db.commit()
    finally:
        db.close()
    return slugs


def _cleanup(slugs: dict[str, str]) -> None:
    db = SessionLocal()
    try:
        db.query(Demo).filter(Demo.slug.in_(list(slugs.values()))).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


def test_default_newest_puts_real_covers_first_across_pages(client):
    token = uuid.uuid4().hex[:8]
    slugs = _seed(token)
    try:
        # 不带 sort（就是默认打开作品库的请求形态）：有图优先、图内按时间倒序、无图在后
        r = client.get(f"/api/v1/demos?q={token}&page_size=10")
        assert r.status_code == 200, r.text
        got = [i["slug"] for i in r.json()["items"]]
        assert got == [
            slugs["new_cover"],
            slugs["old_cover"],
            slugs["new_nocover"],
            slugs["old_nocover"],
        ], f"默认排序应把真实封面排在无图之前：{got}"

        # 跨页：第一页必须全是真实封面；无图只能出现在第二页
        p1 = client.get(f"/api/v1/demos?q={token}&page_size=2").json()["items"]
        p2 = client.get(f"/api/v1/demos?q={token}&page_size=2&page=2").json()["items"]
        assert [i["slug"] for i in p1] == [slugs["new_cover"], slugs["old_cover"]]
        assert [i["slug"] for i in p2] == [slugs["new_nocover"], slugs["old_nocover"]]

        # 搜索/筛选仍能找到无图作品（封面优先级只是排序，不是过滤）
        assert {i["slug"] for i in r.json()["items"]} == set(slugs.values())
    finally:
        _cleanup(slugs)


def test_explicit_sorts_are_not_polluted_by_cover_priority(client):
    token = uuid.uuid4().hex[:8]
    slugs = _seed(token)
    try:
        # 最热：无图作品的 999 浏览必须仍然排第一（不能因为没图被压到后面）
        r = client.get(f"/api/v1/demos?q={token}&sort=popular&page_size=10")
        got = [i["slug"] for i in r.json()["items"]]
        assert got[0] == slugs["new_nocover"], f"popular 不应被封面优先级改写：{got}"

        # 提示词优先：填了 prompt 的无图作品仍排第一
        r = client.get(f"/api/v1/demos?q={token}&sort=prompt&page_size=10")
        got = [i["slug"] for i in r.json()["items"]]
        assert got[0] == slugs["new_nocover"], f"prompt 不应被封面优先级改写：{got}"

        # 随机：样本全部返回（随机序本身不承诺顺序），不因改动漏件
        r = client.get(f"/api/v1/demos?q={token}&sort=random&page_size=10")
        assert {i["slug"] for i in r.json()["items"]} == set(slugs.values())
    finally:
        _cleanup(slugs)
