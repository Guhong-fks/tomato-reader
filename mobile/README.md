# Android 阅读器

`mobile/` 是本项目唯一的产品应用，使用 Expo 和 React Native 构建。它从番茄小说官网获取选定章节，保存到应用私有目录，并支持离线阅读。

## 当前能力

- 搜索番茄小说、查看章节目录并选择连续章节范围。
- 顺序获取官网阅读页、解析章节正文和已识别的网页字体映射，成功后保存为本地 TXT。
- 导入 TXT/EPUB 到书架，按章节阅读并恢复阅读位置。
- 调整阅读字号、行距、夜间模式和翻页方式；通过 SQLite 保存书架、阅读进度和阅读设置。

## 代码分层

- `App.tsx`：书架、搜索、下载和阅读界面，以及页面状态协调。
- `src/tomatoApi.ts`：番茄搜索、目录和章节请求。
- `src/tomatoDownload.ts`：顺序下载选定章节、生成 TXT 并保存书架记录。
- `src/fanqieHtml.ts`：阅读页 HTML 解析、正文提取和字体解码。
- `src/epub.ts`：TXT/EPUB 内容导入和章节解析。
- `src/libraryRepository.ts`：SQLite 数据库初始化、书架、进度和设置持久化。
- Expo 原生模块提供文件选择、应用私有文件读写和 SQLite。

数据流是“界面选择章节 → 下载服务调用官网 API → 解析/解码 → TXT 文件和 SQLite 书架记录 → 离线阅读”。番茄网页变化时主要维护 `tomatoApi.ts` 和 `fanqieHtml.ts`。

## 运行与构建

安装 Node.js、Android SDK/Build Tools、JDK。从仓库根目录执行：

```sh
cd mobile
npm ci
npm start
```

移除旧原生模块后，首次构建时从仓库根目录清理并重新生成 Expo Android 工程：

```sh
cd mobile
npx expo prebuild --clean --platform android
```

连接 Android 设备或启动模拟器后运行：

```sh
cd mobile
npx expo run:android
```

完成首次 clean prebuild 后，从仓库根目录生成 release APK：

```powershell
cd mobile/android
.\gradlew.bat assembleRelease
```

Android 原生工程由 Expo 配置生成。需要调整原生应用配置时修改 `app.json`，不要直接编辑生成目录。

## 已知范围

- 字体映射只覆盖目前观察到的番茄阅读字体；遇到未识别的私用区字符时会中止保存，避免生成乱码。
- EPUB 导入以章节文本为主，不承诺保留 CSS、图片、DRM 或固定版式。
- 在线搜索和章节获取需要网络；保存完成的本地书籍可离线阅读。
