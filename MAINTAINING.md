# 维护指南

本项目的唯一产品目标是 Android 手机阅读器。应用代码位于 `mobile/`，不再维护电脑下载器或电脑服务。

## 模块边界

- `mobile/App.tsx`：书架、网页搜索、书源选择、下载任务和阅读流程。
- `mobile/src/WebNovelBrowser.tsx`、`webPageSession.ts`：手机内置浏览器与页面快照。
- `mobile/src/webNovelParser.ts`、`webNovelSources.ts`：网页目录和正文识别。目录、正文分页各最多读取 50 页；无法识别目录分页时停止。网页正文优先使用静态 HTTP，静态读取失败或需要页面状态时回退到 WebView。
- `mobile/src/nativeSources.ts`、`nativeHttp.ts`：九个手机来源的注册路由、聚合搜索、限速和重试；每个来源一个独立模块（`fsshuSource.ts`、`biquge345Source.ts`、`biquge5Source.ts`+`biqugeParser.ts`、`ixdzs8Source.ts`、`tianyabooksSource.ts`+`tianyaParser.ts`、`aaatxtSource.ts`、`shucheng51Source.ts`、`diyizhanSource.ts`、`washaiSource.ts`），搜索、目录与正文解析就地维护；`bookSearchGroups.ts` 合并展示同书多源，保持各自身份。番茄来源已下线，旧数字 ID、缓存、书架和进度不得改写或删除。
- `mobile/src/chapterCache.ts`：按书籍和章节身份校验的持久章节缓存及原子写入。
- `mobile/src/tomatoDownload.ts`：章节下载、TXT 保存、增量更新及更新恢复。
- `mobile/src/libraryRepository.ts`：手机本地 SQLite 书架、阅读进度、设置与下载任务持久化。
- `mobile/src/epub.ts`：TXT/EPUB 内容解析。

用户在手机浏览器搜索并自行选择网站。解析仅覆盖已知文本容器和章节命名模式；首章预览不证明全书都能解析。固定三源可选，站点和接口可用性会变化。不要在产品文档中承诺任意网站兼容。

下载任务与已完成章节缓存保存在手机。用户可暂停后继续、保存已下载部分或中途换源；应用重启后可恢复任务并复用完整章节缓存。下载进行时由本地 Expo 模块 `mobile/modules/download-foreground-service/` 启动 Android `dataSync` 前台服务并在通知栏展示进度，全部任务暂停或完成后自动停止。书架更新追加新章节到原 TXT，并保留书架记录和阅读进度。

旧电脑版的书架 TXT、书架记录和阅读进度不迁移到手机；旧下载文件可导入并离线阅读。未移植到手机的旧来源不支持在线更新。不要将电脑下载器、Python 服务或其书源注册表重新作为产品依赖。

## Expo 与 Android

Expo、React Native 或原生模块 API 变更前，先查看 `mobile/package.json` 的 Expo 主版本和对应版本文档，并用 `npx expo install` 安装兼容依赖。`mobile/android/` 与 `mobile/ios/` 是生成目录，不手工编辑；修改 `app.json` 或应用源文件后按需重新生成。

## 检查

```sh
cd mobile
npm ci
npm run typecheck
npm test
```

GBK 静态表可由 `mobile/scripts/generate-gbk.py` 重建；手机运行不依赖 Python。
