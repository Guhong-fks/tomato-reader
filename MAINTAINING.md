# 维护指南

本仓库以 `mobile/` 阅读器为主应用，`downloader/` 是它的 Python 下载与更新服务。两者由根目录唯一 Git 管理。

## 模块边界

- `mobile/App.tsx`：书架、服务连接、搜索、下载与阅读流程。
- `mobile/src/downloaderClient.ts`：手机/服务模式、服务地址、健康检查、超时和取消。
- `mobile/src/tomatoApi.ts`：书源发现、链接解析、跨来源搜索排序、目录和正文 API 契约。
- `mobile/src/nativeSources.ts`、`mobile/src/nativeHttp.ts`：手机三源路由、限速重试和 UTF-8/GBK 网络文本处理。
- `mobile/src/tomatoNativeSource.ts`、`mobile/src/tomatoNativeParser.ts`：手机番茄公共 API 请求、数字 ID 保留和正文解析；`fanqieHtml.ts` 的字体映射用于活动手机路径。
- `mobile/src/WebNovelBrowser.tsx`：内置搜索浏览器和保持挂载的阅读 WebView，共用 Android Cookie 存储；`mobile/src/webPageSession.ts` 注册页面加载器并校验 URL/HTML 后取得固定快照。
- `mobile/src/webNovelParser.ts`、`mobile/src/webNovelSources.ts`：通用网页目录/正文解析与已知站点规则。只支持已知文本容器和章节命名模式；目录与正文分页各最多 50 页，识别不出目录分页就拒绝解析。
- `mobile/src/biqugeParser.ts`、`mobile/src/htmlTree.ts`、`mobile/src/tianyaParser.ts`：笔趣阁、共享安全 HTML 树解析和天涯规则。笔趣阁章节目录最多 200 页、正文最多 50 页。
- `mobile/src/chapterCache.ts`：按书籍与章节来源身份校验的持久 JSON 缓存，原子写入。
- `mobile/src/tomatoDownload.ts`：TXT 保存、增量更新、写入回滚和启动恢复。
- `mobile/src/libraryRepository.ts`：书架、来源章节 ID、阅读进度和设置的 SQLite 持久化。
- `mobile/src/epub.ts`：TXT/EPUB 导入。
- `downloader/core.py`：番茄请求、解码、重试、SQLite 缓存和同文件导出。
- `downloader/sources.py`：固定版本多站点模块适配、来源标识、搜索、目录和逐章请求；不使用其整书下载/导出来替代当前缓存。
- `downloader/server.py`：仅 JSON API 和 TXT 下载，无网页界面。

不要将 Python 交互式脚本导入服务。书籍和章节 ID 必须以字符串传输，避免长 ID 精度损失；去重使用章节 ID。手机更新只追加已保存范围之后的章节，以保持阅读索引。服务缓存是导出的权威来源，TXT 通过临时文件和原子替换写回固定路径。

默认网页来源使用 `web~base64url(canonical URL)`，URL 最长 1536 字符、token 最长 2048 字符；该来源保持在手机 WebView 请求，即使界面切换到服务模式也不发送给 Python。旧 Python 来源 token 仍限制 240 字符。番茄继续使用原数字 ID；笔趣阁、天涯及插件来源使用 `source~base64url`。旧书架不迁移，手机 `officialBookId` 列和 TXT 格式保持兼容。来源文件以标识哈希命名，避免路径注入、过长文件名和跨来源覆盖。番茄正文使用共享字体映射；其他正文只检查未知字符，不应用番茄映射。更新不得自动切换书源。

手机与 Python 使用一致的固定来源标识，生成与校验在 `mobile/src/sourceIdentity.ts`。番茄保持原数字 ID；其他固定来源使用复合 ID。新安装默认进入“网上找书”，旧安装保留已有设置。默认网页流程可选必应或百度搜索，用户自行选站点并打开目录；只保证已知解析模式，不能把首章试读当作全书兼容验证。番茄、笔趣阁和天涯仍可单独选择，更多书源可使用可选 Python 服务。GBK 表可用 `python mobile/scripts/generate-gbk.py` 重建，手机运行无需 Python。

手机章节缓存为独立 JSON，按书籍与章节身份校验，并原子写入。下载取消或失败不把未完成范围保存为 TXT，已完整获取的章节仍保留缓存，用户重新选择相同范围时可复用；这不是任务自动续跑。下载在前台执行，不支持后台运行。更新先完整写入临时恢复记录，再移动为 `.update-backup`，之后写原 TXT 和提交 SQLite。仅在启动时依据已提交章节数恢复正确版本，避免书架刷新干扰进行中的更新。阅读进度和本地书籍 ID 不随更新重建。

`downloader/font-map.json` 从原阅读器映射生成；修改时同步 `mobile/src/fanqieHtml.ts` 和第三方声明。未知 PUA 或字体版本应拒绝保存，避免乱码。

## 验证

```powershell
./downloader/.venv/Scripts/python.exe -m unittest discover -s downloader/tests -v
cd mobile
npm run typecheck
npm test
```

CI 同时执行 Python API/缓存测试、手机更新回归和类型检查。`android/`、`ios/` 是生成目录；网络配置在 `mobile/plugins/withDownloaderNetworkSecurity.js` 中维护，再执行 `npx expo prebuild --platform android --no-install`。

启动和构建见各 README。运行数据、虚拟环境和本地迁移备份保持 Git 忽略。
