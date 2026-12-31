# 手机小说阅读器用户体验改善执行计划（Agent Execution Plan）

> 本文档面向自动化开发 Agent，基于当前仓库代码（`mobile/`）的用户视角体验评审整理。每个任务均包含明确的文件范围、实现要点、数据兼容要求与验收标准，可直接按阶段逐项拆解执行。

## 0. 全局约束与工程红线（执行前必读）

在修改任何代码前，Agent 必须遵守以下规则（与 `mobile/AGENTS.md`、`MAINTAINING.md` 保持一致）：

1. **产品边界**：唯一目标是 `mobile/` 下的 Android 手机阅读器（Expo `~57.0.25` / React `19.2.3` / React Native `0.86.3` / TypeScript `~6.0.3`）。严禁恢复电脑端下载器或后端服务；严禁实现 `AI_NOT_FIX_CASES.md` 中明确拒绝的功能（如一键批量自动更新全部书籍队列、VIP/登录下载、通用 HTTP API）。
2. **禁止手改原生生成目录**：`mobile/android/` 与 `mobile/ios/` 由 Expo CNG 生成，禁止手工编辑。若任务引入原生依赖，必须先核对 Expo 57 文档，使用 `npx expo install <package>` 安装并更新 `package-lock.json`，并在提交说明中注明“需要重新构建 APK，无法仅靠 OTA 热更新”。
3. **数据与身份兼容**：
   - SQLite 表结构变更必须在 `mobile/src/libraryRepository.ts` 中通过递增 `CURRENT_SCHEMA_VERSION`（当前为 `4`）和顺序 `PRAGMA user_version` 迁移实现，严禁破坏或清空已有书架、阅读进度、章节缓存和下载任务。
   - 保留已下线的番茄旧书籍本地文件与阅读进度，不改写既有 `book.id` 和 `officialBookId` 身份格式。
   - 禁止仅凭章节 ID 跨书匹配章节。
4. **导航架构**：沿用 `mobile/App.tsx` 的轻量化 `Screen` 联合类型与 `Modal` 交互，不引入新的路由框架。
5. **每次变更后的必跑验证**：
   ```sh
   cd mobile
   npm run typecheck
   npm run lint
   npm test
   ```
   任何新增逻辑或 UI 交互都必须在 `mobile/tests/`（逻辑测试）或 `mobile/tests/ui/`（Jest + React Native Testing Library）中补充回归测试。

---

## Phase 1：立竿见影的顺手度优化（纯 JS/TS，低风险，可 OTA 发布）

本阶段不引入新的原生依赖，全部可在现有架构内安全落地。

### P1-1：阅读器目录增强（自动定位当前章 + 倒序 + 目录搜索）
- **用户痛点**：长篇小说读到数百章后，每次打开目录都从第 1 章开始，翻找困难；追更时无法一键看最新章。
- **涉及文件**：
  - `mobile/src/ReaderDirectoryModal.tsx`
  - `mobile/src/appStyles.ts`
  - `mobile/tests/ui/`（新增或扩展目录弹窗测试）
- **实现要点**：
  1. 为目录 `FlatList` 提供稳定的行高（或 `getItemLayout`）与 `ref`，在 `visible` 变为 `true` 时自动滚动定位到当前 `chapterIndex`（并处理 `onScrollToIndexFailed` 兜底，避免长列表越界崩溃）。
  2. 在目录头部新增**正序 / 倒序**切换按钮，倒序时仅反转展示顺序，点击回调仍传回原始 `chapterIndex`，不得改变底层章节索引。
  3. 在目录头部下方新增轻量搜索框，按章节标题不区分大小写过滤（保留原章节序号与“正在读”标记），清空搜索后恢复当前章定位。
- **验收标准**：
  - 打开 500+ 章书籍目录时，当前阅读章节可见且高亮。
  - 切换倒序后首条为最新章，点击后正确跳转到对应原索引章节。
  - 搜索关键词能准确筛选章节并跳转，无匹配时显示友好空状态提示。

### P1-2：书架支持“最近阅读”排序并展示阅读进度
- **用户痛点**：书架只有“最近添加”和“按书名”排序，刚读完退出的书不会置顶；卡片上看不到已读进度。
- **涉及文件**：
  - `mobile/src/libraryRepository.ts`
  - `mobile/App.tsx`
  - `mobile/src/ShelfScreen.tsx`
  - `mobile/src/appStyles.ts`
  - `mobile/tests/` 与 `mobile/tests/ui/`
- **实现要点**：
  1. 复用现有 `reading_progress` 表的 `chapterIndex` 与 `updatedAt`（以及 PDF 进度存储），在 `loadBooks()` 或新增的书架摘要查询中为每本书附带可选的 `lastReadAt` 与 `readChapterIndex` / `readPageIndex`（避免在渲染层 N+1 查询 SQLite）。
  2. `ShelfScreen` 排序模式新增 `'lastRead'`（“最近阅读”，并设为默认或将用户选择持久化到 `app_settings`）；从未读过的书按 `createdAt` 排在已读书籍之后。
  3. 书架卡片底部元数据区展示精简阅读进度：例如已开始阅读时显示 `读至 12/120 章` 或 `10%`（PDF 显示 `12/80 页`），未开始阅读时显示 `未读 · 120 章`。
- **验收标准**：
  - 打开一本书阅读并返回书架后，该书在“最近阅读”模式下自动排到首位。
  - 书架卡片正确反映 TXT/EPUB/PDF/在线书的当前进度，且不增加明显启动耗时。

### P1-3：书架入口优化、隐藏无源 TXT 更新按钮与文案统一
- **用户痛点**：书架书多时底部“＋”入口难找；本地导入的无源 TXT 也显示“更新”按钮，点击必报错；文案中仍残留旧版“番茄阅读器”限定描述。
- **涉及文件**：
  - `mobile/src/ShelfScreen.tsx`
  - `mobile/src/appStyles.ts`
  - `mobile/App.tsx`
- **实现要点**：
  1. 在 `ShelfScreen` 顶部 Header 右侧增加常驻的“＋ 添加”按钮（保留底部网格末尾卡片或仅在空书架时展示，避免重复干扰），点击同样触发 `onOpenImport`。
  2. 抽取辅助判断函数（如 `canCheckBookUpdates(book: Book): boolean`）：仅当 `book.readingMode !== 'online' && book.format === 'txt' && Boolean(book.officialBookId)` 且不属于已下线番茄 ID（不匹配 `/^(?:\d{1,30}$|tomato~)/`）时，才在卡片底部和长按管理菜单中启用“更新”按钮；纯本地导入的 TXT 不再显示误导性的“更新”按钮。
  3. 审视并统一 `ShelfScreen.tsx` 中的过时文案（例如将“目前仅支持番茄阅读器下载的 TXT 书籍”改为“仅支持通过网络书源下载的 TXT 书籍”），不修改应用包名或影响旧数据读取。
- **验收标准**：
  - 书架有 20 本书时无需下滑即可在顶部触发导入/找书。
  - 本地导入的 TXT 卡片不显示“更新”按钮；由活动书源下载的 TXT 正常显示并可检查更新。

### P1-4：本地导入支持一次多选批量导入
- **用户痛点**：手机本地有多本 EPUB/TXT/PDF 时，必须逐本重复点击导入。
- **涉及文件**：
  - `mobile/App.tsx`
  - `mobile/tests/ui/`
- **实现要点**：
  1. 将 `DocumentPicker.getDocumentAsync` 参数开启 `multiple: true`。
  2. 顺序处理选中的 `assets` 列表，单本失败时记录失败文件名并继续处理其余文件，不中断整批导入；复用现有临时文件清理与去重逻辑。
  3. 若只选了 1 本，保持现有“导入成功后直接打开阅读”的流畅体验；若选了多本，全部完成后刷新书架并弹窗汇总（如“成功导入 5 本，失败 1 本（原因）”）。
- **验收标准**：
  - 单选导入行为与原先完全一致。
  - 多选导入混合 TXT/EPUB/PDF 时，有效文件全部入库，异常文件不污染书架且给出明确提示。

### P1-5：修复阅读设置预览字号被锁死的问题
- **用户痛点**：`ReaderSettingsModal.tsx` 中预览文本使用了 `Math.min(fontSize, 20)`，调大到 21~30 时预览区毫无变化。
- **涉及文件**：
  - `mobile/src/ReaderSettingsModal.tsx`
  - `mobile/src/appStyles.ts`
- **实现要点**：
  1. 移除预览区的 `Math.min(fontSize, 20)` 截断，直接使用真实的 `fontSize` 与 `Math.round(fontSize * lineSpacing)` 渲染预览文本。
  2. 为 `previewCard` 设置合理的最大高度或内部可滚动/截断保护，确保 30px 大字号下不会把下方设置项挤出小屏视口（可将 `settingsCard` 主体包在 `ScrollView` 中）。
- **验收标准**：
  - 字号在 14~30 全范围内调节时，预览区文字大小和行距实时、真实变化，且底部“完成”与所有设置项在常见屏幕高度下均可完整操作。

---

## Phase 2：阅读器核心体验升级

本阶段重点提升长时间阅读的舒适度与功能完整性。除 `P2-5` 外均为纯 JS/TS 实现。

### P2-1：多套护眼背景主题 + 页边距与段间距调节
- **涉及文件**：
  - `mobile/src/libraryRepository.ts`（SQLite `PRAGMA user_version` 迁移 `4 -> 5`）
  - `mobile/src/ReaderScreen.tsx`
  - `mobile/src/ReaderSettingsModal.tsx`
  - `mobile/src/appStyles.ts`
  - `mobile/tests/`（新增数据库迁移兼容测试）
- **实现要点**：
  1. 扩展 `ReaderPreferences`：新增 `theme: 'paper' | 'sepia' | 'green' | 'dark'`（或保留 `darkMode` 兼容旧字段并映射到主题）、`horizontalPadding`（如 16 / 22 / 28）与 `paragraphSpacing`（紧凑 / 标准 / 宽松）。
  2. 在 `libraryRepository.ts` 中编写幂等的 v5 迁移脚本（`ALTER TABLE reader_preferences ADD COLUMN ...`），确保老用户升级后无损继承原有 `darkMode`、`fontSize`、`lineSpacing`、`pageTurnMode`。
  3. 在 `ReaderSettingsModal` 中提供直观的色块按钮切换主题（米白纸张、暖黄羊皮纸、护眼豆沙绿、夜间深色），预览区与阅读正文同步生效。
- **验收标准**：
  - 旧版本 v4 数据库升级到 v5 后原有设置不丢失。
  - 各主题下文字与背景对比度清晰，顶栏/底栏/弹窗配色协调。

### P2-2：沉浸底栏进度百分比与菜单章节快速拖动条
- **涉及文件**：
  - `mobile/src/ReaderScreen.tsx`
  - `mobile/src/appStyles.ts`
- **实现要点**：
  1. 沉浸阅读底栏（`readerMinimalFooter`）除时间外，补充显示当前章节序号与全书百分比（例如 `12/200 · 6.0%`），排版保持克制不喧宾夺主。
  2. 呼出底部菜单（`readerDock`）时，在“上一章 / 下一章”上方增加可拖动的章节进度轨道（纯 RN 手势实现即可，避免引入重型第三方组件）：拖动过程中实时预览目标章节名与序号，松手后再触发 `goChapter(targetIndex)`。
- **验收标准**：
  - 拖动进度条过程中不触发频繁的章节 IO 加载，松手后准确跳转并保存进度。

### P2-3：优化“左右翻页”截断半行文字的问题
- **涉及文件**：
  - `mobile/src/ReaderScreen.tsx`
  - `mobile/tests/`
- **实现要点**：
  1. 在 `turnPage` 计算翻页步长时，不再直接用原始 `viewportHeight`，而是结合当前 `lineHeight` 向下取整并预留至少 `1 * lineHeight` 的上下文重叠（例如 `const effectiveStep = Math.max(lineHeight * 3, Math.floor((viewportHeight - lineHeight) / lineHeight) * lineHeight)`）。
  2. 保持跨章翻页边界判定与动画流畅，不破坏现有单章流式 TXT（`isStreaming`）翻页逻辑。
- **验收标准**：
  - 左右翻页时不再出现跨页漏字或底部文字被截断后下一页接不上的情况。

### P2-4：正文长按复制、书签与书内全文搜索
- **涉及文件**：
  - `mobile/src/libraryRepository.ts`（SQLite 迁移新增 `bookmarks` 表：`id, bookId, chapterIndex, scrollY, textOffset, excerpt, createdAt`）
  - `mobile/src/ReaderScreen.tsx`
  - `mobile/src/ReaderDirectoryModal.tsx`（目录弹窗内增加“目录 / 书签”双 Tab）
  - `mobile/src/bookReader.ts`（提供可取消的按章流式关键词搜索接口，注意控制大 TXT 内存占用）
- **实现要点**：
  1. 呼出阅读菜单时提供一键“加书签 / 取消书签”按钮，记录当前章节、位置与首行摘录；在目录弹窗的“书签”标签页中可点击跳转或删除。
  2. 为正文提供可控的文本选择/复制能力（注意验证在 `pageTurnMode === 'tap'` 与 `'scroll'` 下不会与点击呼出菜单手势冲突）。
  3. 增加“书内搜索”弹窗：对本地 TXT/EPUB 支持按关键词分章扫描（使用 `AbortSignal` 支持随时取消，限制单次最大命中条数防止卡顿），点击命中项直接跳转到对应章节。
- **验收标准**：
  - 书签增删查跳转正常，重开 App 后持久化保留。
  - 在 5MB+ 大 TXT 上搜索关键词不卡死 UI，可随时取消。

### P2-5：沉浸阅读硬件控制增强（需原生依赖，需构建新 APK）
- **涉及文件**：`mobile/package.json`、`mobile/src/ReaderScreen.tsx`、`mobile/src/ReaderSettingsModal.tsx`
- **实现要点**：
  1. **屏幕常亮**：通过 `npx expo install expo-keep-awake` 在进入 `ReaderScreen` / `PdfReaderScreen` 时按偏好开关保持屏幕常亮，退出阅读自动释放。
  2. **独立亮度调节**：通过 `npx expo install expo-brightness` 在阅读设置中提供“跟随系统 / 自定义亮度”滑块，退出阅读恢复系统亮度。
  3. **音量键翻页**（可选）：先调研兼容 Expo 57 / RN 0.86 的轻量模块或 Config Plugin，如无稳定维护方案则延后，不强行手改 `mobile/android/`。
- **验收标准**：
  - 退出阅读或切后台后，系统亮度与休眠策略能正确恢复，不污染系统全局设置。

---

## Phase 3：视觉辨识度、网络找书与在线转离线

### P3-1：EPUB 封面提取与彩色文字封面
- **涉及文件**：
  - `mobile/src/epub.ts`
  - `mobile/src/libraryRepository.ts`（`books` 表增加可选 `coverUri TEXT` 字段）
  - `mobile/App.tsx`
  - `mobile/src/ShelfScreen.tsx`
- **实现要点**：
  1. 导入 EPUB 时解析 OPF `<meta name="cover">` 或 `properties="cover-image"`，将封面图片提取并保存到应用私有目录 `books/covers/<bookId>.<ext>`，删除书籍时同步清理封面文件。
  2. 无封面图片的书籍（TXT、在线书或无封面 EPUB），根据 `book.title` 哈希值从 6~8 套低饱和度纸质色板中选择底色，在封面上排布完整书名（最多 3 行）替代当前的单一首字。
- **验收标准**：
  - 导入带封面的 EPUB（如根目录测试样本《红树林》《黄金时代》）能正常显示真实封面；无封面书籍视觉区分清晰。

### P3-2：在线书“一键转离线缓存”并无缝继承阅读进度
- **涉及文件**：
  - `mobile/src/ShelfScreen.tsx`
  - `mobile/src/ReaderScreen.tsx`
  - `mobile/src/useDownloadTasks.ts`
  - `mobile/src/tomatoDownload.ts`
  - `mobile/App.tsx`
- **实现要点**：
  1. 在在线书籍的长按管理菜单和阅读器顶部菜单中，增加“下载全本到本地（转离线）”入口。
  2. 复用现有下载队列下载该在线书的目录章节；下载完成落盘为本地 TXT 后，将原在线书的当前阅读进度（`chapterIndex`、`scrollY`）迁移到新本地书，并提供选项替换原在线书架条目（或合并为同一条目转为 `readingMode: 'local'`），避免书架出现两本重复书籍。
- **验收标准**：
  - 在线看到第 15 章后点击“转离线”，下载完成打开本地书直接停留在第 15 章，且书架不产生冗余重复项。

### P3-3：搜索历史与慢源分阶段加载反馈
- **涉及文件**：
  - `mobile/src/libraryRepository.ts`（`app_settings` 存储最近 10 条搜索词）
  - `mobile/src/NetworkImportScreen.tsx`
  - `mobile/src/tomatoApi.ts` / `mobile/src/nativeSources.ts`
- **实现要点**：
  1. 在 `NetworkImportScreen` 未输入关键词时展示可点击的“最近搜索”标签及“清空”按钮。
  2. 为 `getBookCatalog` 与首章试读增加可选进度回调，在界面上明确区分“正在获取目录（第 X 页）…”与“正在试读首章验证正文…”，降低慢源等待焦虑。
- **验收标准**：
  - 搜索历史跨重启持久化，点击历史词直接触发搜索；慢源加载时用户能看到明确的阶段反馈。

### P3-4：内置浏览器实用性增强（前进按钮 + 常用书签）
- **涉及文件**：
  - `mobile/src/WebNovelBrowser.tsx`
  - `mobile/src/libraryRepository.ts`（`app_settings` 持久化网页书签列表）
- **实现要点**：
  1. 工具栏补充“前进”按钮，并根据 `onNavigationStateChange` 的 `canGoBack` / `canGoForward` 精确控制按钮禁用态。
  2. 增加“收藏当前页”与“书签列表”弹出面板，支持一键直达常用小说站点并可删除书签。
- **验收标准**：
  - 浏览器前进/后退状态准确，书签重启后保留。

---

## Phase 4：数据安全与长远架构项

本阶段涉及较大架构演进或原生能力变更，建议在 Phase 1~3 稳定发布后再逐项评估实施。

### P4-1：书架与阅读进度的本地备份与恢复
- **涉及文件**：`mobile/src/libraryRepository.ts`、`mobile/src/ShelfScreen.tsx`、`mobile/App.tsx`（可新建 `mobile/src/libraryBackup.ts`）
- **实现要点**：
  1. 支持导出版本化 JSON 备份文件（包含 `schemaVersion`、书籍元数据、阅读进度、书签、阅读偏好、网页书签），通过系统分享或文件选择器保存到用户可见目录。
  2. 支持选择备份 JSON 进行恢复：按 `bookId` / `fileHash` / `officialBookId` 合并进度与偏好，对本地文件缺失的书籍给出清晰提示而非静默写入坏记录。
  3. 解决 `UPDATES.md` 中提到的调试签名切换生产签名或换机导致数据丢失的痛点。

### P4-2：真正的按页排版引擎（替代滚动模拟翻页）
- **实现要点**：
  - 针对左右翻页模式，基于视口宽高、字号、行距、页边距将章节文本预切分为离散页数组，使用水平分页容器渲染，彻底消除滚动切屏的边界误差，并支持显示当前章精确页码（如 `第 3/8 页`）。

### P4-3：Android 前台服务后台下载（需原生配置与政策更新）
- **实现要点**：
  - 若决定突破当前“仅前台运行”边界，需调研 Expo 57 兼容的 Android Foreground Service 方案（配置 `FOREGROUND_SERVICE_DATA_SYNC` 权限与通知栏进度），改造 `useDownloadTasks.ts` 的生命周期并同步更新 `README.md`、`MAINTAINING.md` 和 `mobile/AGENTS.md`。

---

## 执行建议（供 Agent 参考）

- **推荐执行节奏**：按 `Phase 1 -> Phase 2 (P2-1~P2-4) -> Phase 3 -> Phase 2 (P2-5) -> Phase 4` 的顺序，每个子任务作为一个独立提交，避免把纯 JS 改动与需要重新打包 APK 的原生改动混在同一个 PR 中。
- **基线检查**：开始任何子任务前，先在 `mobile/` 下运行 `npm run typecheck && npm run lint && npm test` 确认基线全绿；完成后再次运行全量检查并汇报变更文件与测试结果。
