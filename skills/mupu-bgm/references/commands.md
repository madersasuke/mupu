# 幕谱可执行入口

所有命令通过 `scripts/mupu.cjs <command> --input <绝对 JSON>`。JSON 路径和输出路径使用绝对路径；新音频/视频拒绝覆盖已有文件。当前项目内状态位于 `references/bgm/mupu`，不读写工作台的 IndexedDB。源码规则与能力仍是实际依据。

## 1. 定位、真实分析与方案

`doctor` 不提交生成；返回引擎版本、Node 编译入口、Electron 与 FFmpeg/ffprobe 实际位置。`locate` 返回源码位置。运行缺依赖时只补实际缺项，不重新安装整套软件。

按[原生视听](native-av.md)看听原片，技术绑定使用以下 `analyze` 输入。
```json
{"video":"D:/project/source.mp4","outputDirectory":"D:/project/references/bgm/analysis-v1","analysisMode":"native-av"}
```
默认 `native-av` 只用 ffprobe 和哈希绑定原视频，目录只生成 `metadata.json`。不跑逐帧运动分析、不生成联系表或合成控制 WAV。`hasAudio` 只代表存在音轨，`semanticAnalysisCompleted:false` 表示此命令不负责创意判断。先按实际视听完成配乐方案。老分析目录带有运动数据时，新创作另存一次轻量绑定，不复用旧运动曲线作为配乐方案。原任务恢复仍用原冻结输入。

仅改版自动匹配才用 `analysisMode:"motion",filmstrip:false` 获取 `revision-features.json`。若无法直接看视频且需要画面证据，可在单独目录用 `analysisMode:"motion",filmstrip:true` 得到 `filmstrip.jpg`；原声另听，注明盲区。该模式的 `sound-source.wav` 来自运动合成，不能当作原声、候选或成品。新配乐编译仍使用原生模式的目录。

`project.json` 使用当前 `web/lib/projects.ts::ProjectData`。基本例子（只示字段，实际值从视频和配乐目标填写）：
```json
{
  "version":1,"id":"稳定的项目 id","name":"项目名","videoName":"source.mp4",
  "duration":60,"width":1920,"height":1080,"sourceKind":"file",
  "style":"epic","musicDirection":"cinematic-epic","generationRoute":"structure-original",
  "musicWorkflow":"model-generation","scoringMode":"standard","analysisKind":"codex",
  "brief":"基于实际画面写完整配乐思路；包括各段可听到的音乐变化。",
  "summary":"观察和不确定项","styleNote":"用户明确的风格意见",
  "bpm":96,"intensity":65,"fadeIn":0.3,"fadeOut":1.5,"musicVolume":75,"originalVolume":100,
  "cues":[{"id":"A01","start":0,"end":60,"label":"段落","emotion":"庄严紧张","energy":60,"description":"此段音乐角色和变化，不能只写画面物体。"}],
  "hitPoints":[]
}
```
绑定提供时长、分辨率、SHA。`cues` 连续覆盖真实时长，每段明确 `emotion` 和目标演奏强度 `energy`（0–100）。`hitPoints` 只写剧情需要的音乐落点，允许为空。细分风格、配器和禁用项使用 `musicProfile`，其 `baseStyle/directionId` 必须匹配 `style/musicDirection`；合法方向见当前 `web/lib/music-styles.ts`。不要因六个基础枚举只写六种粗略风格。

复杂叙事：`scoringMode=narrative`；每个 cue 的 `narrative` 包含实际 `mood/tension/transition/arrangement:{style,lead,groove,articulation}`。合法枚举查当前 `narrative-arrangement.ts`。`narrativeAnalysis` 绑定真实 `videoSha256`、实际看过的 `frameTimes`（按当前校验取 4–32 个严格递增的真实画面时间，优先用原生视听返回的时间戳）、confidence 和 uncertainty。证据不够就局部补看，不照抄分析文件的空数组或虚构时间。

后续 `process` 使用本次 `compile` 冻结的 `project`。新项目标记 `dynamicsSource:"cue-plan-v1"`。为兼容既有接口，`musicPlan.motionGuide` 携带按各段目标演奏强度展开的数列，`sourceSha256` 绑定视频版本与配乐方案。它不代表实测运动或声音。提示词、比较和适配直接用乐段与指定重音，无需另做运动测量。历史录入的声音源码校验只用于原任务。

## 2. 编译原生请求，不提交

新配乐使用 `structure-original` / `mode:"text"`。Suno 设为 `sunoOptions:{"custom_mode":false}`，把配器、各段转折和收束写入完整 `prompt`，并开启纯音乐。

```json
{"projectDirectory":"D:/project","analysisDirectory":"D:/project/references/bgm/analysis-v1","project":"D:/project/project.json","provider":"stable-audio3","output":"D:/project/references/bgm/request-v1.json"}
```
provider：`suno | yue2 | ace-step15xl | stable-audio3 | minimax-music3`。可选 `requestId/seed/feedback/endingRetry`；复用原请求时不要重新编译或换 UUID。

Suno 新任务编译为 `transport:suno-cn-music`。回读 `suno.body.prompt`、`custom_mode:false` 和 `instrumental:true`。文生音乐描述上限为 2000 字符。超限时先精炼完整英文配器与时间轴，再冻结最终提交版本。片长留在方案中，取回音频后由幕谱适配。

`compile` 使用当前模型编译器，冻结完整字段、真实输入路径和 SHA。Suno 与公司模型的生成条件来自原片视听后写出的音乐描述、乐段结构和目标演奏强度。

Suno 第一次不带 `composition` 会返回 context、schema、英文写作规则，没有写请求或提交。当前 Codex 依据这些返回值写 `composition` 对象：
`style, harmonyRhythm, instrumentRoles:[{instrument,name,performance}], sections:[{start,end,music}], ending, exclusions`。
内部 instrument 必须逐个保留 context 中标识；可听描述用英文，每个 cue 一段、精确沿用计划起止。再带该对象 `compile`，得到最终完整英文。无应用自设字数截断。

按[配乐路线](suno-routes.md)选择。单曲分段变速时，`project.bpm` 用开篇或基准速度，`harmonyRhythm` 写主题和跨段连接。每段 `composition.sections[].music` 以英文数字速度开头，例 `66 BPM. Hold the motif on legato strings.`、`104 BPM. Ease into a walking rhythm after the pickup.`、`68 BPM. Release the drums and broaden the cadence.`。有过门就写明从哪一拍开始过渡和目标何时到达。检查实际 `suno.body.prompt`，逐段保留速度与时间，不能再有冲突的全局固定速度。仅需半拍感时写节奏型，不谎报实际变速。

## 3. 唯一提交、恢复、候选

`submit`：
```json
{"projectDirectory":"D:/project","requestFile":"D:/project/references/bgm/request-v1.json","downloadDirectory":"D:/project/references/bgm/mupu/candidates/request-v1"}
```
进程等待模型状态，进度写 stderr。工具返回运行 session 时继续等同一进程；不要再执行一次 submit。默认取回全部原始候选，不等同采用。`.audio` 文件保留服务器实际编码，FFmpeg 按字节探测；用 `process:convert` 转成 WAV 供交付。

新 Suno 整曲生成通过原版 `suno-cn-music/scripts/suno-client.mjs` 提交与查询：首次 `submit` 只创建一次，结果可能在排队或处理中，后续用同一请求执行 `recover` 查询原 serial_no，返回所有成功候选的真实 `play_url`；传入 `downloadDirectory` 时会自动将完成的候选音轨流式下载到本地并保存 `file`、`sha256`、`bytes` 字段，随后即可直接运行 `process:fit` 或 `process:convert`，不要为下载重新生成。

安装授权后，可用 `suno` 命令，输入 args 数组 `auth,verify` 核验，再以 args 数组 `account` 查询账户；也支持 `version` 和 `purchase,status`。它们只调用官方 helper，不读取凭据。需要首次授权时按原 Skill 的链接展示和重新核验规则执行。

`recover` 使用同样 requestFile，或同一 projectDirectory 内的 `jobId`。`wait:false` 只看当前状态，退出不表示远程取消。未知/断网保留原请求、日志和回执，不改种子或模型规避未知状态。

同一项目的后台管理器串行持锁；锁持有进程还在时等原进程。不要启动另一个管理器抢写同一 jobs 目录。苏诺 Skill 回执存 `references/bgm/mupu/suno-skill/`，授权由原 helper 管理；公司模型读取现有 Windows 配置。凭据不写入工程或 Skill。旧网页任务仍用原 jobId 恢复，新 Suno 任务不启动内置浏览器。

## 4. 剪辑、局部与已有 BGM

`process` 公共字段：`operation, source, output`；需要画面时加 `project`（对象或完整方案绝对文件路径）。结果保存音频和 `<output>.json`，原文件保留。

| operation | 追加输入 | 输出意义 |
| --- | --- | --- |
| `convert` | 可选 `pcm16:true` | 解码后存 WAV，不改变时长；不等于修复音乐 |
| `compare-candidates` | 完整 project, candidates:[绝对路径…], output:报告路径；不需要 source | 比较实际原曲的逐段反差、转折、提前衰减与片长；selectedCandidateIndex:null 时不自动采用，按 nextAction 修复或重生 |
| `fit` | 完整 project | 当前结构原创的乐句剪辑/起伏适配，并自动返回 `climaxAlignment` 高潮契合度报告；无法保留完整乐句和尾音时返回 accepted:false，不假硬切 |
| `library-edit` | 完整 project | 真实原曲的节拍、能量、重复乐句和首尾编排，并自动返回 `climaxAlignment` 高潮契合度报告 |
| `climax-check` | 完整 project | 独立检测任意音轨的高潮位置/能量是否契合画面高潮，若错位则在 `climaxAlignment.recommendation` 中返回 `10–60s` 推荐选区、器乐标签与英文风格 |
| `section-conform` | 完整 project, 可选 `bpm,style,stylePrompt,fadeSeconds,fillMode` | 仅在真实节拍/和声接点兼容且后续可修复、试听时显式使用。多段错位的整曲重出建议不能越过用户明确选择的方法 A/保留原曲。将歌曲高潮/铺垫剪到画面对应位置，多余按拍点裁剪；引擎可输出等拍相位旋律（`beat-phase-melody`）或静音占位及 `repairRanges`/`sunoInfillPlan`，但占位不能当成品，方法 A 不用其凑长 |
| `suno-infill-fit` | candidates,start,end,project?,targetKind?,fadeSeconds? | 方法 A 先“获取整首歌”，验证原生整合结果与底稿的入口/出口真实对应；仅两端可靠且原速兼容的修复片段可合入选区，区外保留底稿及锁点。不能按同秒盲切；漂移或对应不可靠则拒收，不拉伸、不挪末击。非锁点整曲路线才整条比较、转换导出原生整曲。默认不使用 WSOLA；兼容融合时选区外 PCM 不变，不代表听审通过 |
| `region` | replacement,start,end,fadeSeconds? | 仅替换选区；完整新演奏输入加 replacementIsWholeSong:true，先用现有 `fitRegionRendition` 取适配选段 |
| `audio-picture-map` | 完整 project | 将上传 BGM 安排到画面；有缺口时输出为 draftOnly，不直接交付 |
| `revision` | oldFeatures,newFeatures,bpm | 对比新旧真实帧特征后重排原曲，给出 map 和 repairRanges |
| `finalize-revision` | replacement,reconformReport | 只采用修复掩码内 PCM，保留其他采样 |

`process:audio-picture-map/revision` 另可给 `uploadOutput`，生成模型参考专用 PCM16 WAV；默认主输出为浮点 WAV，避免不必要的量化改变。修复报告、map、身份和范围保存下来，不能把带空缺的 draft 当成最终音乐。

### 剪后底稿上传与编号核对

先按[底稿选择](suno-routes.md#剪后修缝)判断。整段来自连续原曲，直接用原曲文件和编号，跳过上传。只在需要真实拼接上下文且已获授权时，用原版 `suno-cn-music` helper，先 `auth verify` 和 `account`。检查既有上传哈希和回执，未知只查原任务。按该版 helper 的 `references/api.md` 核对格式及限制。当前 `upload-reference` 的 `cover` 上传接受有效 MP3，10–480 秒，最大 50 MiB。保留无损底稿，使用其等长高质量 MP3 副本。

```text
node <suno-client.mjs> upload-reference "<剪后纯音乐.mp3>" cover "<唯一底稿版本名>"
node <suno-client.mjs> request GET "/mcp/api/upload/<上传编号>?wait=45"
```

这里只用 `cover` 这个上传类别取得可寻址的音频，**不提交 Cover 生成，不调用生成整曲的 POST**。记录 WAV、MP3 的 SHA-256 和上传返回的 `serial_nos`，全程用字符串保存长编号。确认成功、时长与内容相符后，把上传源的 `serial_no` 填到 `continueSerialNo`，对应无损底稿填 `baseAudio`。核对网页局部调整可用、源和选区匹配，再在授权内局部提交。工具上传返回的 `path`、后续 Cover 候选编号和旧原曲编号均不能代替上传编号。不可用时回到本地，不改作整曲生成。

### Suno 高潮对齐与局部调整（`suno-infill`）

先遵循用户的方法选择，再读取 `climaxAlignment.repairStrategy`；该字段只是诊断建议。方法 A/保留原曲时先锁结尾、剪辑对位，接点不自然或实际声画仍错拍时做局部修复；多段错位、局部页面不可用或原任务明确失败都不能自动越过 A 重生整曲或切换 B。保留底稿、失败结果与原因。没有原曲保留要求且整曲路线已获授权时，才优化英文提示词整曲重出；unknown 先恢复原任务，禁止重提。默认 `allowRetime:false`，不使用 WSOLA。

实际声画验收确认仍有错拍即可触发 `suno-infill`，不要求 `climaxAlignment.needsLocalAdjustment` 为 true。`process:fit` 和 `process:climax-check` 只辅助定位。先核对真实来源、可编辑性、选区长度、授权与旧回执。按[验收后局部修正](native-av.md#验收后局部修正)将画面落点换算到源曲时间，选区遵循平台实际范围（当前 10–60 秒），远处问题独立处理。
当画面轴与母曲轴不同，`project.hitPoints` 仍为画面秒。另在局部编译输入顶层传 `sourceHitPoints`，只列本次选区对应的母曲绝对秒，如 `[51]`。`startSeconds/endSeconds` 同属母曲，`bpm` 填选区实测速度。画面秒、源曲秒、选区内偏移三者分别核对。同轴可省略 `sourceHitPoints`。

1. 先离线 `compile` 核对 `bindings.infillPlan`。拍点归整可能改变起点，`hitPointsInWindow` 为相对秒数。用实际起点加相对秒数回算源曲落点，再用剪辑映射核对画面。仅填 `instruction` 可能默认生成爆发高潮和独奏。节奏微调须根据实际乐句显式填写 `prompt` 和 `infillLyrics`，保留原配器、力度、速度、动机和衔接。先检查 `fields.prompt`、`fields.infillLyrics` 及目标时间，若不一致则另存未提交的修正版，只提交核准的一份。下例假设为柔和弦乐，归整后选区起点为 11.9 秒，目标在源曲 18.0 秒。
```json
{
  "projectDirectory":"D:/project",
  "analysisDirectory":"D:/project/references/bgm/analysis-v1",
  "project":"D:/project/project.json",
  "provider":"suno",
  "operation":"suno-infill",
  "baseAudio":"D:/project/references/bgm/original-v1.wav",
  "continueSerialNo":"该原曲对应的Suno编号字符串",
  "sourceHitPoints":[18.0],
  "startSeconds":12.0,
  "endSeconds":24.0,
  "instruction":"原曲 18.4 秒的重拍偏晚，将起势收紧，让重拍落在原曲 18.0 秒。保持原主题、速度与配器，前后乐句自然接回，保持纯器乐。",
  "prompt":"Instrumental only. Keep the existing soft string ensemble, tempo, motif and dynamics. Tighten the pickup so the existing accent lands at +6.1s from this section start, 0.4s earlier. Return smoothly to the original phrase without a new build, solo or extra hit.",
  "infillLyrics":"[Instrumental Break: Soft String Ensemble]",
  "output":"D:/project/references/bgm/suno-infill-v1.request.json"
}
```
2. 调用 `submit`（传入上述 `requestFile`），单次执行 `#/edit/<serial_no>?type=gen_infill` 局部调整。若结果为 `replace-section` / `gen_infill`“局部片段”，逐张执行原生“获取整首歌”，保存单次动作意图与原片段 → 整曲回执。只有 `concat` / `concat_infilling` 的 `continue_original_serial_no` 指向本条片段才采用；回执未知只查原任务，不能再点。
3. 保留并比较原生整合结果，核对完整转折、长度和首尾。方法 A 先独立验证入口与出口对应的底稿乐句/拍点，不能把原生整曲直接覆盖已锁定底稿，也不能按同秒盲切。未锁点的整曲路线才整条 `process:convert` 输出 WAV 并 `export`；平台可能改变局部长度，不拉伸、重复乐句或硬补音凑长。
4. 方法 A 仅在双端对应可靠、修复区可按原速合入并保持所有锁点时，才将兼容片段交给 `process:suno-infill-fit` 合入选区，区外保留底稿。时轴改变且无法同时吻合两端、或对应不可靠时拒收并保留失败，不硬裁、不拉伸、不挪末击或其他锁点；原生整合不可用也不冒称已完成。只有本地兼容融合可承诺选区外 PCM 不变；平台整曲重编码不能冒称逐采样相同。合入后复核全部接点与锁点，结构检测不代表实际听审或无缝。

### YuE2 局部改谱

先 GET `/api/music/jobs/<原 id>/score` 取得实际来源；没有真实谱则不走改谱。
POST `/api/music/region-plan`，body：
`scoreAbc,sourceAbcSha256,stylePrompt,instruction,startSeconds,endSeconds,audioDurationSeconds,baseAudioSha256`。
保存返回 JSON。`compile` 添加 `operation:region,provider:yue2,regionPlan:<JSON>,regionSource:{abcSha256,seed},baseAudio,baseRevisionId,instruction`；然后 submit，拿回完整演奏后 `process:region`。最终边界听审，原版本保留。

### 新视频/上传原曲的 ACE 修复

实际重排后，用当前 `web/lib/video-revision.ts::VideoRevisionMeta/VideoRevisionData` 组织已核对的身份和 report/map，写进 project.videoRevision 与单独 revisionData 文件。旧视频改版有 oldVideoSha256；上传曲子的 map/report/meta 使用 sourceKind=uploaded-bgm。

`compile` 添加 `operation:revision,provider:ace-step15xl,baseAudio,revisionData:<JSON>,draftFile:<真实 PCM16 参考>`。它调用现有 `makeVideoRevisionRequest`，按真实 repairRanges 补写，最后 `finalize-revision`；不能跳过最后的保留区域检查或把整曲重生成当成局部修改。

## 5. 曲库与音效 API

`api` 输入公共 `projectDirectory,route,method?,body?,output?`。默认 GET；JSON POST 使用 method=POST。二进制响应必须给 output。API 在本次 CLI 内临时启动，不要求用户启动软件或长期服务器。

- POST `/api/music/library/search`：`{query,style?,duration?,sources?,limit?,offset?,cursor?}`。内置当前实际来源：Incompetech、Scott Buckley、ccMixter、Audionautix、Soundimage。更多网站用现有浏览器和下载流程查找，不编造已接入的 API。
- POST `/api/music/library/audio`：`{id,source}` + output；返回 track/license 与文件哈希，原样登记来源和署名要求。
- GET `/api/music/capabilities`：当前能力信息，不算实际模型生成测试。
- GET `/api/sound-effects/library`、POST `/api/sound-effects/library/scan`、POST `/api/sound-effects/search`：`{eventId?,query?,context?,exclude?,limit?}`；GET `/api/sound-effects/assets/<id>` + output。
- 音效根目录默认未配置，请选择 `用户选择的音效目录`；可选 soundRoot；不把整个公盘复制进项目。
- 可用现有 `/api/sound-effects/plan`、`/api/music/reference`、`/api/music/region-plan`。这些规划 API 可能使用现有登录的 Codex CLI；当前主会话可直接完成创意理解时不要再嵌套调用重复分析。

`process:sfx`：`duration,mix:{layers:{environment,action,human,atmosphere,rhythm},muted:[],effects,original,bgm},cues:[{file,asset,cue}],output`；各音量为 0..100，层可至150。cue 与 asset 使用当前 sound-effects.ts 类型，必须来自真实事件和素材。可选 onlyLayer 导出分轨、music 混入已有 BGM；报告给出真正测量的落位和缺素材项。音效不是所有事件都同时五层堆满。

## 6. 版本和最终导出

`history`：`projectDirectory,action:list|add|adopt|delete|restore`。add 带 file/route/provider；采用和删除带 id。删除是软删除，保留原文件和远程回执，可恢复。

`export`：`projectDirectory,video,audio,output,musicVolume?,originalVolume?`，音量 0..2，默认0.75和1。保留原声时会一起保留已混入的旧 BGM；不要声称做了音源分离。音频需先适配到片长误差小于2秒。

输出 MP4 复制原画面流，做整文件解码和画面流内容哈希检查；报告记录 SHA、音量、时长以及 listeningVerified:false。导出新混音不改变独立 BGM 原文件。需要 MP3/Opus 预览时用当前 FFmpeg 转码现有成品，不重新生成音乐。

导出后分别读入独立 WAV 和该版 MP4 实际看听，按[原生视听](native-av.md)记录覆盖与判断，不回写引擎的布尔值。使用项目主流程分别登记审看及用户采用。飞书交付核对本人会话和真实发送回执，不能仅有本机文件就报告已发。
