# 幕谱 MUPU

**为视频制作、试听和剪辑纯音乐 BGM 的 Windows 桌面工作台。**

MUPU 把画面分析、配乐方案、模型连接、音乐选段、局部调整、版本管理与声画试听放在同一个项目中，也提供对话助手可调用的无界面引擎。

本仓库基于桌面版 **1.8.42** 整理，项目自有代码按 [MIT](LICENSE) 开源。第三方文件保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 可以做什么

- 标准配乐与复杂叙事，保存分段情绪、画面起伏和音乐落点。
- 根据画面结构编译模型提示词；保留预演与历史任务的兼容恢复流程。
- 连接 Suno.cn、YuE2、ACE-Step、Stable Audio、MiniMax 等已有服务，保留各模型的独立请求字段与回执。
- 从公开曲库查找音乐，或导入自己的 BGM，按完整乐句选择段落、调整结构和结尾。
- 音乐波形、声画同步试听、原声与 BGM 独立控制、候选采用/删除和历史版本保留。
- 对有可编辑来源的音乐做局部修改；保留未修接点与待试听标记。
- 从用户选择的音效目录检索素材，编排、混音并导出 WAV / 配乐视频。

模型权重、模型服务器、付费音乐账号和第三方服务额度不包含在仓库中。这里开源的是工作台与编排引擎；模型接口是否可用取决于你的服务、节点和授权。自动结构评分与文件检查也不能替代实际试听。

演示视频、海报及用户制作素材没有随仓库公开，样例入口默认隐藏。直接上传自己的视频即可使用；开发者取得所需素材的公开授权后，可自行提供对应媒体并启用项目库的 `demoAvailable`。

## 开发运行

需要 Windows x64、Node.js **24 LTS**、npm 和 Git。运行完整单元测试还需要 PATH 中的 Python **3.12**（用于本地合成脚本测试，不连接浏览器）。先安装三个目录各自锁定的依赖：

```powershell
git clone https://github.com/madersasuke/mupu.git
cd mupu
npm.cmd ci
npm.cmd --prefix web ci
npm.cmd --prefix server ci
npm.cmd run build:app
npm.cmd start
```

本地视频分析、音乐渲染与导出还需要 FFmpeg / FFprobe。将它们加入 PATH，或显式指定：

```powershell
$env:VIDEO_AGENT_FFMPEG = 'C:\Tools\ffmpeg\bin\ffmpeg.exe'
$env:VIDEO_AGENT_FFPROBE = 'C:\Tools\ffmpeg\bin\ffprobe.exe'
node .\scripts\mupu-agent.cjs doctor
```

`doctor` 检查依赖，不会提交音乐生成。仅启动界面、测试算法或构建前后端不要求配置付费模型。

## 配置自己的服务

公开版没有公司内网地址、默认共享盘或共享密钥。没有凭据时不会请求模型，没有更新地址时不会请求更新服务。

| 配置 | 作用 |
| --- | --- |
| `MUPU_YUE_ORIGIN` | 兼容的模型服务 origin，默认 `http://127.0.0.1:8189`。请求与重定向锁定该 origin。 |
| `MUPU_YUE_API_KEY` | 模型服务凭据；也可用 `MUPU_YUE_AUTH_FILE` 指向本机配置。 |
| `MUPU_YUE_AUTH_FILE` | 本机 JSON 文件绝对路径，格式为 `{"url":"http://127.0.0.1:8189","api_key":"YOUR_SERVICE_KEY"}`。不要提交该文件。 |
| `MUPU_UPDATE_URL` | 可选的更新源目录 URL；默认未配置。 |
| `MUPU_UPDATE_HEALTH_URL` | 可选的更新服务健康检查地址；默认关闭。 |
| `MUPU_BROWSER_USE_EXE` | 可选 Browser Use CLI 的本机路径，供网页工作流使用。 |
| `VIDEO_AGENT_FFMPEG` / `VIDEO_AGENT_FFPROBE` | 音视频工具绝对路径。 |

环境变量需要在启动进程前设置，`.env.example` 仅为示例，程序不会自动加载它。服务端还支持用户自己的 Gemini / ElevenLabs API 凭据，详见 [server/README.md](server/README.md)。音效库通过软件中的目录选择器配置，不会自动扫描任何共享盘。

更新源可通过应用用户数据目录的 `update-settings.json` 配置，格式为 `{"version":1,"feedUrl":"https://updates.example.com/mupu/"}`；公网地址必须使用 HTTPS。公开源码不携带更新安装包，也不自动向任何更新站发布。

### Suno.cn 官方 Skill

Suno.cn 官方 Skill 没有随本仓库重新分发或改成 MIT。请按 [官方安装说明](https://mcp.suno.cn/mcp/skill/setup.md) 获取，保持官方文件原样。桌面适配器查找：

```text
skills/suno-cn-music/scripts/suno-client.mjs
```

将官方包的五个原始文件保留在 `skills/suno-cn-music/`，完成你自己的授权。相关文件已被 Git 忽略。CLI 也可以复用已安装的用户级官方 Skill；桌面流程使用项目中的官方 helper。网页局部编辑另需本机 Browser Use / 浏览运行时及网站登录。不同平台的登录授权彼此独立。

教程蒸馏技能和个人素材同样没有随仓库发布。`skills/mupu-bgm` 保留本项目自己的执行规则；其提到的外部技能是可选依赖，不影响前后端编译。

## 测试与构建

```powershell
npm.cmd test
npm.cmd --prefix server test
npm.cmd run test:web
npm.cmd run build:app
```

可选 UI 回归：`npm.cmd run test:web:visual`，需要本机 Chrome 或指定 `MUPU_TEST_BROWSER_CHANNEL`。

GitHub Actions 使用 Windows + Node 24 + Python 3.12 运行离线测试与构建，不配置音乐账号，不提交模型生成。

桌面安装包还需要独立准备的 Python / Browser Use 与 Codex CLI 运行时。它们的构建入口是 `scripts/prepare-runtime.cjs` 和 `scripts/prepare-codex.cjs`。Codex CLI 固定为 **0.163.0**，微软 VC 运行库有固定哈希校验；具体参数见 [docs/development.md](docs/development.md)。运行时、Electron 分发包和模型权重不存入 Git。

`npm.cmd run pack:dir` 创建本地开发目录；分发安装包的正式路径继续要求代码签名。旧公司的内网未签名发布脚本、固定共享目标和发布记录没有进入本仓库。

## 代码结构

| 路径 | 内容 |
| --- | --- |
| `web/app` | React 工作台与交互 |
| `web/lib` | 画面分析、提示词、谱面、音频编辑、版本与结构检查 |
| `desktop` | Electron、本机授权、网页/模型服务适配器 |
| `server/src`、`server/site-api` | 本地 API、任务队列、曲库和音效 |
| `scripts/mupu-agent.cjs` | 无界面引擎 CLI |
| `skills/mupu-bgm` | 本项目的对话配乐执行规则 |
| `shared`、`build` | 共享约定与构建脚本 |

参与开发前阅读 [AGENTS.md](AGENTS.md)、[产品规则](docs/confirmed-product-rules.md) 与 [贡献说明](CONTRIBUTING.md)。原始媒体和历史版本应保持独立；默认不启用 WSOLA 分段变速，不能用音量突变代替编曲起伏。

MIT 只覆盖本项目自有代码；音乐、模型、第三方工具与下载素材的使用条件由其各自授权决定。
