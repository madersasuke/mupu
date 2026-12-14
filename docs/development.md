# 开发与可选运行时

基础界面、API 构建与算法测试只需要 README 中的三套 npm 依赖。Windows 桌面分发额外需要以下工具，仓库不附带它们的二进制或账号配置。

## Python / Browser Use

`scripts/prepare-runtime.cjs` 构建可重定位的 Python 3.12 运行时，使用：

- `MUPU_BUILD_PYTHON_ROOT`：包含 python312.dll 的 Python 3.12 安装根目录。
- `MUPU_BUILD_BROWSER_USE_SITE`：含 browser_use、browser_harness、cdp_use、pydantic、websockets、psutil 的 site-packages 目录。

```powershell
node .\scripts\prepare-runtime.cjs
node .\scripts\prepare-runtime.cjs --verify
```

现有入口检查依赖、隔离导入和文件哈希，产物为 `build/runtime/`。项目没有完整 Python 锁文件；更换依赖版本后需要实际验证网页流程，不能只看编译通过。

开发时也可以设置 `MUPU_BROWSER_USE_EXE` 使用自己的已安装 CLI，不必先构建便携 Python。

## Codex CLI

`scripts/prepare-codex.cjs` 只接受官方 `@openai/codex@0.163.0` 与 Windows x64 原生包，保留官方许可证。环境变量：

- `MUPU_BUILD_CODEX_PACKAGE`：官方 npm 包根目录。
- `MUPU_BUILD_VC_RUNTIME_ROOT`：固定 Microsoft VC Runtime 14.51.36247.0 的两个重分发 DLL 所在目录。精确 SHA256 见准备脚本；不要以关闭检查解决版本不匹配。

```powershell
npm.cmd install --prefix .\.private\codex-build --no-save --package-lock=false @openai/codex@0.163.0
$env:MUPU_BUILD_CODEX_PACKAGE = (Join-Path $PWD '.private\codex-build\node_modules\@openai\codex')
# 设置 MUPU_BUILD_VC_RUNTIME_ROOT 指向已获得的匹配运行库目录
node .\scripts\prepare-codex.cjs
```

Codex 用户登录与 CLI 二进制分开。不能把 auth.json、个人配置或 Windows 凭据随安装包分发。

## 构建、更新与签名

```powershell
npm.cmd run build:app
npm.cmd run pack:dir
```

`pack:dir` 生成本地开发目录。正式 NSIS / portable 分发仍使用现有签名预检、文件哈希和发布校验，发布者自行配置签名策略及目标地址。公开构建入口拒绝公司 bootstrap 环境变量；不存在默认的公司更新站。

`scripts/publish-update.cjs` 的目标必须显式指定。不要复用他人的更新地址、版本回执或证书。模型服务和音乐账号不由构建流程提供。
