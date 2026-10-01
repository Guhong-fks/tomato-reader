# 阅读器下载服务

Python 提供小说搜索、目录、下载、缓存续传和增量更新。产品界面统一在 `mobile/`；本模块无网页阅读器、模板、静态前端或交互式菜单。

下载来源包括原有番茄第三方 API 和 `novel-downloader-spiritlhl==3.1.1.post2026062701` 多站点插件。手机可以聚合搜索、选择单个搜索书源或粘贴支持网站的目录链接。插件注册 82 个下载站点、42 个搜索实现；部分站点可能已失效，注册数量不能作为成功率。默认聚合搜索沿用上游普通书源选择，明确选择单个书源时使用该来源。

## 运行

Windows，在仓库根目录执行：

```powershell
python -m venv downloader/.venv
./downloader/.venv/Scripts/python.exe -m pip install -r downloader/requirements.txt
./downloader/.venv/Scripts/python.exe downloader/server.py
```

Linux/macOS：

```sh
python3 -m venv downloader/.venv
downloader/.venv/bin/python -m pip install -r downloader/requirements.txt
downloader/.venv/bin/python downloader/server.py
```

服务使用 Waitress，默认监听 `0.0.0.0:5000`。参数：`--host`、`--port`、`--data-dir`、`--api-url`。默认数据目录 `downloader/data/` 与当前工作目录无关；只启动一个实例管理同一数据目录。

手机“发现书籍”中连接 `http://电脑局域网IP:5000`。真机的 `localhost` 是手机自身；模拟器可用 `10.0.2.2`。地址保存在阅读器 SQLite。默认服务供可信局域网使用，不带账户鉴权；公网部署应使用带鉴权的 HTTPS 代理。

## 数据和更新

`cache.sqlite3` 按来源书籍/章节标识缓存正文，下载和更新使用同一路径。同名书籍或不同书源的相同 ID 不会互相覆盖。番茄第三方 API 继续使用数字 ID 和 `<ID>.txt`；插件 ID 是 `<source>~<base64url原ID>`，TXT 文件名为完整书籍标识的 SHA-256。插件元数据存于 `plugin-cache/`，已下载正文仍以本项目 SQLite 为准。成功章节即时缓存，网络失败后重试复用缓存。TXT 沿用 `TOMATO_BOOK_EXPORT_V1`，已有数据无需搬迁。

阅读器逐章请求，显示进度并支持取消/安全暂停；手机文件和服务端 TXT 是各自环境的副本。书架更新只获取最后一个已保存章节之后的内容，写回手机原 TXT、保留阅读进度。独立更新接口遵循同一规则。范围下载不会在更新时补入范围之前的章节。

番茄第三方来源默认使用 [ying-ck/fanqienovel-downloader](https://github.com/ying-ck/fanqienovel-downloader) 的服务器 `http://101.35.133.34:5000`。搜索和正文沿用参考项目的请求及 HTML 清洗方式；目录按该服务器 [API 文档](http://101.35.133.34:5000/docs) 获取。`/api/detail` 仅提供书名等元数据，完整章节列表来自 `/api/book`。多站点插件由 Python 直连所选站点；手机不直接请求小说网站。

保留超时、正文有限重试、字体解码与未知字符检查。清洗正文中的语音广告和 `PGC_VOICE` 占位符，保留段落及行内文字。验证码响应停止请求，稍后可续传；第三方服务变化可能使部分书籍不可下载，失败不会以提示文本替代正文。

插件使用其站点客户端的目录解析、分页、重试和章节检查，按站点限制请求间隔；聚合搜索最多并发 8 个来源，每源最多返回 5 本。明确的网络异常、超时和 HTTP 错误通过 `warnings` 提示，其余来源结果保留；上游解析器可能将部分失效情况视为空结果，无法保证区分“没有匹配”和“规则失效”。普通正文不经过番茄字体映射，无法识别的字体、空正文和仍然加密的内容会拒绝保存。尚未提供登录、OCR、自定义阅读书源或未知网站嗅探。

## 第三方 API 配置

手机连接的是本项目 Python 服务；番茄第三方服务器地址和密钥由 Python 持有，不打包进 APK。替换 API 时，设置 `TOMATO_API_URL` 或 `--api-url`（后者优先），支持根地址包含部署路径。配置为空时健康接口返回 `upstreamConfigured: false`，同时 `multiSource: true`，新版阅读器仍可使用插件来源。可通过 `--api-url ""` 禁用第三方番茄 API；不影响多站点模块。

```powershell
$env:TOMATO_API_URL = 'http://101.35.133.34:5000'
./downloader/.venv/Scripts/python.exe downloader/server.py
```

参考项目的搜索和 `/api/raw_full` 请求没有传递密钥，当前服务器的搜索、目录、正文也已按此方式联调。若换用需要请求头鉴权的 API，可配置以下环境变量，实际密钥不要写进源码：

| 环境变量 | 行为 |
| --- | --- |
| `TOMATO_API_KEY` | 可选密钥，默认不发送 |
| `TOMATO_API_KEY_HEADER` | 密钥请求头名称，默认 `X-API-Key` |
| `TOMATO_API_KEY_PREFIX` | 可选前缀；Bearer 鉴权设置为 `Bearer`，请求头名称设置为 `Authorization` |

密钥只发送给配置的上游服务；不跟随重定向，服务错误日志和 JSON 错误会遮蔽密钥。未实现未经确认的查询参数鉴权方式。

兼容 API 应提供以下 GET 契约；成功响应外层为 `{code: 200, data: ...}`，ID 使用字符串：

| 路径与参数 | `data` 内容 |
| --- | --- |
| `/api/search?key=关键词&offset=0` | `search_tabs[].data[].book_data[]` 中包含 `book_id`、`book_name`、`author` |
| `/api/detail?book_id=书籍ID` | 书籍元数据：`book_name`；允许再包一层 `data` |
| `/api/book?book_id=书籍ID` | `chapterListWithVolume: [[{itemId, title}]]`；允许再包一层 `data` |
| `/api/raw_full?item_id=章节ID` | `{content: "章节 HTML"}` |

接口路径、参数或响应结构不兼容时，需要根据提供的接口说明修改 `core.py`，不靠猜测切换服务器。

## 接口

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/health` | 服务标识和协议版本 |
| GET | `/api/sources` | `{sources: [{id, name, searchable}]}` |
| GET | `/api/resolve?url=目录链接` | 无网络解析支持站点的书籍标识与来源 |
| GET | `/api/search?q=关键词` | 上游搜索结果，由阅读器整理和排序 |
| GET | `/api/search?q=关键词&source=all` | 聚合结果 `{books: [{id,title,author,sourceId,sourceName,...}], warnings}` |
| GET | `/api/search?q=关键词&source=站点ID` | 同一格式，限定来源；`tomato` 为原第三方 API |
| GET | `/api/books/<ID>/chapters` | `{title, chapters: [{id, title}]}` |
| POST | `/api/books/<ID>/download` | 请求 `{chapterIds: ["章节ID"]}`，返回 `{chapters: [{id, title, text, cached}]}` |
| POST | `/api/books/<ID>/update` | 更新后续章节，返回 `{count}` |
| GET | `/api/books/<ID>/file` | 当前同一 TXT 文件 |

单次下载 1–50 章；阅读器逐章请求。ID 以字符串传输，允许旧数字标识或规范的书源复合标识；原 ID 仅允许 1–180 个字母、数字、下划线和连字符。章节须属于对应目录。目录缓存 60 秒；独立更新接口会刷新目录。错误返回 `{error}` 和非成功 HTTP 状态。取消手机请求不会终止正在执行的服务端单章节请求，但成功结果会缓存。接口继续使用版本 1，旧客户端不带 `source` 参数时沿用番茄 API；新版客户端连接旧服务时保留番茄模式。

## 检查与许可

```powershell
./downloader/.venv/Scripts/python.exe -m unittest discover -s downloader/tests -v
```

下载核心改编自原项目，保留 [AGPL-3.0 许可证](LICENSE)。字体映射来源和 MIT 许可全文见根目录 [第三方声明](../THIRD_PARTY_NOTICES.md)。
