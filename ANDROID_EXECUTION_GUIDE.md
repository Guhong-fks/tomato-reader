# Android MVP 执行指南

本指南对应 [ANDROID_MVP_PLAN.md](ANDROID_MVP_PLAN.md)。工作顺序围绕可运行闭环推进：先证明 Android 能调用 Rust，再做本地阅读，最后接入搜索和下载。

## 1. 开发环境

准备以下工具：

- Android Studio 与 Android SDK Platform/Build Tools
- JDK（以 Android Gradle Plugin 要求为准）
- Android NDK 与 CMake（仅当所选 Rust FFI 构建链路需要）
- Rust stable、`aarch64-linux-android` target、cargo-ndk 或等价工具
- 一台 Android arm64 真机或模拟器

当前工作区只有 Rust 下载器代码，没有 Gradle 工程；执行前先确认本机安装了 Android SDK/NDK 和 Rust Android target。版本号以实际 Android Studio/SDK 配置为准，并提交 Gradle wrapper，保证后续开发可复现。

## 2. 仓库布局

建议新增以下目录，不移动现有下载器文件：

```text
android/
  app/                 # Kotlin UI、阅读器和 Android 生命周期适配
  rust/                # Rust mobile core 的构建/FFI 接口
  README.md            # Android 专属构建、安装和调试说明
```

现有 `src/` 暂时仍作为桌面程序入口。Rust 核心抽取采用渐进式边界，避免一次性重写 TUI/Web UI 或改变现有桌面行为。

## 3. M0：验证构建与 FFI

1. 创建最小 Compose Activity 和 Android Gradle 工程，提交 wrapper 与固定依赖版本。
2. 建立 Android arm64 Rust 动态库构建流程；Android 构建禁用桌面 UI、clipboard-arboard、程序自更新等无关功能。
3. 暴露一个 `core_version()` 函数，Kotlin 点击按钮后调用并显示 Rust 返回值。
4. 在 Android arm64 设备安装 Debug APK，检查启动、调用和关闭。
5. 只有这一步成功后才开始抽取网络下载接口。

**M0 验收：** 干净构建 APK 可安装；Rust FFI 调用返回版本号；Android 日志没有 native crash。

## 4. M1：导入和阅读

1. 用 `ACTION_OPEN_DOCUMENT` 让用户选择 EPUB 或 TXT，不申请整盘存储权限。
2. 导入后复制到应用私有 `files/books/`，为每本书保存来源文件名、标题、格式和导入时间。
3. EPUB 解析只实现 MVP 所需：读取 `META-INF/container.xml`、解析 OPF manifest/spine、按 spine 顺序取 XHTML、读取目录导航；拒绝 ZIP 路径越界和损坏归档。
4. 阅读页使用 WebView 显示章节 XHTML；TXT 用原生文本视图或受控 HTML 显示。WebView 禁止访问任意文件路径，只加载应用生成的安全内容。
5. 阅读进度用本地数据库或小型持久化存储按 `bookId + chapterIndex + position` 保存。
6. 实现章节目录、前后翻章、字号控制、重新打开恢复进度。

**M1 验收：** 用户可导入 EPUB/TXT、打开、翻章、退出再进入；不依赖网络；至少覆盖一本有目录的 EPUB 和一本无目录 EPUB。

## 5. M2：接入下载能力

1. 在 Rust 中定义移动端专用 DTO，避免 FFI 暴露内部 `Config`、`BookManager` 或第三方 crate 类型。
2. 依次实现搜索、书籍预览、开始下载、取消、任务状态/进度订阅。
3. Android 下载目录映射到应用私有目录；下载完成写入 EPUB 后通知 UI 书架刷新。
4. 通过 Android 可见的后台任务机制运行长任务，显示通知和当前进度；退出界面不能误取消任务。
5. 错误结构至少包含阶段、可读描述、是否可重试；UI 提供重试入口。
6. 保留现有 Rust 断点续传状态，进程重启后重新扫描并恢复未完成任务。

**M2 验收：** 真机从搜索到下载 EPUB 并打开阅读；可取消；网络中断后恢复；失败显示可理解原因。

## 6. M3：发布前检查

- 验证存储空间不足、权限撤销、无网络、服务返回异常、空目录和大型 EPUB。
- 确认任务通知与 Android 后台限制兼容；屏幕锁定期间按设计继续或暂停。
- 提供用户主动删除书籍和文件的操作，并确认不会误删其他目录文件。
- 准备隐私说明、版本信息和安装包；检查下载源及应用发布政策。

## 7. 日常开发约定

- 每次只推进一个验收闭环；先让功能真机可运行，再加视觉完善。
- Kotlin 层负责 Android 生命周期、界面、文件选择与展示；Rust 层负责下载核心和已有状态兼容。
- FFI 不传递裸指针所有权给 UI；异步任务使用稳定任务 ID，取消和进度通过明确接口交互。
- 不在日志或界面输出密码、token、完整授权请求头。
- 功能未在 Android 真机完成一次操作前，不标记里程碑完成。

## 8. 首次开工清单

- [ ] 确认 Android Studio、SDK、NDK、JDK、Rust target 均可用。
- [ ] 新建 `android/` Gradle 工程并提交 wrapper。
- [ ] Rust Android 动态库构建成功。
- [ ] Compose 按钮完成一次 Rust FFI 调用。
- [ ] 真机安装并记录设备型号、Android 版本和构建命令。
- [ ] 再开始 EPUB/TXT 导入阅读切片。
