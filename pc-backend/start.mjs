/**
 * 清韵听书 — Windows 电脑端无条件启动入口
 * 由 双击一键启动后端.bat / start-pc.bat 调用，避免任何 Windows 盘符大小写或短路径判断失效问题。
 */
import {startPcServer} from './server.mjs';

startPcServer({
  autoOpenBrowser: true,
  autoStartTunnel: true,
});
