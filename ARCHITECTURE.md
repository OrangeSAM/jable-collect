# Jable Collect 技术架构文档

> 更新时间：2026-11-08（过夜进化任务校准至代码实测状态）

## 概述

Jable Collect 是一个 Chrome MV3 扩展，支持从 Jable.tv 和 MissAV（ws / ai / live 三域名）抓取、整理和浏览收藏视频。数据存储采用 **IndexedDB** 实现本地持久化，支持：

- Jable 收藏页与「稍后观看」两个来源的合并
- MissAV 双轮快照全量对账（官网为唯一事实源，原子替换）与增量同步
- Jable 双向同步（详情页实时收藏、管理页远程取消）
- 跨站合并视图（同番号合并展示，纯读层）
- 同步历史面板（最近 20 条，含失败留痕）

数据全部保存在本地，不向任何服务器上报（统计上报已于 2026-11-07 移除）。

---

## 存储架构

### 技术选型

| 方案 | 优点 | 缺点 |
|------|------|------|
| LocalStorage | 简单，无需适配器 | 容量小（~5MB），不支持复杂查询 |
| IndexedDB | 容量大，支持索引和事务 | API 较复杂 |
| JSON 文件导出 | 便携，易于备份 | 无法增量同步，不支持筛选 |

当前采用 **IndexedDB** 作为主存储，JSON 导入/导出作为辅助功能（导入经 `shared-utils.js` 白名单校验）。

### 数据库 schema

```
数据库名: jable_collect
版本: 5（DB_VERSION = 5，background.js）
仓库: jable_videos（keyPath: videoId） + missav_videos（keyPath: url）
```

**字段定义：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `url` | string | 主键，视频详情页 URL |
| `videoId` | string | 番号（如 `HEYZO-1234`），从 URL 提取 |
| `detailTitle` | string | 视频标题 |
| `imgSrc` / `imgDataSrc` | string | 视频封面图 |
| `preview` | string | 预览视频 URL（可选） |
| `order` | number | 插入顺序，用于保持原始排序 |
| `addedTime` | number | 添加到数据库的时间戳 |
| `inFavorites` | boolean | 是否来自收藏页 |
| `inWatchLater` | boolean | 是否来自"稍后观看" |
| `pageType` | string | 本次抓取来源（向后兼容字段） |

**索引：**

| 索引名 | 字段 | 用途 |
|--------|------|------|
| `videoId` | `videoId` | 按番号查询 |
| `title` | `title` | 按标题搜索 |
| `order` | `order` | 按插入顺序排序 |
| `pageType` | `pageType` | 按来源类型筛选 |

---

## 核心机制

### 双来源合并

同一视频可能同时出现在"收藏页"和"稍后观看"中。系统通过 `inFavorites` 和 `inWatchLater` 两个布尔标记实现**来源合并**，而非覆盖。

**保存逻辑（`background.js:saveVideos`）：**

```
1. 读取现有记录，构建 url -> record 的 Map
2. 遍历待保存的视频：
   - 如果 url 已存在：
     - 保留原有的 order（维持首次插入的顺序）
     - 合并 inFavorites / inWatchLater 标记
   - 如果 url 不存在：
     - 分配新的 order（递增）
     - 初始化 inFavorites / inWatchLater 为 false
   - 根据本次抓取类型（favorites / watchLater）设置对应标记为 true
3. 写入 IndexedDB
```

**显示逻辑（`options.js:getSourceInfo`）：**

| `inFavorites` | `inWatchLater` | 显示 |
|---------------|----------------|------|
| true | true | **双来源** |
| false | true | 稍后观看 |
| true | false | 收藏 |

### 顺序保持

`order` 字段确保视频按首次抓取顺序排列，不受后续同步影响：

- 新视频：`order = maxExistingOrder + 1`
- 已存在视频：保留原有 `order` 不变

排序时按 `order` 字段升序排列。

---

## 数据流

```
┌─────────────────┐      ┌─────────────────┐      ┌─────────────────┐
│   Jable.tv      │      │  content.js    │      │  background.js  │
│  (用户浏览)      │─────▶│  (页面抓取)      │─────▶│  (IndexedDB)    │
└─────────────────┘      └─────────────────┘      └─────────────────┘
                                                           │
                                                           ▼
                         ┌─────────────────┐      ┌─────────────────┐
                         │  options.html   │◀─────│  存储/读取      │
                         │  (管理界面)      │      │                 │
                         └─────────────────┘      └─────────────────┘
```

### 抓取流程（content.js → background.js）

1. 用户点击"获取收藏视频数据"按钮
2. `content.js` 解析当前页面的视频列表
3. 通过 `chrome.runtime.sendMessage` 发送 `syncFavorites` 消息
4. `background.js` 的 `handleMessage` 接收，调用 `saveVideos()`
5. 数据合并后写入 IndexedDB
6. 自动翻页，重复直到所有页面抓取完成

### 管理流程（options.js ↔ background.js）

1. 选项页加载时调用 `getAllVideosFromDB()`
2. `background.js` 从 IndexedDB 读取所有记录
3. 返回给选项页进行筛选、排序、分页展示
4. 用户可执行：删除、导出、导入、清空操作

---

## 模块职责

| 文件 | 职责 |
|------|------|
| `background.js` | IndexedDB 操作、消息路由、MissAV 远程取消/对账、同步历史 |
| `content.js` | Jable 页面解析、全量/增量同步、与 background 通信 |
| `content-jable-detail.js` + `-hook.js` | Jable 详情页实时收藏同步（页面注入 hook） |
| `content-missav.js` | MissAV /saved 解析、双轮快照安全同步、增量同步 |
| `content-missav-detail.js` + `-hook.js` | MissAV 详情页实时收藏/取消（Axios postMessage 桥） |
| `missav-shared.js` | MissAV URL 规范化、番号提取、分页解析（浏览器 + Node 测试共用） |
| `shared-utils.js` | escapeHtml、导入白名单校验、跨站合并、增量扫描、历史条目（共用纯函数） |
| `sync-status-ui.js` | 收藏页同步状态面板（textContent 渲染） |
| `options.js` | 管理页 UI、站点/来源筛选、跨站合并视图、导入导出 |
| `popup.html/js` | 快捷面板：统计、同步入口、最近同步状态与历史 |

---

## 导入/导出

- **导出**：将 IndexedDB 全部数据序列化为 JSON 文件下载
- **导入**：读取 JSON 文件，逐一 `put` 入 IndexedDB（自动触发合并逻辑）

导入时相同 `url` 的记录会合并来源标记，不会覆盖已有数据。

---

## 已知限制

1. 不支持多标签演员/分类筛选（TODO 中）
2. 不支持增量同步（每次全量抓取）
3. 预览视频需要额外请求封面图处的预览视频 URL

---

## 整体模块调用关系

```
┌─────────────────────────────────────────────────────────────┐
│                        用户浏览器                             │
│                                                             │
│  ┌───────────────┐        ┌───────────────────────────────┐ │
│  │  popup.html   │        │       目标网站页面              │ │
│  │  popup.js     │        │  content.js    (jable.tv)     │ │
│  │  PopupManager │        │  content-missav.js (missav.ws)│ │
│  └──────┬────────┘        └──────────────┬────────────────┘ │
│         │ chrome.tabs.sendMessage        │                  │
│         │◄──────────────────────────────►│                  │
│         │       chrome.runtime.sendMessage                  │
│         ├────────────────────────────────────────────────►  │
│         │                                │                  │
│  ┌──────▼────────────────────────────────▼──────────────┐   │
│  │                   background.js                      │   │
│  │  - 消息路由（onMessage handler）                       │   │
│  │  - IndexedDB 读写（saveVideos / getAllVideos 等）      │   │
│  │  - MissAV 远程取消/对账、同步历史                       │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌──────────────────────────────────────────────────────┐   │
│  │           options.html / options.js                  │   │
│  │           OptionsManager（数据管理页）                 │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

---

## 核心调用流程

### 流程一：用户从 Popup 触发同步

```
用户点击扩展图标
  └── PopupManager.init()
        ├── getActiveTab()             // 获取当前标签页
        ├── sendToBackground('getVideoStats')  // 查询数据库统计数字
        └── renderPageContext(url)     // 根据 URL 判断页面类型
              ├── jable.tv/my/favourites/videos-watch-later → 稍后观看
              ├── jable.tv/my/favourites/videos            → 收藏
              ├── missav.ws/*/saved                        → MissAV 收藏
              └── 其他 → 显示「不在可同步页面」提示

用户点击「同步」按钮
  └── PopupManager.handleSync()
        └── chrome.tabs.sendMessage(tabId, { action: 'triggerSyncFromPopup', pageType })
                  │
                  ▼
            content.js / content-missav.js
            chrome.runtime.onMessage 监听
                  └── fetchAllFavoriteVideos(pageType)
```

### 流程二：Jable content.js 抓取数据

```
fetchAllFavoriteVideos(pageType)
  ├── getTotalPage()                  // 解析 DOM 获取总页数
  │     ├── 优先：data-parameters 属性中的页码
  │     ├── 次选：href ?page=N 参数
  │     └── fallback：页码链接最大数字
  │
  └── 循环 page = 1 → totalPage
        ├── favorites   → getJableFavVideo(page)
        │     └── fetch('/my/favourites/videos/?mode=async&...')
        │           → parseJableDomData(html)  // 解析 .col-6 卡片
        └── watchLater → getJableLaterVideo(page)
              └── fetch('/my/favourites/videos-watch-later/?page=N')
                    → parseJableDomData(html)

  每条视频结构:
  { url, videoId, title, imgSrc, preview, coverImg, numericId, pageType }

  全部页面完成后:
  └── chrome.runtime.sendMessage({ action: 'syncFavorites', videos, pageType, site: 'jable' })
```

### 流程三：MissAV content-missav.js 抓取数据

```
fetchAllMissavFavorites()
  ├── getTotalPage()                  // 解析 <a href> 中 ?page=N，取最大值
  └── 循环 page = 1 → totalPage
        └── fetch(getCurrentSavedUrl(page))  // 当前路径 + ?page=N
              → parseMissavDomData(html)     // 解析 .thumbnail.group 卡片

  全部页面完成后:
  └── chrome.runtime.sendMessage({ action: 'syncFavorites', videos, pageType: 'favorites', site: 'missav' })
```

### 流程四：background.js 消息路由

| action | 调用函数 | 说明 |
|--------|----------|------|
| `getVideoStats` | `getVideoStats(site)` | 返回总数、收藏数、稍后观看数 |
| `getAllVideos` | `getAllVideos(site)` / `getAllVideosMerged()` | `site: 'all'` 返回跨站合并视图，否则返回单站全部视频 |
| `getKnownIdentities` | `getKnownIdentities(site)` | 增量同步用：本地已收藏番号与规范化 URL 集合 |
| `saveVideos` | `saveVideos(videos, pageType, site)` | 批量写入/更新 IndexedDB |
| `syncFavorites` | `saveVideos(...)` + `appendSyncHistory(...)` | content script 同步入库，成功/失败均写同步历史 |
| `replaceMissavFavorites` | `replaceMissavFavorites(videos)` | MissAV 全量对账：先收集校验、后原子替换，写同步历史 |
| `applyMissavVerifiedState` | 详情页实时收藏/取消的本地落地 | MissAV 详情页确认后的新增/删除 |
| `removeVideoSource` / `removeJableVideoSourceRemotely` | Jable 来源移除（远程优先） | 管理页 Jable 删除路径 |
| `removeMissavFavoriteRemotely` | MissAV 远程取消 + 本地删除 | 管理页 MissAV 删除路径 |
| `saveVideoSource` | `saveVideoSource(video, pageType, site)` | 详情页/单条写入 |
| `deleteVideo` | `deleteVideo(url, site)` | 删除单条记录（MissAV 身份） |
| `clearAllVideos` | `clearAllVideos(site)` | 清空整个 store |
| `trackEvent` | `trackEvent(eventName, props)` | 上报 Amplitude 事件 |

**saveVideos 合并逻辑：**
```
1. 读取现有记录，构建 url → record 的 Map
2. 遍历待保存视频：
   - url 已存在 → 保留原 order，合并 inFavorites / inWatchLater 标记
   - url 不存在 → 分配新 order（递增），初始化标记为 false
   - 根据本次 pageType 将对应标记置为 true
3. 批量 put 写入 IndexedDB
```

### 流程五：Options 页数据管理

```
DOMContentLoaded
  └── new OptionsManager()
        └── init()
              ├── loadVideos()    // sendToBackground('getAllVideos') 取全量
              ├── refresh()       // filter → sort → renderVideoList()
              └── bindEvents()    // 绑定所有 UI 交互

用户操作:
  搜索框输入  → setSearch()   → refresh()
  来源切换    → setSource()   → refresh()
  排序切换    → setSort()     → refresh()
  分页切换    → setPage()     → renderVideoList() + updatePagination()
  每页条数    → setPageSize() → renderVideoList() + updatePagination()
  删除视频    → sendToBackground('deleteVideo')    → loadVideos()
  导出数据    → JSON.stringify → Blob 下载
  导入数据    → sendToBackground('saveVideos')     → loadVideos()
  清空数据    → sendToBackground('clearAllVideos') → loadVideos()
```

---

## 数据库结构（IndexedDB）

数据库名：`jable_collect`，版本：5

### Jable store（`jable_videos`，keyPath: `videoId`）

| 字段 | 类型 | 说明 |
|------|------|------|
| `videoId` | string (keyPath) | 番号（URL slug 大写），唯一主键 |
| `url` | string | 视频页 URL（有唯一索引） |
| `title` | string | 视频标题 |
| `imgSrc` | string | 封面图地址 |
| `coverImg` | string | 由 preview 推导的封面原图地址 |
| `preview` | string | 预览动图地址 |
| `numericId` | string | Jable 内部纯数字 ID（从 preview 提取） |
| `favOrder` | number | 收藏列表原始顺序 |
| `watchLaterOrder` | number | 稍后观看列表原始顺序 |
| `inFavorites` | boolean | 是否在收藏列表 |
| `inWatchLater` | boolean | 是否在稍后观看列表 |
| `pageType` / `addedTime` / `syncedAt` | mixed | 来源与时间标记 |

索引：`url`(unique)、`inFavorites`、`inWatchLater`、`favOrder`、`watchLaterOrder`、`coverImg`

### MissAV store（`missav_videos`，keyPath: `url`）

| 字段 | 类型 | 说明 |
|------|------|------|
| `url` | string (keyPath) | 详情页规范化 URL，唯一主键 |
| `videoId` | string | 番号（`missav-shared.js` 从 URL 提取） |
| `title` / `detailTitle` | string | 标题（detailTitle 更完整） |
| `imgSrc` / `imgDataSrc` | string | 封面图地址（可能为懒加载占位） |
| `preview` | string | 预览动图地址 |
| `duration` | string | 时长文本 |
| `order` | number | 官网收藏原始顺序 |
| `pageType` | string | 固定为 `favorites` |
| `site` / `from` | string | 来源标记（固定 `missav`） |

索引：`videoId`、`detailTitle`、`order`

> 已知债务：MissAV 字段存在冗余（imgSrc/imgDataSrc 同值、title/detailTitle 并存），TODO 已记录，待数据模型 v6 统一。

---

## 跨站合并视图（2026-11-07 新增）

`getAllVideosMerged()`（background.js）并行读取双 store，经 `SharedUtils.mergeCrossSiteVideos`（shared-utils.js，纯函数）以**大写 videoId 为身份**合并：

- 标题/封面/预览在两站记录间择优（`pickLongest` 等）
- `primaryUrl` 优先 MissAV（影片身份锚点），`jableUrl` / `missavUrl` 分别保留
- `sources` / `inJableFavorites` / `inJableWatchLater` / `inMissav` 驱动合并视图徽章与按钮
- 纯读层实现，不修改任何 store 数据，无迁移风险

管理页通过 `getAllVideos` 消息传 `site: 'all'` 获取合并结果；合并视图下导出/导入/清空禁用（站点级工具）。

## 增量同步（2026-11-07 新增）

- `getKnownIdentities`：返回本地已收藏番号（大写）与规范化 URL 集合
- `SharedUtils.scanIncremental`（纯函数）：逐页抓取，**连续 2 页全部已收藏即提前停止**；空页不累计连续计数
- Jable（content.js）与 MissAV（content-missav.js）页面均提供「⚡ 增量同步」按钮，只 upsert 不删除
- MissAV 的删除只能通过「安全同步」（双轮快照校验 + `replaceMissavFavorites` 原子替换）完成

## 同步历史（2026-11-07 新增）

- background 在 `syncFavorites` / `replaceMissavFavorites` 成功与失败时写入 `chrome.storage.local.syncHistory`（`SharedUtils.appendSyncHistoryEntry`，保留 20 条）
- Popup「最近同步」区展示最近 5 条（状态标记、站点、结果、时间）
- 失败同样留痕，便于排查登录失效、网络错误等问题

---

## 统计上报（已移除）

2026-11-07 起扩展不含任何遥测：曾硬编码 Amplitude API Key 并从源码直报，存在密钥泄露与伪造事件风险，已全部摘除。数据仅保存在本地 IndexedDB。

---

## 消息通信总览

```
popup.js
  ├── chrome.runtime.sendMessage → background.js  (getVideoStats)
  ├── chrome.tabs.sendMessage    → content script (triggerSyncFromPopup)
  └── chrome.storage.local       (lastSyncStatus / syncHistory 直读)

content.js / content-missav.js
  └── chrome.runtime.sendMessage → background.js  (syncFavorites / getKnownIdentities /
                                                    replaceMissavFavorites)

options.js
  └── chrome.runtime.sendMessage → background.js  (getAllVideos / saveVideos /
                                                    deleteVideo / clearAllVideos /
                                                    removeJableVideoSourceRemotely /
                                                    removeMissavFavoriteRemotely)
```
```
