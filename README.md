# 网络小说阅读器

以 Android 阅读器为主项目，统一管理手机应用与可选 Python 下载服务。手机默认通过内置浏览器搜索网页小说并识别用户打开的目录；番茄、笔趣阁和天涯书库仍可作为固定来源选择，更多来源可连接 Python 下载服务。

## 功能

- 默认入口“网上找书”：输入书名，在内置必应或百度搜索结果中自行选择网站，打开小说目录，识别后查看网址、章节数和首章试读，再选择章节保存为 TXT。
- 手机也可选择番茄、笔趣阁和天涯这三种固定书源；数字番茄 ID 保持不变，其他来源使用各自的 `source~base64url` 标识。手机番茄 API 是可选来源，不是默认搜索的依赖。
- 通用网页解析只覆盖已知文本正文容器与章节命名模式，不保证所有网站都能识别。目录和正文分页各最多读取 50 页；无法识别目录分页时会停止。首章试读不保证其他章节都能解析。
- 内置 WebView 在页面 DOM 渲染后读取网页内容，可处理部分动态页面；不支持图片正文、OCR 或 DRM。
- 手机网络层提供请求限速、重试和 UTF-8/GBK 解码；番茄字体映射用于正文解码。笔趣阁支持章节目录分页（最多 200 页）和正文分页（最多 50 页）。
- 手机逐章缓存以 JSON 持久保存，并按书籍和章节来源标识校验后原子写入。下载取消或失败不会把未完成范围写入 TXT；已完成章节仍留在缓存，重新选择相同范围可复用缓存，但不会自动恢复原下载任务。
- 下载服务模式保留番茄第三方 API 和更多站点搜索与网页下载，由固定版本的 `novel-downloader-spiritlhl` 适配器完成。
- 书架“更新”只追加已保存范围之后的新章节，写回原 TXT，保留书架记录和阅读进度；支持安全暂停。
- 手机更新支持失败回滚和启动恢复；缓存按来源区分，避免同名书籍或不同站点的相同 ID 混用。
- 导入 TXT/EPUB，保留字号、行距、夜间模式和翻页设置。

## 启动

安装 release APK 后，打开“网上找书”，输入书名并在必应或百度结果中选择网站。浏览至小说的完整目录，点“识别当前目录”，确认显示的网址、识别章节数和首章试读后选择章节保存。默认网页搜索不依赖番茄公共 API 或用户自建 Python 服务；首次安装默认手机模式，旧安装保留原服务配置。下载需要互联网，保存后可以离线阅读。构建方式见 [mobile/README.md](mobile/README.md)。

以下 Python 配置只用于“下载服务”模式：

需要 Python 3.11+ 和 Node.js 22+。在仓库根目录执行（Windows PowerShell）：

```powershell
python -m venv downloader/.venv
./downloader/.venv/Scripts/python.exe -m pip install -r downloader/requirements.txt
./downloader/.venv/Scripts/python.exe downloader/server.py
```

另开终端运行手机项目：

```powershell
cd mobile
npm ci
npm start
```

在阅读器“发现书籍 → 下载服务”填写 `http://电脑局域网IP:5000`，点击“连接”，然后搜索、下载。真机与电脑需网络互通且允许 TCP 5000；Android 模拟器可用 `http://10.0.2.2:5000`。服务地址与模式分别保存。Python 不在 APK 内运行；手机模式使用 TypeScript 书源适配器。

下载服务模式的番茄请求参照 [ying-ck/fanqienovel-downloader](https://github.com/ying-ck/fanqienovel-downloader)。Python 服务默认连接其第三方服务器；替换上游可设置 `TOMATO_API_URL` 或启动参数 `--api-url`。可选密钥通过服务端 `TOMATO_API_KEY` 和请求头配置提供，见 [API 配置说明](downloader/README.md#第三方-api-配置)。手机仍可选择番茄作为固定来源，但默认“网上找书”流程独立于番茄 API。

多站点模块使用 [spiritLHLS/novel-downloader](https://github.com/spiritLHLS/novel-downloader) 的 `3.1.1.post2026062701` 发行版本。已注册 82 个站点、42 个搜索插件；注册数量不代表每个网站目前可用。手机连接服务后会加载实际书源列表，默认聚合搜索，也可选单个来源。支持链接的站点可以直接加载目录。实测天涯书库目录、单章下载、缓存及 TXT 导出通过。

手机独立模式默认使用通用网页浏览和识别。用户在必应或百度搜索后自行选站点并打开目录；这不是全网候选自动汇总，网页识别也不承诺所有网站可用。目录和正文分页各最多 50 页，目录分页无法识别时拒绝解析；试读只检查首章。已知三种固定书源仍可选，笔趣阁目录最多 200 页，天涯搜索限定华文文学索引。解析仅针对已知文本正文容器和章节命名模式，不支持图片、OCR、DRM。手机番茄公共 API 仅供选择该固定来源时使用；其和各网站的可用性可能变化。下载在前台完成，缓存和 TXT 保存规则见 [mobile/README.md](mobile/README.md)。

Android 构建见 [mobile/README.md](mobile/README.md)，服务接口见 [downloader/README.md](downloader/README.md)。

## 仓库与数据

```text
仓库根目录/.git     唯一 Git，统一管理阅读器和下载服务
mobile/             Expo / React Native 阅读器
downloader/         Python 核心、多站点适配器、JSON API、测试与许可证
downloader/data/    服务缓存与 TXT；番茄沿用 ID 文件名，其他来源使用哈希（忽略版本控制）
```

旧下载器网页、交互式 CLI、Socket.IO 和多格式导出不再作为产品模块。原源码、未提交改动、虚拟环境和独立 Git 历史保存在本机 `.local-backups/legacy-downloader/`；Git 元数据目录改名为 `git-history`，不再构成嵌套仓库。整合前阅读器备份在 `.local-backups/reader-before-integration.zip`。备份不提交。

## 检查

```powershell
./downloader/.venv/Scripts/python.exe -m unittest discover -s downloader/tests -v
cd mobile
npm run typecheck
npm test
```

维护与许可见 [MAINTAINING.md](MAINTAINING.md)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[LICENSE](LICENSE) 和 [downloader/LICENSE](downloader/LICENSE)。
