# 清韵听书 2.0 (qingyun-tingshu) · 阶段整改方案与完整项目打包说明

- **打包日期**：2026-12-21
- **阶段进度**：已完成 **第零步（完整无密钥备份）**、**核心目标 A/B/C**、**第一阶段 P0（3.1–3.5 播放系统重构）**、**第二阶段 P0（4.1–4.3 手机端流畅度与大文本导入优化）**
- **电脑后端版本**：`2026.12.18-v3`（含磁盘缓存多维隔离与内容拦截自动接力本地 GPU）
- **在线体验**：https://changewick.github.io/yuejiandan-studio/
- **开源仓库**：https://github.com/changewick/yuejiandan-studio
- **安全检查**：打包前已通过敏感信息扫描，**不包含** `config.json`、`pc-backend/cache/`、`.env`、`node_modules/`、`dist/` 或任何 API Key。

---

## 一、三个下载包说明（可直接从 GitHub Pages 下载）

| 压缩包 | 在线直链 | 内容与适用场景 |
| --- | --- | --- |
| `qingyun-tingshu-full-project.zip` | https://changewick.github.io/yuejiandan-studio/qingyun-tingshu-full-project.zip | 完整源码 + 配置 + CI 工作流 + `pc-backend/` + `cloudflare-worker/` + 本说明文档（已排除嵌套 zip 与本地缓存，适合二次开发、备份迁移、本地构建） |
| `pc-backend-windows.zip` | https://changewick.github.io/yuejiandan-studio/pc-backend-windows.zip | 独立 Windows 电脑极速语音后端（7 个文件，零 npm 依赖；部署到主电脑后双击 `start-pc.bat`） |
| `cloudflare-worker.zip` | https://changewick.github.io/yuejiandan-studio/cloudflare-worker.zip | 独立 24h 免费云端后端（`worker.js` + `README.md`；电脑关机时备用） |
| `SHA256SUMS.txt` | https://changewick.github.io/yuejiandan-studio/SHA256SUMS.txt | 三个压缩包的 SHA-256 校验值清单 |

---

## 二、清韵听书 2.0 已落地工程整改方案详解

### 1. 产品三大核心目标落地（目标 A / B / C）

- **目标 A（速度快，异步播放流水线）**：
  - 首段短句快切出声 + 双工位 `N+1`（优先级 1）/ `N+2`（优先级 2）并发预加载队列。
  - **播放优先权让行机制**：当前台处于 `loading` / `buffering` 等待音频时，后台预加载工位自动以 250ms 步进让行，绝不抢占当前播放带宽。
  - **全链路请求超时 + 退避重试**：Gemini 直连（22s 超时）与电脑后端均支持组合 `AbortSignal`，遇瞬时网络抖动自动指数退避重试（前台 750ms、后台预取 900ms），遇 429 自动轮换模型并触发预取冷却。
- **目标 B（声音有感情，上下文叙事分析）**：
  - 新增只读上下文叙事分析器 `src/utils/narrativeAnalyzer.ts`（扫描 `[i-2 .. i+1]` 四段窗口，不改动原文一字）。
  - 自动区分 **纯旁白 (`narration`)**、**纯人物对白 (`dialogue`)**、**旁白夹对白 (`mixed`)**；识别 2–4 字说话人姓名并跨连续对白保持角色归属；用确定性哈希为不同角色分配稳定声线寄存器（偏清亮/沉稳/柔和/干脆），并沿袭前文紧张、低沉、欢快或温情的情绪惯性。
- **目标 C（原文零删改，拒绝静默审查跳过）**：
  - `src/utils/textParser.ts` 移除原有的 `****`、`____`、反引号删减逻辑，100% 保留用户导入的小说、历史、社评、剧本原文。
  - Gemini 请求显式配置 `safetySettings: BLOCK_NONE`，并严格检查 `promptFeedback.blockReason` 与 `finishReason`（`SAFETY` / `PROHIBITED_CONTENT` / `BLOCKLIST` 等）：一旦云端接口拒绝合成，立即抛出明确的 `ContentBlockedError` 告知原因，绝不静默跳过或篡改原文。
  - 电脑后端在 `gemini-first` 模式下若遇 Gemini 内容拦截，自动无缝接力到用户自托管的本机 / 4060 `GPT-SoVITS` 本地模型朗读原文。

### 2. 第一阶段 P0：播放系统全面加固（3.1 – 3.5）

- **3.1 统一 7 态播放状态机（`src/hooks/useAudioReader.ts`）**：
  - 规范化 `idle | loading | playing | paused | buffering | error | completed` 状态流转。
  - 连续点击同一段防抖防重、跳段递增 `playbackSessionRef` 立即 `abort()` 旧请求、暂停即停止后台预加载、切书/关闭清理播放资源与 `ObjectURL`。
  - **切音色/切引擎即时隔离**：计算全维度 `synthSignature`；暂停期间切音色自动卸载旧 `audio.src`，继续播放时立即按新音色重新合成；加载中切音色立即中断旧请求并重发。
- **3.2 真正的有界并发预加载队列**：
  - `N+1`、`N+2` 严格优先级调度 + `inFlightRequestsRef` 请求去重合并 + 22s 超时 + 瞬时失败退避重试 + 播放优先权让行。
  - 电脑后端 `/prefetch` 同步走 `normalizeGptSovitsText(p, effectiveScriptMode)`，确保剧本模式下前后台磁盘缓存键 100% 一致。
- **3.3 无缝衔接与 Safari 手势兼容**：
  - 保留 iOS Safari 静音 WAV 手势解锁，每段切换及时 `URL.revokeObjectURL` 防止内存泄漏，下一段已命中缓存时零延迟衔接，未就绪时明确进入 `buffering` 状态且绝不叠音。
- **3.4 二进制音频格式魔数校验（`src/utils/audioFormat.ts`）**：
  - 严格检查 `RIFF/WAVE`、`ID3`/MPEG 帧同步头（MP3）、`OggS`、`fLaC`、`ftyp`（M4A）二进制文件头，绝不盲目套 WAV 头。
  - 对 `audio/L16;codec=pcm;rate=24000` 等原始 PCM 动态解析真实采样率、声道数、位深后再封装标准 44 字节 WAV 头；无 MIME 或 `application/octet-stream` 返回自动按魔数识别真实格式并记录告警。
- **3.5 L1 + L2 双层缓存整改（`src/utils/audioCache.ts` & `pc-backend/server.mjs`）**：
  - 升级 `CACHE_SCHEMA_VERSION = 'v2'`，缓存键完整覆盖：原始文本、服务商、模型、声音 ID、语速、音调、情绪/上下文提示、剧本模式 `scriptMode`、方言 `dialect`、参考音频路径与参考台词 `promptText/promptLang`；电脑后端磁盘缓存同步纳入 `ref_audio_path` 与 `prompt_text`。
  - **旧版缓存自动失效清理**：读取或淘汰扫描遇到非 `v2|` 旧键立即判定失效并后台异步清除。
  - **真 LRU + 双重容量上限 + 一键全清**：L1 内存上限 `20MB / 36 段`，L2 IndexedDB 上限 `45MB / 160 段`、单文件上限 `8MB`；读取命中节流刷新 `updatedAt` 实现真 LRU；用户点击清理缓存通过 `onAudioCacheCleared` 同时清空 L1 内存与 L2 IndexedDB（启动 App 时保留已有缓存不误清）。
- **3.6 PC 后端安全加固、模型清理与云端一键绑定统一**：
  - `GET /` 控制台移除 `geminiApiKey` 明文回填（留空提交自动保留原密钥，填 `CLEAR` 可主动清空）；`/api/config`、`/api/clear-cache`、`/api/shutdown` 增加防反向代理本机直连校验并收紧管理接口 CORS（仅允许本机 Loopback Origin，绝不返回 `*`）。
  - 彻底清理已停用的旧版 2.5 Preview TTS 模型引用，改为 `gemini-3.8-flash-lite-tts` 与 `gemini-3.8-flash-tts` 互为 `429` 备用轮换。
  - 统一 Cloudflare Worker（`worker.js`）与 `src/utils/storage.ts` 的一键绑定参数（`?bindLocal=...&slot=pc1|pc2`，并向下兼容旧 `?bindSlot=cloud&url=...`）。
  - `start-pc.bat` 与 `双击一键启动后端.bat` 双脚本均内置 8788 端口旧进程自动清理逻辑。

### 3. 第二阶段 P0：手机端文字与界面流畅度优化（4.1 – 4.3）

- **4.1 React 重渲染隔离（`src/App.tsx` & `src/components/ParagraphItem.tsx`）**：
  - 将高频播放段落位置提取至 `liveProgressRef`，播放推进过程中不再每次 `setBooks()` 克隆整套书架数组；传给 `ParagraphItem` 的 4 个回调全部稳定化（`[]` 依赖），配合 `React.memo` 避免整书段落重渲染。
- **4.2 阅读进度节流持久化（`src/utils/storage.ts`）**：
  - 新增 `saveBookProgressThrottled`（2.5 秒节流写盘）与 `saveBookProgressImmediate`，在暂停、跳段、切书、`visibilitychange`（切后台）、`pagehide`（划掉页面）时立即落盘，既消除高频同步 `localStorage` 卡顿，又保证异常退出不丢进度。
- **4.3 零换行超大文本 Web Worker 增量导入（`src/utils/textParser.ts` & `src/utils/textParser.worker.ts`）**：
  - 支持 3 万～10 万+ 字无换行长文按约 2,400 字窗口增量切片（智能贴合中文引号闭合边界），并在 `ImportSheet.tsx` 中通过 Web Worker 后台解析、实时显示 `0%–100%` 进度条与一键取消按钮，彻底消除主线程卡死。

---

## 三、完整目录结构

```text
qingyun-tingshu/
├── .github/workflows/deploy-pages.yml   # GitHub Actions 自动类型检查、测试、构建并部署 GitHub Pages
├── .gitattributes                       # 强制 .bat 文件纯 ASCII + CRLF 行尾
├── .gitignore                           # 忽略 node_modules / dist / .env / config.json / cache/
├── index.html                           # PWA HTML 入口
├── metadata.json                        # 应用元信息
├── package.json                         # 依赖与脚本 (dev/build/preview/lint)
├── tsconfig.json                        # TypeScript 严格模式配置
├── vite.config.ts                       # Vite 8 + Tailwind v4 + VitePWA 配置
├── README.md                            # 基础运行说明
├── PROJECT_PACKAGE_GUIDE.md             # 本整改方案与打包说明文档
├── public/                              # 静态资源、PWA 图标与在线下载压缩包
│   ├── .nojekyll
│   ├── apple-touch-icon.png
│   ├── icon.svg
│   ├── pwa-192x192.png
│   ├── pwa-512x512.png
│   ├── pwa-maskable-512x512.png
│   ├── qingyun-tingshu-full-project.zip
│   ├── pc-backend-windows.zip
│   ├── cloudflare-worker.zip
│   └── SHA256SUMS.txt
├── src/
│   ├── main.tsx                         # React 入口
│   ├── index.css                        # 全局样式与护眼主题变量
│   ├── App.tsx                          # 主界面与低频/高频状态隔离编排
│   ├── components/
│   │   ├── BookshelfPanel.tsx           # 书架管理面板
│   │   ├── BottomSheet.tsx              # 通用底部抽屉
│   │   ├── DevPerfPanel.tsx             # 性能监控面板
│   │   ├── IOSInstallModal.tsx          # iPhone 添加主屏幕引导
│   │   ├── ImportSheet.tsx              # Web Worker 进度条 + 可取消大文本导入抽屉
│   │   ├── ParagraphItem.tsx            # React.memo 单段渲染（含 buffering/loading 反馈）
│   │   ├── SettingsSheet.tsx            # 引擎、双电脑、缓存清理与健康检测设置
│   │   └── VoiceSheet.tsx               # 音色选择、风格词、双机快捷切换
│   ├── data/
│   │   ├── sampleBooks.ts               # 内置示例书籍
│   │   └── voices.ts                    # Gemini 音色元数据、主题与字体配置
│   ├── hooks/
│   │   ├── useAudioReader.ts            # 7 态音频播放机、优先级预取队列、退避重试、L1/L2 缓存协调
│   │   └── usePWAInstall.ts             # PWA 安装状态 hook
│   ├── types/
│   │   └── reader.ts                    # TypeScript 核心类型定义（含 7 态 PlaybackStatus）
│   └── utils/
│       ├── audioCache.ts                # IndexedDB v2 多维键缓存、旧键失效、真 LRU 与清理通知
│       ├── audioFormat.ts               # RIFF/WAVE/MP3/OGG/FLAC/M4A 魔数检测与 PCM 动态封装
│       ├── audioFormat.test.ts          # 音频格式与缓存 v2 隔离/失效单元测试
│       ├── bookContentDb.ts             # IndexedDB 书籍正文异步存储
│       ├── narrativeAnalyzer.ts         # 多段上下文旁白/对白、角色声线一致性与情绪惯性分析器
│       ├── narrativeAnalyzer.test.ts    # 上下文叙事分析单元测试
│       ├── pcBackend.test.ts            # 电脑后端单元测试 (TLS 隧道池/多GPU/内容拦截接力)
│       ├── perfMonitor.ts               # 耗时统计与调试指标
│       ├── scriptParser.ts              # 剧本/对白舞台提示解析
│       ├── storage.ts                   # 节流/即时阅读进度保存与设置迁移
│       ├── textParser.ts                # 零删改原文增量分段器（支持零换行超长文本）
│       ├── textParser.test.ts           # 分段器与原文零删改单元测试
│       ├── textParser.worker.ts         # 后台大文本解析 Web Worker
│       ├── ttsChunker.ts                # 首句短切片加速出声
│       ├── ttsClient.ts                 # Gemini 直连(22s超时/BLOCK_NONE)、双机接力、魔数校验
│       └── ttsClient.test.ts            # TTS 客户端、内容审核报错与双机容灾单元测试
├── pc-backend/
│   ├── server.mjs                       # 主服务 (TLS 连接池/双路预合成/多维缓存哈希/本地GPU接力)
│   ├── qr.mjs                           # 零依赖 SVG 二维码生成器
│   ├── start.mjs                        # 启动入口
│   ├── start-pc.bat                     # 推荐启动脚本 (含自动清理旧版 8788 端口进程)
│   ├── 双击一键启动后端.bat              # 中文名启动脚本 (已同步自动清理旧版 8788 端口进程)
│   ├── config.example.json              # 配置模板 (实际 config.json 由控制台生成，不入包)
│   └── README.md                        # 电脑后端使用指南
└── cloudflare-worker/
    ├── worker.js                        # 24h 零密钥 Cloudflare Worker 单文件后端
    └── README.md                        # 1 分钟部署说明
```

---

## 四、快速启动与部署

### 前端本地开发 / 打包（Node 20+ 或 Bun）
```bash
bun install      # 或 npm install
bun run dev      # 本地开发预览
bun run lint     # TypeScript 类型检查 (tsc --noEmit)
bun test         # 运行全部 37 项单元测试
bun run build    # 生成 dist/ 生产静态包
```
> 提示：`vite.config.ts` 生产构建使用 `base: '/yuejiandan-studio/'`（适配 GitHub Pages）；若部署到自有域名根目录，将该行改为 `'/'` 即可。

### Windows 电脑后端
1. 解压 `pc-backend-windows.zip`（升级旧版时把旧 `config.json` 复制进来即可保留 Key 和代理配置）。
2. 双击 **`start-pc.bat`**（或 **`双击一键启动后端.bat`**，两者均已内置清理 8788 旧进程逻辑），等待浏览器打开 `http://127.0.0.1:8788`。
3. 填入 Gemini API Key（仅在本机直连控制台写入本地配置，页面不回显明文密钥）、本机代理地址（如 `127.0.0.1:7890`）、可选的本机或 4060 电脑 `GPT-SoVITS` 地址（如 `http://192.168.1.x:9880/tts`），保存后点击「试听一句（顺便测速）」。
4. 终端执行一次 `tailscale serve --bg 8788`，手机扫码或填 `https://电脑名.tailxxxx.ts.net` 绑定。

---

## 五、打包前验证摘要
- `bun test`：**37 pass / 0 fail**（824 expect assertions，覆盖 5 个测试套件）
- `node --check`：`pc-backend/server.mjs`、`qr.mjs`、`start.mjs`、`cloudflare-worker/worker.js` 全部通过
- 下一待执行阶段（按总指令）：**第五章（第三阶段：建立统一 `src/tts/` 多引擎 TTS Provider 架构）** 与 **第六章（第四阶段：接入国际/本地多 TTS 服务）**
