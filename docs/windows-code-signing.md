# Windows 正式代码签名与公司内分发

核对日期：2026-10-21。适用版本：本仓库锁定的 electron-builder **26.15.3**。

## 当前状态

正式签名构建、证书预检和发布拦截已接入；**可用的公司代码签名证书仍未配置**，目前没有正式签名成品。内网更新站点仍为 `1.7.1`；本地 `1.7.2` 是修复安装位置的未签名候选，尚未发布内网。不要把它标为“正式已签名”。

签名需要公司持有或获准使用的代码签名证书及相应签名权限；只有代码配置、软件名称或公司账号，不能建立受信任的发布者身份。

签名解决发布者身份和文件完整性。**即使使用受信任的 OV / EV 证书，也不能保证新安装包首次下载立即没有 SmartScreen 提示；EV 不再自动获得豁免。** 自签证书不会自行获得 Windows 公共信任。[微软 SmartScreen 说明](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

## 请 IT 提供的最低必要材料

以下任选一条实际存在的路线。秘密通过公司认可的凭据通道交接，不写进源码、群聊或发布包。

| 路线 | 提供给构建人员的内容 | 私钥管理 |
| --- | --- | --- |
| 已有公司 Windows 代码签名证书 | 证书发布者完整名称、指纹、有效期、颁发链、获准使用的构建账号 | 优先在签名机的证书存储区和 HSM / Token 中保持不可导出 |
| 公司云签名服务 | 服务类型、官方签名客户端或调用方式、证书标识、获准使用的身份与权限、时间戳地址 | 私钥留在签名服务；构建端只持有受限的调用权限 |
| 公司内部 PKI | 含 Code Signing 用途的证书、公有链、构建机签名权限、目标设备信任部署方案 | 由公司 CA 管理签发、撤销和续期；客户端只接收公开证书 |
| 新申请公共 CA 证书 | 公司法定主体、申请人授权及 CA 要求的核验材料，由公司采购确认方案 | 按 CA 规则使用合规硬件或云签名服务 |

证书应具有代码签名用途（Code Signing，OID `1.3.6.1.5.5.7.3.3`）。网站 HTTPS 证书不能替代代码签名证书。公开信任代码签名证书的私钥保护要求适用于普通 OV 和 EV；不能把新购证书默认理解成可随意导出的 PFX 文件。[CA/Browser Forum 代码签名基线要求](https://cabforum.org/working-groups/code-signing/requirements/)

### Microsoft Artifact Signing 的地区前提

Artifact Signing 是原 Azure Trusted Signing。目前 Public Trust 的组织身份核验支持列表**不包括中国大陆**。不能仅改选 Azure 资源区域来满足主体资格。Private Trust 不受该主体地区列表限制，但不获得所有 Windows 电脑的公共信任，仍需要公司管理目标设备的信任。

如公司已有符合资格且经授权的主体，IT 需准备付费 Azure 订阅、Entra 身份、已通过的身份验证、签名账户、证书配置文件及限定的签名角色；构建端需要其 endpoint、account、profile、精确发布者名称。不要为了完成本次签名创建虚假主体或擅自开通付费服务。[微软前提与支持地区](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) · [订阅与身份 FAQ](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)

## 公司内部信任部署

仅在公司自己的受管电脑使用时，已有企业 CA 可以成为可行路线。IT 应通过 GPO / MDM 分发经过核验的根与中间 CA 公共证书，并依据现有终端策略管理发布者信任及应用放行。客户端不接收私钥，也不由幕谱安装器自行把新根证书加入系统信任。[微软 GPO 证书分发](https://learn.microsoft.com/windows-server/identity/ad-cs/distribute-certificates-group-policy/)

证书链信任、SmartScreen 云声誉、App Control / AppLocker 是不同检查；导入企业根证书不等于承诺关闭 SmartScreen。IT 应在一台具有同事实际终端策略的试点电脑上，从内网下载并验收首次安装和更新。

如果公司使用 App Control，应把安装包、主程序及实际运行的随附组件纳入审查，制定适当的发布者 / 文件发布者或其他受控规则。规则范围应覆盖后续合法版本。不要仅凭一个不变路径允许用户可写目录中的所有程序。[微软应用控制规则](https://learn.microsoft.com/windows/security/threat-protection/windows-defender-application-control/select-types-of-rules-to-create)

**保留应用内“检查更新”的前提：** 不能只依赖首次安装时的 Managed Installer 来源标记。应用自行更新写入的新文件不会自动得到该标记。IT 应用额外规则授权后续版本，或改由公司的 Managed Installer 安装每次更新。[微软 Managed Installer 限制](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/app-control-for-business/design/configure-authorized-apps-deployed-with-a-managed-installer)

## 本仓库已经接入的签名入口

### 1. 建立正式发布者策略

由 IT 核定真实证书后，以 `build/signing-policy.example.json` 为模板创建 `build/signing-policy.json`：

```json
{
  "version": 1,
  "publisherName": "<证书发布者的精确 CN>",
  "certificateSha256": "<可选：证书 DER 的 64 位 SHA256>"
}
```

`publisherName` 必须等于 Windows 读取该证书的 SimpleName（常见为 CN），不填写自行取的产品名或整个 Subject。未固定具体证书时，删除可选的 `certificateSha256` 字段；保留时必须填真实的 64 位十六进制值。该 SHA256 是证书指纹，不是安装包 SHA256。策略文件不含私钥或密码。

### 2. 选择一个可用证书来源

**证书存储区 / HSM / Token：** 让签名账号能访问实际私钥，安装公司认可的硬件驱动，并通过构建环境设置 `MUPU_SIGN_CERT_SHA1` 为证书的 40 位 SHA1 指纹。SHA1 在这里仅用于选择证书，实际文件签名使用 SHA256。

**已有获准使用的 PFX / P12：** 设置 `MUPU_SIGN_PFX_FILE` 为文件的本机绝对路径，设置 `MUPU_SIGN_PFX_PASSWORD` 为真实密码。密码从安全凭据通道注入环境，不能在命令行或文档中写出；允许显式空密码。当前 builder 会修剪密码首尾空白，因此脚本拒绝含这种空白的密码，不会默默修改密码。新购公共 CA 证书是否支持 PFX 方式，先由 CA 和 IT 确认。

两个来源**只能选一个**，不要同时设置。时间戳可用 `MUPU_SIGN_TIMESTAMP_URL` 指向公司批准的 RFC 3161 HTTP(S) 服务；未设置时使用 `http://timestamp.digicert.com`。正式构建需要联网验证证书链及时间戳，不能启用 `ELECTRON_BUILDER_OFFLINE=true`。

仓库会生成适配 **electron-builder 26.15.3** 的 `win.signtoolOptions`、`forceCodeSigning: true` 和 SHA256 签名设置。维护者无需直接改 builder 配置，也不要照搬最新主站的 `win.sign` 格式。[electron-builder v26 Windows 签名文档](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)

### 3. 预检、构建和发布

构建机已准备公司服务凭据、完整运行时及内网发布共享权限后，在项目根目录执行：

```powershell
npm run signing:check
npm run release:team -- --version 1.7.3
```

`signing:check` 检查私钥、代码签名用途、有效期、可信证书链、发布者策略和时间戳服务。**预检通过不等于已经生成签名成品。** `release:team` 会在修改版本号前再次预检，构建并签名完整安装包，再进入正式发布检查。

正式打包与发布检查要求可信 Authenticode、匹配的发布者 / 可选固定证书和可信时间戳。缺少证书、无效签名或无时间戳时拒绝正式发行，不再把未签名的 Setup / Portable 当作同事更新包。`dir` 是明确的本地未签名开发路径，不能据此发布安装包。

如需单独检查已有安装包：

```powershell
npm run signing:verify -- 'C:\release\Mupu-Setup-1.7.3-x64.exe'
```

**Azure / Artifact Signing 当前未激活。** builder 的该路线可能自动安装 PowerShell 模块；仓库现在显式阻止未配置的 Azure 路线，等待 IT 完成主体资格、账户和签名权限，并授权所需工具接入后再实施。现阶段不要把它描述为已支持或可直接发布。

## 正式发布验收

1. 用可用证书重建完整应用和 NSIS 安装包，确保主程序、安装 / 卸载流程参与签名。不要只给旧安装器外层加签后宣称全部完成。
2. 使用高于当前源码的版本（当前 `1.7.2` 候选之后为 `1.7.3`）。内网已发布版仍为 `1.7.1`；同版本内容不得替换，签名也会改变文件哈希。
3. 验证最终安装包、解包主程序与相关组件的 Authenticode、发布者、证书链和时间戳。正式公共信任发行应在正常信任环境中得到 `Valid`。内部 PKI 的验收机应先通过 IT 的受管方式部署所需信任。
4. 检查更新配置里的发布者与实际证书一致，继续开启更新签名校验。证书轮换前先设计旧版本到新发布者的迁移。
5. 在签名完成后重新计算 SHA512 / SHA256、构建更新清单，再使用仓库的发布流程将安装包先传完、最后替换 `latest.yml`。
6. 在同事策略的试点机验收：浏览器下载、首次安装、打开、生成流程、检查更新、重启安装、工程保留。单独记录实际 SmartScreen 结果，不从 `Valid` 推断已无提示。

只读检查示例：

```powershell
$signature = Get-AuthenticodeSignature -LiteralPath 'C:\release\Mupu-Setup-<new-version>-x64.exe'
$signature | Select-Object Status, StatusMessage
$signature.SignerCertificate | Select-Object Subject, Thumbprint, NotBefore, NotAfter
$signature.TimeStamperCertificate | Select-Object Subject, NotAfter
```

签名验收证据应记录最终文件名、版本、SHA256、证书指纹、发布者、时间戳与试点结果。私钥和凭据不随证据发布。
