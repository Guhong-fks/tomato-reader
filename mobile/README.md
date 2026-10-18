# Android 阅读器

手机独立运行的 Expo 57 / React Native 阅读器。默认聚合小说来源的站内搜索，逐批返回书籍条目，再由用户选择来源；内置浏览器提供补充搜索与网页识别。目录获取、章节下载、TXT 保存、书架与进度全部在手机完成，无需电脑服务。

## 使用

1. 打开“网络导入”，输入网址、书名或包含网址的分享文案。裸域名和 www 地址会补全 HTTPS；多个链接会列出供你选择。
2. 默认“聚合找书”搜索笔趣阁（fsshu）、笔趣阁345、爱下电子书、笔趣阁5、天涯书库、3A电子书和无忧书城（51书城）。相同书名且作者明确相同的结果合并展示，每个来源仍可单独选择；作者缺失或未知时不强行合并。搜索失败显示“暂不可用”，长按来源查看原因；每个来源搜索最多等待 15 秒。提前选择书籍或取消搜索时，未响应来源标记“已停止”，可重新搜索。番茄来源已移除，不再接受其数字 ID 或目录链接。
3. 选择来源后先加载目录和正文试读。网页来源试读通过后可进入阅读模式，按需获取章节正文并沿用现有阅读页的目录、翻章、排版与进度记忆；也可选择连续章节范围保存为 TXT。失败时可返回结果换来源；“网上找书”提供必应/百度补充搜索，浏览到目录或章节页后点击底部识别按钮。章节页需验证属于同源目录，验证通过后从当前章进入。已导入网页显示快捷入口，可再次打开原网站。
4. 目录加载和首章试读可取消；下载可暂停，任务与完整章节缓存在手机保存。手动暂停后从书架继续，意外退出后下次启动恢复。应用关闭期间不会持续联网传输。
5. 书架“更新”会把同一来源的后续新章节追加到原 TXT，保留阅读进度。重复下载已有小说时使用“更新”。
6. 在线阅读时点正文中央显示菜单，点“加入书架”保存在线书籍，不触发整本下载。下次点书架中的“在线”书籍直接续读，恢复章节和滚动位置；退出和切后台沿用阅读页的进度保存。重复加入不重置进度或自定义书名。在线记录可以和本地下载共存，删除在线记录不删除本地文件；来源暂时不可用时不会清空书架及进度。

电脑下载服务、连接入口和服务地址配置已移除。旧电脑模块及本机数据保留在本仓库忽略的 `.local-backups/desktop-downloader-20261004/` 中，可用于回滚；它不属于当前产品或 APK。旧书籍 ID、TXT、章节记录与阅读进度不改写。旧电脑服务任务恢复为暂停状态，点击继续时仅使用手机支持的来源；尚未移植的来源会提示无法获取，原文件仍可离线阅读。

旧番茄数字 ID 保持原样，旧本地 TXT 和缓存可离线阅读；联网更新和续任务会提示下线，保留已完成章节。固定来源延续 `source~base64url`；网页来源使用 `web~base64url(canonical URL)`，URL 上限 1536 字符、来源 token 上限 2048 字符。更新不跨来源拼接章节。

普通大 TXT 按约 128 KiB 窗口按需读取，并按文件字节位置保存续读进度；EPUB 目录与章节按需读取并限制解压体积。导入仍保留本地 TXT/EPUB 文件，不会上传书籍内容。

网页解析支持已知正文容器和章节命名模式，目录与正文分页各最多 50 页。未识别的目录分页会拒绝继续；首章试读不能保证后续章节可用。图片正文、OCR、DRM 与自定义书源规则导入尚未提供。

## 代码

- `App.tsx`：界面编排、网络导入与任务管理。
- `src/ReaderScreen.tsx`：阅读设置、目录、翻页与进度保存。
- `src/onlineReader.ts`：把已识别的网页目录适配为共用阅读会话，按章节读取并复用章节缓存。
- `src/bookReader.ts`、`src/readerBlocks.ts`：TXT/EPUB 阅读索引、分段读取和 UTF-8 源位置映射。
- `src/networkImportInput.ts`：分享文案链接提取、规范化与多链接选择输入。
- `src/tomatoApi.ts`：手机来源接口、搜索结果排序、统一目录与正文契约。
- `src/WebNovelBrowser.tsx`：可见搜索浏览器与保持挂载的阅读 WebView；两者使用 Android 共享 Cookie 存储。
- `src/webPageSession.ts`：注册网页加载器、校验 URL/HTML，并运行固定页面快照脚本。
- `src/webNovelParser.ts`、`src/webNovelSources.ts`：通用网页目录/正文识别。正文容器提取过滤可识别的广告、导航和推荐节点。首次目录读取用户选中的 DOM；后续页先直读公开 HTML，解析失败再用共享 Cookie 的 WebView 渲染。直读不发送 Cookie。
- `src/nativeSources.ts`、`src/nativeHttp.ts`：手机书源路由、限速重试、目录缓存与 UTF-8/GBK 解码。
- `src/bookSearchGroups.ts`：按书名和已知作者合并展示，保持原始来源 ID。
- `src/ixdzs8Source.ts`、`src/aaatxtSource.ts`：爱下电子书与 3A电子书站内搜索、目录与正文适配。
- `src/shucheng51Source.ts`：无忧书城（51shucheng.net）站内搜索、目录与正文适配；书籍 ID 以 `分类_书名slug` 编码，目录单页全量返回，无同章分页。
- `src/fsshuSource.ts`、`src/biquge345Source.ts`：参考 go-novel-dl 书源，独立实现站内搜索、目录与正文适配；fsshu 合并目录分页，笔趣阁345按同书同章连续正文分页读取。
- `src/biqugeParser.ts`、`src/htmlTree.ts`：笔趣阁 HTML 目录、正文和分页解析。
- `src/tianyaParser.ts`：天涯目录与正文规则；`src/webText.ts`：UTF-8 / GBK 解码。
- `src/chapterCache.ts`：按书籍和章节来源身份校验的 JSON 章节缓存，原子写入。
- `react-native-webview`：Expo 57 配套版本 13.16.1，提供手机内置网页视图。
- `src/sourceIdentity.ts`：与 Python 兼容的来源标识；`scripts/generate-gbk.py`：生成静态 GBK 表，APK 运行无需 Python。
- `src/tomatoDownload.ts`：TXT、增量追加、失败回滚与恢复。
- `src/libraryRepository.ts`：SQLite 书架、来源章节、进度和设置。
- `src/epub.ts`：TXT/EPUB 导入。
- `src/readerContent.ts`：各正文适配器共用的纯文本章节类型。番茄 API、字体映射与 HTML 解码模块已移除。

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

APK 位于 `mobile/android/app/build/outputs/apk/release/app-release.apk`。原生目录由 Expo 生成，不手工修改。部分公开来源仍使用 HTTP，因此保留 HTTP 访问配置；优先使用 HTTPS。

范围下载的更新只追加范围之后的新章节，以保留阅读索引。旧下载文件尝试匹配来源，无法唯一匹配则拒绝更新。普通导入 TXT/EPUB 不自动覆盖。EPUB 以文本为主，不保留完整 CSS、图片或 DRM。

聚合结果来自已适配的小说来源，不是覆盖全网的独立搜索引擎。搜索和目录可用不代表正文完整：2026-10-04 的 3A电子书样本正文有损坏 GBK 字节，读取会拒绝保存；爱下电子书可能返回浏览器验证页，只跟随一次该站声明的同路径公开验证导航，失败后提示换源，不执行页面脚本。Cookie 在爱下电子书和笔趣阁345的公开请求中启用，其他固定来源请求默认不发送 Cookie。fsshu 目录最多合并 50 页，未支持的正文分页会拒绝保存；笔趣阁345正文最多读取同章连续 50 页，跨书、跨章、跳页或后页失败均不返回半章。其他参考来源的验证与未接入原因见 [SOURCE_SUPPORT.md](SOURCE_SUPPORT.md)。

补充网页搜索需要用户自行选择网站、进入完整目录并触发识别，不保证每个网站都能解析。已渲染 DOM 可让部分动态页面被识别。通用目录与正文分页各最多 50 页；未识别到目录分页时拒绝继续。正文解析仅支持已知文本容器和章节命名模式；首章试读不保证后续章节成功。图片正文、OCR、DRM 不支持。笔趣阁最多读取 200 页目录和 50 页正文，天涯搜索范围是华文文学索引。

在线整书下载会在 SQLite 中保留一个可恢复任务（同一时间只运行一个任务）。手动暂停后可在书架继续；进程意外结束后，下次启动会自动续跑，已完整获取的章节从本机缓存复用。任务完成后才加入书架。移除暂停任务会同时清理其临时文件。Android 没有配置持续运行的前台服务，因此应用被系统停止或用户关闭时不会继续传输；恢复发生在下次打开应用后。更新任务仍可按书架“更新”重新检查，更新文件本身会在启动时按事务记录恢复。
