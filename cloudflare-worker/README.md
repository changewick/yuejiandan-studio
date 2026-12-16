# 清韵听书 · 24h 免费云端语音后端（1 分钟复制粘贴部署教程）

无需绑信用卡、无需任何命令行、**无需填写任何 API Key**，每天免费 10 万次语音请求，两台电脑都关机时也能在 iPhone 上 24 小时流畅听完 5 万字长文！

## 三步完成部署（全程 1 分钟）

1. **打开 Cloudflare 控制台**  
   登录 [https://dash.cloudflare.com/](https://dash.cloudflare.com/)（免费注册即可）➔ 左侧菜单点 **计算 (Workers 和 Pages)** ➔ 点右上角 **创建 (Create)** ➔ 选择 **从 Hello World! 开始 (Create Worker)** ➔ 名字随便起（例如 `qingyun-tts`）➔ 点 **部署 (Deploy)**。

2. **粘贴单文件代码**  
   部署成功后点右上角 **编辑代码 (Edit code)**：
   - 把编辑器里原有的几行默认代码 **全选删除**；
   - 打开本文件夹里的 [`worker.js`](./worker.js)，**全选复制并粘贴进去**；
   - 点击右上角 **部署 (Deploy)** 保存。

3. **手机一键绑定（免手敲网址）**  
   在 iPhone Safari 打开刚才生成的 `https://qingyun-tts.你的名字.workers.dev` 网址，直接点击页面上的 **「📱 一键绑定到清韵听书 App」** 按钮，就会自动跳回清韵听书并填好 24h 云端节点！
