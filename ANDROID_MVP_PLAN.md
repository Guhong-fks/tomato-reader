# Android 番茄小说应用：MVP 项目计划

## 目标

在现有 Tomato-Novel-Downloader 能力上，交付一个可安装到 Android 手机、能下载番茄小说并在应用内阅读的最小版本。项目以一个完整闭环为验收单位：找到一本书 → 下载为 EPUB → 在书架打开并阅读 → 下次从上次位置继续。

## 当前基础与边界

- 现有 Rust 程序已经具备书籍搜索、目录/正文获取、断点续传、更新检查及 EPUB/TXT/PDF 导出等能力。
- 现有 Android 支持指 Android arm64/Termux 运行；当前仓库没有 Android Studio 项目、原生界面或阅读器。
- 第一阶段保留 Rust 下载核心，Android 界面使用 Kotlin/Jetpack Compose。先通过本地 Rust 核心接口调用下载能力，不把 TUI、旧 CLI 或 Axum Web UI 嵌入 App。
- 先以 EPUB 为下载和阅读主格式。TXT 导入作为廉价补充；PDF、TTS、段评、账户体系和跨设备同步不进入 MVP。
- 默认只支持用户自行使用及本地管理；下载源、服务条款和版权边界须在发布前单独核对。

## MVP 范围

### 必须实现

1. Android 应用可安装并启动，页面包含“搜索/添加”“下载任务”“书架”三个主要入口。
2. 搜索书名并展示基本书籍信息，用户选择一本书开始 EPUB 下载。
3. 展示下载进度；支持取消、失败提示、重试和中断后续传。
4. 下载完成后自动进入书架；同时允许通过 Android 文件选择器导入 EPUB/TXT。
5. 打开 EPUB 阅读，至少支持目录章节跳转、上一章/下一章、字体大小调整。
6. 保存每本书的阅读章节和位置，重新打开后恢复。
7. 书籍、下载任务与阅读进度使用应用私有存储；导入外部文件使用 Android Storage Access Framework。

### 暂不实现

- PDF 阅读/导出、TXT 章节化下载、多种下载 API 选择、有声书、段评、社交/账号、云同步、复杂书架标签、主题商店、平板适配。
- 第三方 API 地址或 token 的分发和管理界面。

## 架构

```text
Android App (Kotlin + Jetpack Compose)
  ├─ UI：搜索、任务、书架、阅读器
  ├─ Android 层：文件选择、应用存储、通知/后台任务
  └─ Repository：书籍/任务/阅读进度状态
         │ JNI/UniFFI 边界（先做最窄可用接口）
Rust Downloader Core
  ├─ 搜索与元数据/目录
  ├─ 章节下载、断点续传、取消与进度事件
  └─ EPUB 生成与下载状态
```

Rust 当前入口与 UI、配置、文件路径及下载流程耦合较多。接入前先抽出窄接口，例如 `search(query)`、`preview(book_id)`、`start_download(book_id)`、`cancel(task_id)`、`observe_progress(task_id)`；Android 不直接访问 Rust 内部结构。书籍正文和进度保持 Rust 现有状态格式，Android 阅读进度单独保存。

## 里程碑与验收

### M0：Android 构建与 Rust 接入可行性（技术验证）

- 新建 Android 应用骨架，确认 Android arm64 目标、JNI/UniFFI 调用与打包链路。
- 从 Kotlin 调用一个无网络的 Rust 函数并在设备上显示返回值。
- 验收：Debug APK 能安装到一台 arm64 Android 设备；无 Rust 运行时崩溃。

### M1：本地导入与阅读（阅读器纵向切片）

- SAF 选择 EPUB/TXT，复制或持有授权后加入书架。
- 解析 EPUB container/OPF/spine/目录，按顺序读取 XHTML；TXT 作为单章文本读取。
- 实现章节阅读、翻章、目录导航、阅读位置持久化。
- 验收：导入至少一份常见 EPUB 和 TXT；退出重启后仍能打开并恢复阅读位置。

### M2：搜索与单书下载

- Rust 抽取搜索、预览、下载为移动端接口。
- 加入任务进度、取消、错误展示、重试和断点续传；下载格式固定为 EPUB。
- 验收：从搜索结果启动一本书下载，完成后书架可打开阅读；强制退出后可恢复任务/状态。

### M3：可发布的 MVP 收尾

- 处理大 EPUB、坏文件、权限撤销、网络失败、低存储空间等错误。
- 提供删除书籍/文件、版本号、隐私与使用说明；在真机做一次完整验收。
- 验收：干净安装后完成“搜索/下载/阅读/恢复进度”闭环，无需 Termux 或外部浏览器。

## 首版完成定义

首版只在 Android 手机上运行；主闭环是单本书、EPUB、在线搜索下载、本地阅读。下载失败原因可见，失败不损坏已经保存的章节，退出后能够续传，读到的位置能够恢复。通过这个闭环后再扩展格式和功能。

## 风险与决策触发点

- **Android Rust 构建链路**：若现有依赖无法为 Android 目标编译，先隔离不可用依赖/feature；只有 Rust 核心确实不能移植时才评估 Kotlin 重写下载层。
- **下载源可用性**：API 变化可能影响搜索或正文获取；核心接口应返回明确错误，不把某个接口的响应结构暴露给 UI。
- **Android 后台执行**：较长任务需要用户可见的进度通知并遵循系统后台限制；以真机行为决定下载任务服务实现。
- **EPUB 兼容性**：先支持常见 reflowable EPUB；固定版式、复杂脚本、加密 DRM 不承诺支持。
- **工程环境**：当前仓库尚无 Android 工程；开发机需准备 JDK、Android Studio/SDK、NDK、Rust Android target 和 cargo-ndk（或等价构建流程）。

## 下一步

先完成 M0 的 JNI 冒烟验证，再做 M1 的 EPUB/TXT 导入阅读。只有 Android 调用 Rust 成功后才抽取下载接口，避免过早重构全部下载器。
