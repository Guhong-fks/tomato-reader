# 维护指南

本仓库只维护 `mobile/` 中的 Android 阅读器。应用使用 Expo/React Native；界面编排、番茄请求、网页解析、书籍导入和 SQLite 持久化分别有独立文件负责。

## 模块边界

- `mobile/App.tsx`：用户流程和界面状态。
- `mobile/src/tomatoApi.ts`：番茄接口请求。
- `mobile/src/tomatoDownload.ts`：章节下载、TXT 生成和书架登记流程。
- `mobile/src/fanqieHtml.ts`：官网 HTML 和字体映射解析。
- `mobile/src/epub.ts`：TXT/EPUB 解析。
- `mobile/src/libraryRepository.ts`：书架、阅读进度与阅读设置的数据库访问。

新增阅读器状态字段时，在仓储层集中处理数据库默认值和兼容迁移；新增官网解析规则时，保留未知字符检查，并同步维护 `THIRD_PARTY_NOTICES.md`。

## 本地开发

```sh
cd mobile
npm ci
npm start
```

类型检查：

```sh
cd mobile
npx tsc --noEmit
```

Android 真机或模拟器构建流程见 [mobile/README.md](mobile/README.md)。Expo 生成的 `mobile/android/` 不手工编辑；原生配置通过 Expo 配置维护。

## 自动化

PR 的质量工作流执行 TypeScript 类型检查。仓库没有旧 Rust/桌面客户端构建流程。
