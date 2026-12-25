# NGA 网页文本转译（PrivateBin）

把 NGA 帖子里那些"点开才能看"的 PrivateBin 加密外链（兼容 disroot、paste.plus、notes.henr.ee 及常见粘贴板），**直接解密并把正文显示在评论下方**。不用跳浏览器，不用手动复制密码。

> 当前版本 **v0.2.0**。个人自用工具，与 NGA 官方无关。请遵守所在地区法律法规与论坛规则。

## 功能

- **全格式支持**：支持 **PrivateBin v2**（AES-256-GCM）与 **旧版 PrivateBin v1 / SJCL**（AES-CCM/GCM），盘活 2022 年前老帖
- **多站点与自定义域名**：内置 `bin.disroot.org`、`paste.disroot.org`、`paste.to`、`privatebin.net`、`paste.mozilla.org`、`bin.idrix.fr`，支持在设置里添加个人信任的自建站点
- **Markdown 与图片附件**：支持纯 DOM 安全渲染 Markdown（防 XSS），支持内联预览加密图片附件并提供下载
- **自动识别**：按 `?<16位ID>#<密钥>` 指纹匹配，域名被插字、吞字、写成全角都能认出来
- **本地解密**：PBKDF2-SHA256 + AES-GCM/CCM 全部在设备本地完成，密文与密码不出本机
- **永久缓存（无上限，手动清理）**：解密结果永久保存在本机应用私有目录，重复浏览瞬时秒开；可在插件设置中查看占用并一键清理
- **智能密码匹配与联动**：支持 `密码/口令/提取码/暗号`、中文密码、单楼多密码就近匹配，以及「后面的密码全都是 xx」声明；按帖子 `tid` 精准隔离，输对一次密码自动联动解锁同帖其他失败卡片
- **阅读与主题**：默认浅色卡片；支持 **浅色 / 深色 / 跟随系统**、字号调节（14 / 15 / 17px）、预览长度（800 / 3000 / 8000 字）、直接显示全文开关、长文“展开全文 / 收起正文”切换
- **失败恢复与自动重试**：瞬时网络错误自动重试 5 次，其他失败自动重试 2 次；提供输入密码、重新解析、打开原链
- **未适配提示**：NGA 版本与开发目标不一致时顶部显示提示；9.9.x 版本不误报

## 一键安装（按平台自动适配）

打开 **[一键下载引导页](https://heart06215.github.io/nga_privatebin_plugin/)**（源码见 [`docs/index.html`](docs/index.html)，自动识别 Android / iOS / 电脑，并提供国内镜像切换）。

### 方式一：Android 一键安装器 APK（免 Root，推荐）

下载 `NGAExt-OneClick-Installer-v0.2.0.apk`，安装后点 **“一键安装 NGA 插件”**：

1. 安装器自动体检本机 NGA 环境（版本、签名、是否 Split APK）
2. 后台前台服务保活现场打包，切出桌面不中断
3. 首次从官方版切换会自动拉起系统卸载确认（登录会清一次），卸载完成毫秒级自动拉起系统安装确认
4. **后续更新插件无需重装安装器**：点 **“检查在线更新（60KB 模块热更）”**，仅下载 ~60KB 模块并校验 SHA-256，**3 秒原地热更新且保留登录**
5. 官方 NGA 出新版时，也可直接用 **“选择本地官方 APK 打补丁”** 或把 `.apk` 分享给安装器直接打包

### 方式二：Android Root / LSPosed 模块（免改包）

安装 `NGAExt-Module-v0.2.0.apk`（~60KB）并在 LSPosed 中启用——模块已声明 `xposedscope` 自动作用域 `gov.pianzong.androidnga`，保留官方签名，后续可直接覆盖升级且正常使用官方内更新。

### 方式三：PC 网页端 / iOS Safari 免越狱 / 安卓浏览器（3 秒安装）

安装 [`userscript/ngaext.user.js`](userscript/ngaext.user.js)：
- **电脑浏览器**：装好 Tampermonkey / Violentmonkey 后点击脚本即可 3 秒安装，支持 `bbs.nga.cn`、`nga.178.com`、`ngabbs.com`、`g.nga.cn`
- **iOS 免越狱**：在 App Store 安装免费 Safari 扩展 **Stay** 或 **Userscripts**，启用后导入脚本即可在 Safari 逛 NGA 生效，无需越狱或电脑签名
- **Android 浏览器**：支持 Via / Kiwi / Firefox 等扩展脚本的浏览器同样适用

### 方式四：iOS 越狱 Tweak（Theos 工程）

`ios-tweak/` 提供完整的越狱插件工程（已同步共享 JS 核心、支持 v1/v2 解密与 `NSURLSessionTaskDelegate` 安全重定向校验），未在实机验证，可在 macOS 下用 Theos 编译部署。

## 隐私与安全

| 项 | 说明 |
|---|---|
| 解密位置 | 全部在设备本地（Android 原生 JCE / 浏览器 WebCrypto） |
| 数据上传 | 无。不采集、不上报、无统计 |
| 安全防护 | 仅允许 HTTPS、重定向严格校验白名单域名、8MB 响应体上限、10MB 解压炸弹拦截、WebView 注入范围收敛（跳过第三方外链与广告页） |
| 缓存 | 解密正文永久保存在本机（不设上限），可在插件设置面板随时手动清理 |
| 密码 | 按帖子 `tid` 隔离保存在本机，不联网 |

## 构建与发布

版本号统一维护在根目录 [`version.properties`](version.properties)；前端共享逻辑位于 `shared/`，通过 `scripts/build-js.mjs` 同步生成 Android、iOS、Userscript 三端产物。

```powershell
# 1. 从 shared/ 同步生成三端 JS 产物
node scripts/build-js.mjs

# 2. 运行 JS 单元测试与 DOM 回归测试
npm test --if-present
node tests/js_core.mjs
node tests/dom_fixtures.mjs

# 3. 构建并测试 Android 模块（需要 JDK 17、Android SDK、Gradle 8.7）
gradle -p ngaext testDebugUnitTest assembleDebug

# 4. 构建手机端一键安装器（需要 ngaext-installer/app/src/main/assets/default.bks）
gradle -p ngaext-installer assembleDebug
```

### Release 固定签名 Secrets（GitHub Actions）

为了确保每次 Release 更新可以直接覆盖安装而不掉登录，[`.github/workflows/release.yml`](.github/workflows/release.yml) 需要配置以下仓库 Secrets：

- `DEFAULT_BKS_BASE64`：`ngaext-installer/app/src/main/assets/default.bks` 的 Base64
- `RELEASE_KEYSTORE_BASE64`：Release 签名 keystore 文件的 Base64
- `RELEASE_STORE_PASSWORD`：keystore 密码
- `RELEASE_KEY_ALIAS`：签名密钥别名
- `RELEASE_KEY_PASSWORD`：密钥密码

### 目录结构

```
shared/             三端共享 JS 核心（PrivateBin v1/v2 + UI + 平台适配器）
scripts/build-js.mjs 共享 JS 构建与 --check 同步校验脚本
userscript/         生成的跨平台浏览器用户脚本 (ngaext.user.js)
docs/index.html     GitHub Pages 智能一键下载引导页
ngaext/             Android Xposed 模块
ngaext-installer/   手机端一键安装器 2.0（支持 60KB 热更新）
installer/          电脑端打包脚本源码
ios-tweak/          iOS 越狱 tweak（Theos 工程）
tests/              Node 加密/识别/DOM 回归测试
version.properties  全局统一版本号
```

## 许可证

本项目以 **GPL-3.0** 发布，全文见 `LICENSE`。

## 免责声明

- 本工具仅把用户自己有权查看的密文在本地解密并排版，不破解、不绕过任何访问控制
- 使用者应自行确保所查看内容的合法性与授权
- 因使用本工具产生的一切后果由使用者承担
