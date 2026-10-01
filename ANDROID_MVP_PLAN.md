# Android 番茄小说阅读器：MVP 计划

## 目标

提供一款 Android 阅读器，默认让用户在内置浏览器搜索、选择网站并识别小说目录，手机直接获取文本章节；番茄、笔趣阁和天涯为可选固定来源，Python 下载服务保持可选。支持 TXT/EPUB 导入、离线阅读和阅读位置恢复。

## 当前实现

- 搜索书籍、显示章节目录并选择连续章节范围。
- 内置必应/百度网页搜索，用户选网站打开目录，识别后核对来源网址、章节数与首章试读。支持部分动态文本页，无法保证任意网站可读；不自动汇总全网候选。
- 番茄、笔趣阁和天涯书库均可在手机搜索、获取目录、下载和更新；手机番茄使用公共第三方 API，无需用户自建 Python 服务。其他书源可通过 Python 服务获取。
- 手机网络层支持限速、重试和 UTF-8/GBK 解码；笔趣阁目录最多 200 页、正文最多 50 页；番茄字体映射用于正文解码。
- 手机章节缓存按书籍和章节身份校验并原子保存。下载取消或失败不会将未完成范围写成 TXT，已完成章节缓存保留供重新选择相同范围复用，不自动续跑任务；下载需保持应用前台。
- 书架更新只追加后续章节到原 TXT，保留阅读位置，并支持暂停。
- 导入 TXT/EPUB 到应用私有目录。
- 使用 SQLite 保存书架、章节进度、滚动位置和阅读设置。
- 支持章节目录、前后翻章、字号/行距/夜间模式与翻页方式设置。

## 架构

```text
Expo / React Native
  ├─ App.tsx                  搜索、书架、下载和阅读流程
  ├─ src/downloaderClient.ts  下载模式、Python 服务连接与请求
  ├─ src/WebNovelBrowser.tsx  网页搜索、自选目录与共享 Cookie 的阅读 WebView
  ├─ src/webPageSession.ts    网页快照、超时与取消
  ├─ src/webNovelParser.ts / webNovelSources.ts 通用文本目录和正文识别
  ├─ src/nativeSources.ts     手机三源路由
  ├─ src/nativeHttp.ts        限速重试与 UTF-8 / GBK 解码
  ├─ src/tomatoNativeSource.ts / tomatoNativeParser.ts  番茄公共 API
  ├─ src/biqugeParser.ts      笔趣阁 HTML 与分页规则
  ├─ src/htmlTree.ts          共享 HTML 树解析
  ├─ src/tianyaParser.ts      天涯正文/目录规则
  ├─ src/chapterCache.ts      按来源身份校验的原子章节缓存
  ├─ src/tomatoApi.ts         搜索排序、目录与章节契约
  ├─ src/tomatoDownload.ts    章节下载、TXT 生成和书架登记
  ├─ ../downloader/core.py    官网请求、解码、缓存与 TXT 导出
  ├─ src/epub.ts              TXT/EPUB 内容解析
  └─ src/libraryRepository.ts SQLite 书架、进度和设置
       └─ Expo 文件系统、文档选择器和 SQLite 模块
```

Android 端采用 Expo/TypeScript 应用架构，独立模式在手机运行 TypeScript 适配器；番茄使用公共第三方 HTTP API `http://101.35.133.34:5000`，无需用户自建服务，其可用性可能变化。其他更多书源可选 Python 服务运行在电脑或服务器。两者由阅读器根目录 Git 管理。

## 范围边界

首版聚焦“搜索 → 选章 → 下载 → 本地书架 → 离线阅读 → 恢复进度”。PDF、TTS、评论/社交、账号体系、云同步、复杂书架标签和跨平台桌面端均不属于当前目标。

## 后续工作

1. 在目标 Android 设备上覆盖网络中断、下载取消、低存储空间和大章节范围。
2. 当番茄公共 API、网站页面或字体变化时更新请求与解析器，并确保未知字符不会静默写入。
3. 验证常见 EPUB 的错误文件、章节顺序和大文件表现。
4. 完成发布前的隐私说明、版本信息和安装包验收。
