# Android 构建与验收指南

产品闭环是从番茄小说官网获取正文、保存到本地 TXT，再在 Android 阅读器中离线阅读。唯一应用入口是 `mobile/` 中的 Expo/React Native 工程。

## 开发环境

准备 Node.js、Android SDK/Build Tools、JDK，以及 Android 真机或模拟器。构建不需要 Rust、JNI 或自定义 Kotlin 模块。

依赖安装和开发服务器：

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

连接 Android 设备或启动模拟器后部署：

```sh
cd mobile
npx expo run:android
```

完成首次 clean prebuild 后，从仓库根目录生成 release APK：

```powershell
cd mobile/android
.\gradlew.bat assembleRelease
```

`mobile/android/` 是生成目录。修改应用标识和 Expo 原生选项时编辑 `mobile/app.json`，再重新生成工程。

## 验收流程

1. 导入 TXT 和常见 EPUB，确认书名、章节和正文可读。
2. 强制关闭并重新打开应用，确认书架和阅读位置仍在。
3. 搜索番茄小说，打开目录，选择部分或全部章节并保存。
4. 关闭网络后打开刚保存的 TXT，确认正文可读且章节可跳转。
5. 检查取消下载、网络错误、空目录和未知字体字符的提示。
6. 删除书籍后确认书架记录、阅读进度和对应本地文件一并清理。

## 当前限制

- 字体映射依赖番茄当前页面和已观察到的字体，官网变化后需检查 `mobile/src/tomatoApi.ts`、`mobile/src/fanqieHtml.ts`。
- EPUB 目前以文本章节为主，不覆盖复杂排版、图片、DRM 和固定版式。
- 长时间后台下载、超大文件和低存储空间仍需在目标设备上按上面的流程验证。
