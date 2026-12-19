# 清韵听书 (qingyun-tingshu) · 完整项目打包说明

- **打包日期**：2026-12-19
- **代码基准**：`main` @ `32d8e6f`（PR #21）
- **电脑后端版本**：`2026.12.18-v3`
- **在线体验**：https://changewick.github.io/yuejiandan-studio/
- **开源仓库**：https://github.com/changewick/yuejiandan-studio
- **安全检查**：打包前已通过敏感信息扫描，**不包含** `config.json`、`pc-backend/cache/`、`.env`、`node_modules/`、`dist/` 或任何 API Key。

---

## 一、三个下载包说明

| 压缩包 | 内容 | 适用场景 |
| --- | --- | --- |
| `qingyun-tingshu-full-project.zip` | 完整源码 + 配置 + CI 工作流 + `pc-backend/` + `cloudflare-worker/` + 本说明文档（已排除嵌套 zip 与本地缓存） | 二次开发、备份迁移、本地构建 |
| `pc-backend-windows.zip` | 独立 Windows 电脑极速语音后端（7 个文件，零 npm 依赖） | 部署到主电脑（建议双击 `start-pc.bat`） |
| `cloudflare-worker.zip` | 独立 24h 免费云端后端（`worker.js` + `README.md`） | 电脑关机时在 Cloudflare 部署备用 |

---

## 二、项目三大模块总览

1. **前端阅读器（iPhone Safari PWA）** — `src/` + `public/` + `index.html` + `vite.config.ts`
   - React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + `vite-plugin-pwa`
   - **模式一 (`gemini`)**：手机直连 Google Gemini 免费 TTS（默认最快 `gemini-3.8-flash-lite-tts`，429 自动轮换模型）。
   - **模式二 (`gptsovits`)**：连接 Windows 电脑后端（Tailscale 永久 HTTPS），支持智能双机 / 电脑 1 / 电脑 2 与 45 秒冷却自动接力。
   - 能力：3k–50k 字长文分段与异步时间片导入、L1 内存 + L2 IndexedDB 音频持久化缓存、长文预取、4 套护眼主题、4 种中文字体、剧本/对白舞台提示解析、PWA 安装引导、性能监控面板。

2. **Windows 电脑极速语音后端（零 npm 依赖）** — `pc-backend/`
   - Node 18/20/22/24 直接运行（未装 Node 时 `.bat` 自动下载便携版 Node 20）。
   - 可视化控制台 `http://127.0.0.1:8788`：填 Gemini API Key、代理地址（自动补全 `http://`）、引擎策略（`gemini-first` / `gemini-only` / `local-only`）、Tailscale 网址、本机/4060 多地址 GPT-SoVITS 接口。
   - **提速优化**：HTTP CONNECT 代理隧道 TLS 长连接复用池、双路并发后台预合成（遇 429 自动降为 1 路）、硬盘缓存 `pc-backend/cache/`、每段耗时实时日志、60 秒本地端口负缓存跳过。
   - **纯净两级接力**：已彻底移除晓晓/Edge 兜底（Gemini ➔ 本机/4060 GPT-SoVITS / Kokoro）。
   - **启动提示**：请双击 `start-pc.bat` 启动（含自动清理旧版占用 8788 端口进程命令；`双击一键启动后端.bat` 暂未同步该清理命令）。

3. **24h 免费云端后端（可选）** — `cloudflare-worker/`
   - 单文件 `worker.js`，无需绑信用卡与 API Key，每日免费 10 万次请求。

---

## 三、完整目录结构

```text
qingyun-tingshu/
├── .github/workflows/deploy-pages.yml   # GitHub Actions 自动类型检查、测试、构建并部署 GitHub Pages
├── .gitattributes                       # 强制 .bat 文件 CRLF 行尾
├── .gitignore                           # 忽略 node_modules / dist / .env / config.json / cache/
├── index.html                           # PWA HTML 入口
├── metadata.json                        # AI Studio 应用元信息
├── package.json                         # 依赖与脚本 (dev/build/preview/lint)
├── tsconfig.json                        # TypeScript 配置
├── vite.config.ts                       # Vite + Tailwind v4 + VitePWA 配置 (GitHub Pages base)
├── README.md                            # 基础运行说明
├── PROJECT_PACKAGE_GUIDE.md             # 本打包说明文档
├── public/                              # 静态资源与 PWA 图标
│   ├── .nojekyll
│   ├── apple-touch-icon.png
│   ├── icon.svg
│   ├── pwa-192x192.png
│   ├── pwa-512x512.png
│   └── pwa-maskable-512x512.png
├── src/
│   ├── main.tsx                         # React 入口
│   ├── index.css                        # 全局样式与护眼主题变量
│   ├── App.tsx                          # 主界面与阅读器编排 (1039 行)
│   ├── components/
│   │   ├── BookshelfPanel.tsx           # 书架管理面板
│   │   ├── BottomSheet.tsx              # 通用底部抽屉
│   │   ├── DevPerfPanel.tsx             # 性能监控面板
│   │   ├── IOSInstallModal.tsx          # iPhone 添加主屏幕引导
│   │   ├── ImportSheet.tsx              # 导入文本/文件抽屉
│   │   ├── ParagraphItem.tsx            # 单段渲染与点击朗读
│   │   ├── SettingsSheet.tsx            # 引擎、双电脑、代理与健康检测设置
│   │   └── VoiceSheet.tsx               # 音色选择、风格词、双机快捷切换
│   ├── data/
│   │   ├── sampleBooks.ts               # 内置示例书籍
│   │   └── voices.ts                    # Gemini 音色元数据、主题与字体配置
│   ├── hooks/
│   │   ├── useAudioReader.ts            # 音频播放调度、预取、缓存、重试状态机 (1425 行)
│   │   └── usePWAInstall.ts             # PWA 安装状态 hook
│   ├── types/
│   │   └── reader.ts                    # 全部 TypeScript 类型定义
│   └── utils/
│       ├── audioCache.ts                # IndexedDB 音频 Blob 持久化缓存
│       ├── bookContentDb.ts             # IndexedDB 长文内容存储
│       ├── perfMonitor.ts               # 耗时统计与调试指标
│       ├── scriptParser.ts              # 剧本/对白舞台提示解析
│       ├── storage.ts                   # localStorage 设置读写与迁移
│       ├── textParser.ts                # 5k–50k 长文分段与异步时间片切片
│       ├── ttsChunker.ts                # 首句短切片加速出声
│       ├── ttsClient.ts                 # Gemini 直连、双机接力、/prefetch、/health 探测
│       ├── pcBackend.test.ts            # 电脑后端单元测试 (代理复用/多GPU/无Edge)
│       ├── textParser.test.ts           # 分段器单元测试
│       └── ttsClient.test.ts            # TTS 客户端与双机容灾单元测试
├── pc-backend/
│   ├── server.mjs                       # 主服务 (TLS 连接池/双路预合成/控制台/二维码)
│   ├── qr.mjs                           # 零依赖 SVG 二维码生成器
│   ├── start.mjs                        # 启动入口
│   ├── start-pc.bat                     # 推荐启动脚本 (含自动清理旧版 8788 端口进程)
│   ├── 双击一键启动后端.bat              # 备用启动脚本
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
bun test         # 运行全部 21 项单元测试
bun run build    # 生成 dist/ 生产静态包
```
> 提示：`vite.config.ts` 生产构建使用 `base: '/yuejiandan-studio/'`（适配 GitHub Pages）；若部署到根目录，将第 9 行改为 `'/'`。

### Windows 电脑后端
1. 解压 `pc-backend/`（升级旧版时把旧 `config.json` 复制进来以保留 Key）。
2. 双击 **`start-pc.bat`**，等待浏览器打开 `http://127.0.0.1:8788`。
3. 填入 Gemini API Key、本机代理地址（如 `127.0.0.1:7890`）、可选的本机或 4060 电脑 GPT-SoVITS 地址（如 `http://192.168.1.x:9880/tts`），保存后点「试听一句（顺便测速）」。
4. 终端执行一次 `tailscale serve --bg 8788`，手机扫码或填 `https://电脑名.tailxxxx.ts.net` 绑定。

### Cloudflare Worker（可选 24h 备用）
按 `cloudflare-worker/README.md` 的 3 步粘贴 `worker.js` 部署即可。

---

## 五、打包前验证摘要
- `bun test`：**21 pass / 0 fail**（106 expect assertions）
- `node --check`：`pc-backend/server.mjs`、`qr.mjs`、`start.mjs`、`cloudflare-worker/worker.js` 全部通过
- GitHub Actions（`main` @ `32d8e6f`）：Typecheck + Unit Tests + Build + Pages Deploy **SUCCESS**
