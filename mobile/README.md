# Android 阅读器

Expo 57 / React Native 阅读器是唯一产品界面。手机默认通过内置 WebView 搜索并识别用户选择的网站目录；番茄、笔趣阁和天涯书库保留为可选固定来源，Python 服务可提供更多站点。手机保存 TXT、书架和阅读进度，并支持离线阅读。

## 使用

1. 安装 release APK，打开默认入口“网上找书”，输入书名，在内置必应或百度搜索结果里自行选择网站。应用不会自动汇总全网候选。
2. 在所选网站打开完整小说目录，点击“识别当前目录”。先确认当前网址、识别到的章节数和首章试读，再选择章节保存为 TXT。首章试读只验证第一章；后续章节可能不符合解析规则。
3. 可切换到番茄、笔趣阁或天涯固定来源。番茄 API 是可选来源，默认网页搜索不依赖它。需要更多来源时，启动根目录 README 中的 Python 服务并切换“下载服务”；`web~` 网页来源仍由手机 WebView 获取，不会转交 Python。
4. 书架点击“更新”，后续新章节保存到原 TXT，阅读进度保持。更新中点击“暂停”会把已完成章节追加到原文件，再次“更新”可继续。初次范围下载失败或取消时，重新选择相同范围可复用已完成章节缓存；下载不会作为后台任务自动续跑。

模式和服务地址自动保存，切换模式不会删除服务配置。下载后仍可离线阅读、导入 TXT/EPUB。Python 没有嵌入 APK。重复下载书架已有小说会提示使用“更新”。三种固定来源与识别出的网页书籍都可在手机端加载目录、下载和更新；其他来源可使用 Python 服务。番茄数字 ID 保持原样；固定来源延续 `source~base64url`；网页来源使用 `web~base64url(canonical URL)`，URL 上限 1536 字符、来源 token 上限 2048 字符。旧 Python 服务的来源 token 格式仍限制为 240 字符，网页来源不提交给该服务。

连接新版服务时加载更多书源列表；连接旧服务时仍可使用其番茄模式。书源标识保存于原 `officialBookId` 列，不需迁移旧书架或阅读进度。更新始终按原来源获取章节，不自动换源拼接。通用网页解析只支持已知文本正文容器和章节命名模式；目录与正文分页各最多 50 页，不能识别目录分页时会拒绝解析。WebView 在 DOM 渲染后读取内容，可处理部分动态页面，但不支持图片正文、OCR 或 DRM。登录/OCR、自定义阅读书源导入和对任意网页的兼容保证尚未提供。

下载服务模式的第三方 API 地址与可选密钥在 Python 服务端配置，见 [下载服务说明](../downloader/README.md#第三方-api-配置)。手机地址栏填写本项目下载服务地址。手机默认网页搜索不依赖番茄公共 API；选择番茄固定来源时才会调用该 API，其可用性可能变化。

## 代码

- `App.tsx`：界面编排、服务连接。
- `src/downloaderClient.ts`：HTTP 请求、健康检查、超时、取消。
- `src/tomatoApi.ts`：模式路由、搜索结果排序、统一目录与正文契约。
- `src/WebNovelBrowser.tsx`：可见搜索浏览器与保持挂载的阅读 WebView；两者使用 Android 共享 Cookie 存储。
- `src/webPageSession.ts`：注册网页加载器、校验 URL/HTML，并运行固定页面快照脚本。
- `src/webNovelParser.ts`、`src/webNovelSources.ts`：通用网页目录/正文识别。首次目录读取用户选中的 DOM；后续页先直读公开 HTML，解析失败再用共享 Cookie 的 WebView 渲染。直读不发送 Cookie 或下载服务凭据。
- `src/nativeSources.ts`、`src/nativeHttp.ts`：手机书源路由、限速重试、目录缓存与 UTF-8/GBK 解码。
- `src/tomatoNativeSource.ts`、`src/tomatoNativeParser.ts`：手机番茄公共 API 请求和解析。
- `src/biqugeParser.ts`、`src/htmlTree.ts`：笔趣阁 HTML 目录、正文和分页解析。
- `src/tianyaParser.ts`：天涯目录与正文规则；`src/webText.ts`：UTF-8 / GBK 解码。
- `src/chapterCache.ts`：按书籍和章节来源身份校验的 JSON 章节缓存，原子写入。
- `react-native-webview`：Expo 57 配套版本 13.16.1，提供手机内置网页视图。
- `src/sourceIdentity.ts`：与 Python 兼容的来源标识；`scripts/generate-gbk.py`：生成静态 GBK 表，APK 运行无需 Python。
- `src/tomatoDownload.ts`：TXT、增量追加、失败回滚与恢复。
- `src/libraryRepository.ts`：SQLite 书架、来源章节、进度和设置。
- `src/epub.ts`：TXT/EPUB 导入。
- `src/fanqieHtml.ts`：活动正文路径使用的番茄字体映射与 HTML 解码。

## 开发与构建

```powershell
cd mobile
npm ci
npm start
npm run typecheck
npm test
```

安装 Android SDK/Build Tools 和 JDK 21，连接设备后运行 `npx expo run:android`。

配置变化后重新生成原生工程，再打包独立 APK：

```powershell
cd mobile
npx expo prebuild --platform android --no-install
cd android
./gradlew.bat assembleRelease
```

APK 位于 `mobile/android/app/build/outputs/apk/release/app-release.apk`。原生目录由 Expo 生成，不手工修改。为连接自定义局域网服务，插件允许 HTTP；也可配置 HTTPS 地址。

范围下载的更新只追加范围之后的新章节，以保留阅读索引。旧下载文件尝试匹配来源，无法唯一匹配则拒绝更新。普通导入 TXT/EPUB 不自动覆盖。EPUB 以文本为主，不保留完整 CSS、图片或 DRM。

默认网页流程要求用户自行从必应或百度结果进入目标网站和完整目录，再触发识别；不是自动汇总全网候选，也不保证每个网站都能解析。已渲染 DOM 可让部分动态页面被识别。通用目录与正文分页各最多 50 页；未识别到目录分页时拒绝继续。正文解析仅支持已知文本容器和章节命名模式；首章试读不保证后续章节成功。图片正文、OCR、DRM 不支持。番茄、笔趣阁和天涯仍可作为固定来源；笔趣阁最多读取 200 页目录和 50 页正文，天涯搜索范围是华文文学索引。初次下载取消或失败不会保存未完成范围的 TXT，但已完成章节缓存保留，重新选择相同范围可复用；这不等于任务自动续跑。下载请保持应用在前台，不支持后台下载。
