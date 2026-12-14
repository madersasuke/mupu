"""Browser Use CLI job for Suno.cn music creation.

This file is fed to browser-use on stdin. Browser Use injects its browser
helpers into the execution globals; this script deliberately uses the logged-in
website, not a Suno API or a second browser profile.
"""

import base64
import hashlib
import json
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit


SITE_URL = "https://www.suno.cn/home/#/create?model=suno"
APP_TIMEOUT = 45
RESULT_TIMEOUT = 12 * 60
DOWNLOAD_TIMEOUT = 120
POLL_SECONDS = 2
INFILL_FRAGMENT_TYPES = ("replace-section", "gen_infill")
INFILL_WHOLE_TYPES = ("concat", "concat_infilling")


def atomic_json(path, value):
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


job_path = Path(os.environ["MUPU_SUNO_JOB"]).resolve()
job = read_json(job_path)
if not isinstance(job, dict):
    raise RuntimeError("Suno job JSON is missing or invalid")
job_id = str(job.get("id") or "")
work_dir = Path(job.get("workDir") or "").resolve()
if not job_id or not work_dir.is_dir() or job_path.parent != work_dir:
    raise RuntimeError("Suno job identity or work directory is invalid")
progress_path = work_dir / "progress.json"
result_path = work_dir / "result.json"
ack_path = work_dir / "attempt-ack.json"
dry_run = os.environ.get("MUPU_SUNO_DRY_RUN") == "1"
old_progress = read_json(progress_path)
if not isinstance(old_progress, dict) or old_progress.get("id") != job_id:
    old_progress = {}
state = dict(old_progress)
state.update({"id": job_id, "attempted": bool(old_progress.get("attempted"))})


def report(stage, message, progress=None, status=None, receipt=None, **extra):
    state["stage"] = stage
    state["message"] = message
    state["updatedAt"] = datetime.now(timezone.utc).isoformat()
    if progress is not None:
        state["progress"] = progress
    if status is not None:
        state["status"] = status
    if receipt is not None:
        state["receipt"] = receipt
    state.update(extra)
    atomic_json(progress_path, state)
    print(stage + ": " + message, flush=True)


def fail(message):
    rejected = state.get("confirmedValidationRejection") is True
    status = "unknown" if state.get("attempted") and not rejected else "failed"
    report("validation_rejected" if rejected else "needs_review" if state.get("attempted") else "failed", message, status=status)
    raise RuntimeError(message)


def valid_creation_fee(label):
    # The site may render the credit unit as an icon, omitting “积分” from
    # textContent. Match the complete price, retaining the two-song/10 limit.
    compact = re.sub(r"\s+", "", label or "")
    return re.fullmatch(r"创作[（(]2首/10(?:积分)?[）)]", compact) is not None


if result_path.exists():
    existing_result = read_json(result_path)
    if isinstance(existing_result, dict) and Path(existing_result.get("path") or "").is_file():
        report("complete", "已有可用的 Suno 音轨文件。", progress=100, status="complete")
        raise SystemExit(0)
if state["attempted"]:
    fail("此任务已经记录过一次提交尝试；请先在原 Suno 网页核对，不自动再次点击。")

prompt_path_value = job.get("promptPath")
prompt_path = Path(prompt_path_value).resolve() if prompt_path_value else None
prompt = job.get("prompt")
if prompt_path:
    if not prompt_path.is_file():
        fail("配乐提示词文件不存在。")
    saved_prompt = prompt_path.read_text(encoding="utf-8-sig")
    if prompt is not None and saved_prompt != prompt:
        fail("任务中的提示词与已保存文件不一致。")
    prompt = saved_prompt
if not isinstance(prompt, str) or not prompt.strip():
    fail("配乐提示词为空。")
prompt_hash = hashlib.sha256(prompt.encode("utf-8")).hexdigest()

reference_path_value = job.get("referencePath")
reference_mode = job.get("referenceMode")
structure_mode = job.get("mode") == "text"
infill_mode = job.get("mode") == "infill"
infill_serial_no = str(job.get("continueSerialNo") or "").strip()
infill_source_title = str(job.get("sourceTitle") or job.get("projectName") or "").strip()
infill_start = float(job.get("startSeconds") or 0) if infill_mode else 0.0
infill_end = float(job.get("endSeconds") or 0) if infill_mode else 0.0
infill_lyrics = str(job.get("infillLyrics") or "").strip() if infill_mode else ""
if structure_mode:
    music_plan = job.get("musicPlan")
    if (not isinstance(music_plan, str) or not music_plan.strip()
            or hashlib.sha256(music_plan.encode("utf-8")).hexdigest() != job.get("planSha256")
            or not re.fullmatch(r"[a-f0-9]{64}", job.get("scoreSha256") or "")
            or any(key in job for key in ("referencePath", "draftSongPath", "draftSha256", "scoreAbc", "abcSha256"))):
        fail("画面结构方案校验失败，或混入了预演/参考音频；未提交生成。")
if infill_mode:
    if (not re.fullmatch(r"[a-f0-9]{64}", job.get("baseAudioSha256") or "")
            or not re.fullmatch(r"[a-f0-9]{64}", job.get("scoreSha256") or "")
            or infill_start < 0 or infill_end - infill_start < 10 or infill_end - infill_start > 60
            or not infill_lyrics
            or (not infill_serial_no and not infill_source_title)
            or any(key in job for key in ("referencePath", "draftSongPath", "draftSha256", "scoreAbc", "abcSha256"))):
        fail("苏诺局部调整参数校验失败，或混入了预演/参考音频；未提交生成。")
if reference_path_value:
    reference_path = Path(reference_path_value).resolve()
    if not reference_path.is_file():
        fail("本地声音参考文件不存在。")
    if reference_mode != "local-guidance":
        fail("Suno.cn 没有新曲通用音频参考入口；须明确选择 local-guidance，禁止把参考音频作为翻唱或扩展素材上传。")
elif reference_mode not in (None, "local-guidance"):
    fail("不支持的声音参考模式。")

report(
    "connecting",
    "使用已登录的 Suno.cn 网页，对选定时间段执行纯器乐局部调整。" if infill_mode
    else ("使用已登录的 Suno.cn 网页，直接按画面结构生成纯音乐。" if structure_mode else "使用已登录的 Suno.cn 网页；本地声音参考只用于提示词设计，不上传到已有歌曲处理模式。"),
    progress=5,
    status="preparing",
    promptSha256=prompt_hash,
    referenceMode="local-guidance" if reference_path_value else None,
)


def eval_js(expression):
    if '_mupu_wait_for_auth' in globals():
        _mupu_wait_for_auth()
    return js(expression)


def wait_until(predicate, seconds, message):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.35)
    raise RuntimeError(message)


def focus_browser(enabled):
    cdp("Emulation.setFocusEmulationEnabled", enabled=enabled)


def node_for(selector):
    root = cdp("DOM.getDocument")["root"]["nodeId"]
    node = cdp("DOM.querySelector", nodeId=root, selector=selector)["nodeId"]
    if not node:
        raise RuntimeError("Suno 页面控件缺失: " + selector)
    return node


def click_selector(selector):
    cdp("DOM.scrollIntoViewIfNeeded", nodeId=node_for(selector))
    expression = """(() => { const e = document.querySelector(%s); if (!e) return null;
      const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}; })()""" % json.dumps(selector)
    box = eval_js(expression)
    if not box or box["w"] < 1 or box["h"] < 1:
        raise RuntimeError("Suno 控件不可见: " + selector)
    click_at_xy(box["x"], box["y"])


def text_form_state():
    # The API's "text" mode means no audio input, not Suno's text-to-music tab.
    return eval_js("""({mode:document.querySelector('.model-select-item.active')?.textContent.trim(),
      prompt:document.querySelector('textarea[placeholder="请输入音乐风格"]')?.value,
      maxLength:document.querySelector('textarea[placeholder="请输入音乐风格"]')?.maxLength,
      pure:document.querySelector('.custom-pure-left input[role=switch]')?.getAttribute('aria-checked'),
      source:document.querySelector('.refer-audio-title')?.textContent.trim()||'',
      operation:[...document.querySelectorAll('.refer-operation-chip.is-active')].map(e=>e.textContent.trim()),
      selectedFiles:[...document.querySelectorAll('input[type=file]')].reduce((n,e)=>n+(e.files?.length||0),0),
      fee:document.querySelector('.create-btn')?.textContent.trim(),
      createDisabled:document.querySelector('.create-btn')?.disabled})""")


def verify_text_form():
    form = text_form_state()
    if form.get("mode") != "自定义模式" or form.get("prompt") != prompt or form.get("pure") != "true":
        fail("提交前的自定义模式、纯音乐或完整风格提示词核对失败；未提交生成。")
    if (form.get("source") != "" or form.get("selectedFiles") != 0
            or any(label in (form.get("operation") or []) for label in ("添加伴奏", "翻唱", "扩展", "续写"))):
        fail("画面结构作曲检测到已有音频或音频处理操作；未提交生成。")
    create_label = form.get("fee")
    if not valid_creation_fee(create_label):
        fail("Suno 生成按钮费用或状态与预期不一致；没有点击生成。")
    if form.get("createDisabled") is not False:
        fail("Suno 生成按钮当前不可用。")
    return form


def prepare_text_form():
    wait_until(lambda: eval_js("document.querySelectorAll('.model-select-item').length >= 3"), APP_TIMEOUT,
               "Suno.cn 创作页面没有加载完成；可能需要手动登录。")
    if text_form_state().get("mode") != "自定义模式":
        # Locate the named mode rather than relying on the site's tab order.
        found = eval_js("""(() => {
          document.querySelectorAll('[data-mupu-custom-create]').forEach(e=>e.removeAttribute('data-mupu-custom-create'));
          const matches=[...document.querySelectorAll('.model-select-item')]
            .filter(e=>e.textContent.trim()==='自定义模式'&&e.getBoundingClientRect().width>0);
          if(matches.length!==1)return false;
          matches[0].setAttribute('data-mupu-custom-create','true');return true;
        })()""")
        if not found:
            fail("未找到唯一的自定义模式；未提交生成。")
        click_selector('[data-mupu-custom-create="true"]')
    wait_until(lambda: text_form_state().get("mode") == "自定义模式", 8, "无法切换到自定义模式。")
    textarea_selector = 'textarea[placeholder="请输入音乐风格"]'
    wait_until(lambda: eval_js("!!document.querySelector('textarea[placeholder=\"请输入音乐风格\"]')"),
               8, "未找到自定义模式的音乐风格输入框。")
    # Inspect reference controls even when Advanced was initially collapsed.
    if eval_js("document.querySelector('.custom-layout__advanced-trigger')?.getAttribute('aria-expanded')") != "true":
        click_selector(".custom-layout__advanced-trigger")
    wait_until(lambda: eval_js("document.querySelector('.custom-layout__advanced-trigger')?.getAttribute('aria-expanded') === 'true'"),
               8, "无法核对自定义模式的音频输入状态。")
    maximum = text_form_state().get("maxLength")
    if maximum is None or (maximum >= 0 and len(prompt.encode('utf-16-le')) // 2 > maximum):
        fail("Suno 当前音乐风格输入框无法完整容纳提示词；未截断提示词或提交生成。")
    click_selector(textarea_selector)
    # Send Ctrl+A without printable text; the old key helper inserts an 'a'.
    cdp("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA",
        modifiers=2, windowsVirtualKeyCode=65, nativeVirtualKeyCode=65)
    cdp("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA",
        modifiers=2, windowsVirtualKeyCode=65, nativeVirtualKeyCode=65)
    type_text(prompt)
    if text_form_state().get("prompt") != prompt:
        fail("Suno 音乐风格未完整保留提示词，已停止在付费点击前。")
    if text_form_state().get("pure") != "true":
        click_selector(".custom-pure-left .el-switch__core")
        wait_until(lambda: text_form_state().get("pure") == "true", 8, "无法启用纯音乐。")
    return verify_text_form()


def infill_form_state():
    return eval_js(r"""(() => {
      const root = document.querySelector('.replace_song');
      if (!root) return null;
      const lyricEl = root.querySelector('.local-adjustment-input textarea');
      const styleEl = root.querySelector('textarea[placeholder="输入音乐风格"]');
      const titleEl = root.querySelector('textarea[placeholder="标题"]');
      const timeEl = root.querySelector('.replace-step-card__time');
      const vipTip = root.querySelector('.replace-vip-tip');
      const panel = document.querySelector('.waveform-panel');
      const host = panel?.querySelector('.waveform-panel__canvas');
      const shadow = host?.querySelector('div')?.shadowRoot;
      const waveReady = !!(document.querySelector('.waveform-panel__body:not(.invisible)') && shadow?.querySelector('canvas'));
      const range = [...(panel?.querySelectorAll('.waveform-panel__time-box') || [])].map(e => e.textContent.trim());
      const parseTime = value => { const m=String(value||'').match(/(\d+):(\d+(?:\.\d+)?)/); return m ? Number(m[1])*60+Number(m[2]) : null; };
      const totalText = panel?.querySelector('.control-bar__time')?.textContent.split('/').at(-1);
      const media = shadow?.querySelector('audio') || document.querySelector('audio');
      const buttons = [...root.querySelectorAll('button')];
      const submitBtn = buttons.find(b => /提交任务|先选择片段|正在提交/.test(b.textContent || ''));
      if (submitBtn) submitBtn.setAttribute('data-mupu-infill-submit', 'true');
      return {
        hash: location.hash,
        waveReady,
        selectionReady: !!panel && !panel.classList.contains('needs-selection') && !!shadow?.querySelector('[part~="region"]'),
        rangeSeconds: range.map(parseTime),
        sameLength: root.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true',
        vipRequired: !!(vipTip && vipTip.getBoundingClientRect().width > 0),
        timeText: timeEl?.textContent.trim() || '',
        lyric: lyricEl?.value ?? '',
        lyricDisabled: !!lyricEl?.disabled,
        style: styleEl?.value ?? '',
        styleMaxLength: styleEl?.maxLength ?? -1,
        styleDisabled: !!styleEl?.disabled,
        audioDuration: Number.isFinite(media?.duration) ? media.duration : parseTime(totalText) || 0,
        title: titleEl?.value ?? '',
        submitText: submitBtn?.textContent.trim() || '',
        submitDisabled: !submitBtn || !!submitBtn.disabled || submitBtn.classList.contains('replace-submit-disabled'),
      };
    })()""")


def verify_infill_form():
    form = infill_form_state()
    if not form or not form.get("waveReady"):
        fail("苏诺局部调整波形尚未加载完成；未提交任务。")
    if form.get("vipRequired"):
        fail("当前登录的苏诺账号需开通会员以启用局部调整功能；未提交任务。")
    if not form.get("selectionReady") or not form.get("sameLength") or form.get("lyricDisabled") or form.get("styleDisabled"):
        fail("苏诺局部调整选区尚未生效；未提交任务。")
    area = form.get("rangeSeconds") or []
    wanted_end = min(infill_end, float(form.get("audioDuration") or infill_end))
    if len(area) != 2 or any(x is None for x in area) or abs(area[0] - infill_start) > .3 or abs(area[1] - wanted_end) > .3:
        fail("苏诺局部调整实际波形选区与请求时间不一致；未提交任务。")
    if form.get("lyric", "").strip() != infill_lyrics.strip() or form.get("style", "").strip() != prompt.strip():
        fail("苏诺局部调整间奏标签或音乐风格核对不一致；未提交任务。")
    maximum = form.get("styleMaxLength")
    if len(prompt.encode("utf-16-le")) // 2 > 1000:
        fail("Suno 局部调整音乐风格超过已核实的平台 1000 字符上限；未截断或提交，请精炼完整音乐要求后再处理。")
    if maximum is not None and maximum >= 0 and len(prompt.encode("utf-16-le")) // 2 > maximum:
        fail("Suno 局部调整音乐风格输入框无法完整容纳提示词；未截断提示词或提交生成。")
    if form.get("submitDisabled") or "提交任务" not in form.get("submitText", ""):
        fail("苏诺局部调整提交按钮不可用或状态异常；未提交任务。")
    return form


def prepare_infill_form(before_cards):
    target_serial = infill_serial_no
    if not target_serial:
        # Resolve serial_no from loaded songList in the main bundle if available.
        resolved = eval_js("""(async () => {
          const title = %s;
          const modScript = [...document.querySelectorAll('script[type="module"][src*="/assets/index-"]')][0];
          if (!modScript) return '';
          const mod = await import(modScript.src);
          for (const val of Object.values(mod)) {
            if (val && val.__v_isRef && Array.isArray(val.value) && val.value.length > 0 && val.value[0]?.index?.serial_no) {
              const found = val.value.find(item => !title || (item?.detail?.title || '').trim() === title);
              if (found?.index?.serial_no) return String(found.index.serial_no);
            }
          }
          return '';
        })()""" % json.dumps(infill_source_title, ensure_ascii=False))
        if isinstance(resolved, str) and resolved.strip():
            target_serial = resolved.strip()

    if target_serial:
        eval_js("location.hash = '#/edit/' + %s + '?type=gen_infill'; true" % json.dumps(target_serial))
    else:
        # Fallback: open card menu -> 创作 -> 局部调整 on #/create
        idx = next((c["index"] for c in before_cards if not infill_source_title or c["title"] == infill_source_title), 0)
        menu_id = click_card_menu(idx)
        wait_until(
            lambda: eval_js("(() => { const root=document.getElementById(%s); return !!root && root.getBoundingClientRect().width>0; })()" % json.dumps(menu_id)),
            8,
            "未找到作品卡操作菜单。",
        )
        sub_id = click_matching(menu_id, "创作")
        if sub_id:
            wait_until(
                lambda: eval_js("(() => { const root=document.getElementById(%s); return !!root && root.getBoundingClientRect().width>0; })()" % json.dumps(sub_id)),
                6,
                "未找到创作子菜单。",
            )
            click_matching(sub_id, "局部调整")

    wait_until(
        lambda: (infill_form_state() or {}).get("waveReady") is True,
        APP_TIMEOUT,
        "苏诺局部调整页面或音频波形未在时限内加载完成。",
    )
    initial_state = infill_form_state() or {}
    if initial_state.get("vipRequired"):
        fail("当前登录的苏诺账号需开通会员以启用局部调整功能；未提交任务。")
    maximum = initial_state.get("styleMaxLength")
    if maximum is not None and maximum >= 0 and len(prompt.encode("utf-16-le")) // 2 > maximum:
        fail("Suno 局部调整音乐风格输入框无法完整容纳提示词；未截断提示词或提交生成。")
    audio_duration = float(initial_state.get("audioDuration") or 0)
    clamped_start = round(infill_start, 1)
    clamped_end = round(infill_end, 1)
    if audio_duration > 0 and clamped_end > audio_duration:
        clamped_end = round(audio_duration, 1)
    if clamped_end - clamped_start < 10.0:
        fail(f"苏诺局部调整选区有效时长不足（{clamped_start}s - {clamped_end}s），原曲总长 {audio_duration:.1f}s；未提交任务。")

    # Real WaveSurfer drag is required: changing an exported numeric Vue ref can
    # enable the button while leaving the editor without an actual audio region.
    box = eval_js("""(() => {const host=document.querySelector('.waveform-panel__canvas');
      document.querySelector('.waveform-panel__clear-btn')?.click();
      host?.scrollIntoView({block:'center'});
      const e=host?.querySelector('div')?.shadowRoot?.querySelector('[part="wrapper"]');
      const r=e?.getBoundingClientRect();
      return r?.width>0 && r?.height>0 ? {x:r.x,y:r.y,width:r.width,height:r.height} : null;})()""")
    if not box or audio_duration <= 0:
        fail("苏诺局部调整没有可用的真实波形，未提交任务；可优化提示词重生整曲。")
    x1 = box['x'] + box['width'] * clamped_start / audio_duration
    x2 = box['x'] + box['width'] * clamped_end / audio_duration
    y = box['y'] + box['height'] * .5
    cdp('Input.dispatchMouseEvent', type='mouseMoved', x=x1, y=y)
    cdp('Input.dispatchMouseEvent', type='mousePressed', x=x1, y=y, button='left', buttons=1, clickCount=1)
    for step in range(1, 13):
        cdp('Input.dispatchMouseEvent', type='mouseMoved', x=x1+(x2-x1)*step/12, y=y, button='left', buttons=1)
    cdp('Input.dispatchMouseEvent', type='mouseReleased', x=x2, y=y, button='left', buttons=0, clickCount=1)
    wait_until(lambda: (infill_form_state() or {}).get('selectionReady'), 5,
               '真实波形拖选未生效；未提交任务，可优化提示词重生整曲。')
    # WaveSurfer seeds a small initial region before applying drag deltas. Read
    # the actual UI range and resize its real handles, rather than assuming the
    # drag's endpoints equal the selected seconds (or mutating Vue refs).
    for index, side, wanted in [(0, 'left', clamped_start), (1, 'right', clamped_end)]:
        for _ in range(2):
            area = (infill_form_state() or {}).get('rangeSeconds') or []
            if len(area) != 2 or area[index] is None:
                fail('波形选区时间不可读取；未提交任务。')
            delta = wanted - area[index]
            if abs(delta) <= .15:
                break
            handle = eval_js("""(() => {
              const s=document.querySelector('.waveform-panel__canvas > div')?.shadowRoot;
              const e=s?.querySelector('[part~="region-handle-%s"]');const r=e?.getBoundingClientRect();
              return r?.width>0?{x:r.x+r.width/2,y:r.y+r.height/2}:null;
            })()""" % side)
            if not handle:
                fail('波形选区拖柄不可用；未提交任务。')
            end_x = handle['x'] + delta / audio_duration * box['width']
            cdp('Input.dispatchMouseEvent', type='mouseMoved', x=handle['x'], y=handle['y'])
            cdp('Input.dispatchMouseEvent', type='mousePressed', x=handle['x'], y=handle['y'], button='left', buttons=1, clickCount=1)
            cdp('Input.dispatchMouseEvent', type='mouseMoved', x=end_x, y=handle['y'], button='left', buttons=1)
            cdp('Input.dispatchMouseEvent', type='mouseReleased', x=end_x, y=handle['y'], button='left', buttons=0, clickCount=1)
            time.sleep(.1)
    applied = eval_js("""(() => {
      const root=document.querySelector('.replace_song'), lyric=%s, style=%s;
      const set=(selector,value)=>{const e=root.querySelector(selector);if(!e||e.disabled)return false;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,value);
        e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;};
      const ok=set('.local-adjustment-input textarea',lyric)&&set('textarea[placeholder="输入音乐风格"]',style);
      const toggle=root.querySelector('[role="switch"]');
      if(toggle?.getAttribute('aria-checked')!=='true')toggle?.closest('.el-switch')?.click();
      return {ok};
    })()""" % (
        json.dumps(infill_lyrics, ensure_ascii=False),
        json.dumps(prompt, ensure_ascii=False),
    ))
    if not isinstance(applied, dict) or not applied.get("ok"):
        fail("无法在苏诺局部调整页设置选区与器乐参数；未提交任务。")
    return verify_infill_form()


def click_infill_submit_once():
    verify_infill_form()
    box = eval_js("""(() => {
      const e=document.querySelector('[data-mupu-infill-submit="true"]');
      if(!e||e.disabled)return null;
      e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();
      const x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
      return r.width>0&&r.height>0&&(hit===e||e.contains(hit))?{x,y}:null;
    })()""")
    if not box:
        fail('苏诺局部调整按钮被遮挡或不可点击；没有发出点击。')
    # Trusted native input, exactly one press/release; never retry a paid click.
    cdp('Input.dispatchMouseEvent', type='mouseMoved', x=box['x'], y=box['y'])
    cdp('Input.dispatchMouseEvent', type='mousePressed', x=box['x'], y=box['y'], button='left', buttons=1, clickCount=1)
    cdp('Input.dispatchMouseEvent', type='mouseReleased', x=box['x'], y=box['y'], button='left', buttons=0, clickCount=1)


def click_matching(menu_id, label):
    expression = """(() => { const menu = document.getElementById(%s);
      if (!menu || menu.getBoundingClientRect().width < 1) return null;
      const e = [...menu.querySelectorAll('.menu_item')]
      .find(x => x.textContent.trim() === %s && x.getBoundingClientRect().width > 0);
      if (!e) return null; const r=e.getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (hit !== e && !e.contains(hit)) return null;
      const hoverOnly=e.textContent.trim()==='下载导出' && !!e.getAttribute('aria-controls');
      if (hoverOnly) {
        e.dispatchEvent(new MouseEvent('mouseenter', {bubbles:false}));
        e.dispatchEvent(new MouseEvent('mouseover', {bubbles:true}));
      }
      return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,
        hoverOnly,submenuId:e.getAttribute('aria-controls')}; })()""" % (
        json.dumps(menu_id), json.dumps(label, ensure_ascii=False)
    )
    box = eval_js(expression)
    if not box or box["w"] < 1 or box["h"] < 1:
        raise RuntimeError("Suno 菜单选项不可见: " + label)
    if not box.get("hoverOnly"):
        click_at_xy(box["x"], box["y"])
    return box["submenuId"]


def cards():
    return eval_js("""(async () => {
      const elements=[...document.querySelectorAll('.create-list-scroll .song-item')];
      elements.forEach(e=>e.removeAttribute?.('data-mupu-song-serial'));
      const rows=elements
      .map((e, index) => ({index, title:e.querySelector('.song-title')?.textContent.trim()||'',
      date:e.querySelector('.song-meta')?.textContent.trim()||'',
      prompt:e.querySelector('.song-tags')?.textContent.trim()||'',
      duration:e.querySelector('.duration-tag')?.textContent.trim()||'',
      text:e.innerText.slice(0,350)}));
      const script=[...document.querySelectorAll('script[type="module"][src*="/assets/index-"]')][0];
      if(!script||!rows.length)return rows;
      const mod=await import(script.src);
      const lists=Object.values(mod).map(v=>Array.isArray(v)?v:v?.__v_isRef&&Array.isArray(v.value)?v.value:null)
        .filter(v=>v?.length===rows.length && v.every((c,i)=>c?.index?.serial_no && c.detail?.title?.trim()===rows[i].title));
      if(lists.length!==1)return rows;
      return rows.map((row,i)=>{const c=lists[0][i],seconds=Number(c.detail.duration),status=c.index.status;
        const type=String(c.detail.type||'');elements[i].setAttribute?.('data-mupu-song-serial',String(c.index.serial_no));
        return {...row,serialNo:String(c.index.serial_no),taskStatus:status,type,
          parentSerialNo:String(c.detail.continue_original_serial_no||''),
          isWhole:['concat','concat_infilling'].includes(type),
          duration:row.duration || ([2,'2','success'].includes(status)&&Number.isFinite(seconds)&&seconds>0
            ? String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(Math.floor(seconds%60)).padStart(2,'0') : '')};});
    })()""") or []


def card_signature(card):
    # Duration can change on an old in-progress card. It must not make that
    # pre-existing card look like a result of this submission.
    return (card["serialNo"],) if card.get("serialNo") else (card["title"], card["date"], card["prompt"])


def card_time(card):
    try:
        return datetime.strptime(card["date"], "%Y-%m-%d %H:%M:%S")
    except (KeyError, TypeError, ValueError):
        return None


def wait_for_infill_baseline():
    def loaded_cards():
        current = cards()
        # Tab controls can render before the existing works finish loading.
        # Require UI-bound IDs so an empty/ambiguous list never becomes the
        # baseline of a paid infill submission.
        return current if current and all(card.get("serialNo") for card in current) else None
    return wait_until(loaded_cards, APP_TIMEOUT,
                      "苏诺已有作品基线尚未加载，未提交局部调整；请待作品列表恢复后再处理。")


def start_infill_response_observer():
    from browser_harness.helpers import _send
    cdp("Network.enable", maxTotalBufferSize=2097152, maxResourceBufferSize=524288)
    session_id = _send({"meta": "session"}).get("session_id")
    if not session_id:
        fail("无法绑定局部调整响应观察到当前任务页；未点击提交。")
    drain_events()
    return {"session_id": session_id, "requests": set(), "pending": {}, "completed": set()}


def infill_response_summary(payload, http_status):
    def text(value):
        if not isinstance(value, str):
            return None
        value = re.sub(r"https?://\S+|Bearer\s+\S+|sks_[a-zA-Z0-9_-]+", "[redacted]", value, flags=re.I)
        value = re.sub(r"\b(?:token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+", "[redacted]", value, flags=re.I)
        return value[:1000]

    def serials(value, depth=0):
        if depth > 4:
            return []
        if isinstance(value, list):
            found = [serial for row in value[:20] for serial in serials(row, depth + 1)]
        elif isinstance(value, dict):
            found = [value["serial_no"]] if isinstance(value.get("serial_no"), str) else []
            found += [serial for key in ("index", "data", "tasks", "list")
                      for serial in serials(value.get(key), depth + 1)]
            found += [serial for serial in value.get("serial_nos", []) if isinstance(serial, str)] if isinstance(value.get("serial_nos"), list) else []
        else:
            found = []
        return [serial for serial in found if re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", serial)]

    def envelope(value, depth=0):
        if not isinstance(value, dict) or depth > 2:
            return {}
        result = {}
        for key in ("code", "status"):
            field = value.get(key)
            if isinstance(field, (int, float)) or isinstance(field, str) and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,80}", field):
                result[key] = field
        for key in ("msg", "message"):
            field = text(value.get(key))
            if field:
                result[key] = field
        data = envelope(value.get("data"), depth + 1)
        ids = list(dict.fromkeys(serials(value.get("data"))))[:20]
        if ids:
            data["serial_nos"] = ids
        if data:
            result["data"] = data
        elif isinstance(value.get("data"), str):
            result["bodyState"] = "encrypted-or-unresolved"
        return result

    summary = {"httpStatus": http_status, **envelope(payload)}
    if not isinstance(payload, dict):
        summary["bodyState"] = "unrecognized"
    return summary


def infill_response_failed(summary):
    # Mirror the observed website responseError rule: Number(code) > 300.
    # HTTP 200 and an encrypted data string alone say nothing about acceptance.
    if summary.get("httpStatus", 0) >= 400:
        return True
    try:
        if float(summary.get("code")) > 300:
            return True
    except (TypeError, ValueError):
        pass
    if str(summary.get("status", "")).lower() in ("error", "failed", "failure"):
        return True
    return isinstance(summary.get("data"), dict) and infill_response_failed(summary["data"])


def observe_infill_response(observer, receipt):
    def replace_url(url):
        try:
            parsed = urlsplit(url)
            return parsed.scheme == "https" and parsed.hostname == "www.suno.cn" and parsed.path == "/api/v1/replace"
        except (TypeError, ValueError):
            return False

    for event in drain_events():
        if event.get("session_id") != observer["session_id"]:
            continue
        params, method = event.get("params", {}), event.get("method")
        request_id = params.get("requestId")
        if method == "Network.requestWillBeSent":
            request = params.get("request", {})
            if isinstance(request_id, str) and request.get("method") == "POST" and replace_url(request.get("url")):
                observer["requests"].add(request_id)
        elif method == "Network.responseReceived" and request_id in observer["requests"]:
            response = params.get("response", {})
            if replace_url(response.get("url")):
                observer["pending"][request_id] = response.get("status", 0)
    for request_id, http_status in list(observer["pending"].items()):
        if request_id in observer["completed"]:
            continue
        try:
            result = cdp("Network.getResponseBody", requestId=request_id, session_id=observer["session_id"])
        except RuntimeError:
            continue  # Body may not be available until loadingFinished; read only.
        body = result.get("body", "")
        try:
            if len(body) > 1048576:
                raise ValueError("oversize")
            if result.get("base64Encoded"):
                body = base64.b64decode(body, validate=True).decode("utf-8")
            payload = json.loads(body)
        except (TypeError, ValueError, UnicodeError):
            payload = None
        summary = infill_response_summary(payload, http_status)
        receipt["replaceResponse"] = summary
        observer["completed"].add(request_id)
        del observer["pending"][request_id]
        report("submission_response", "已保存局部调整原生响应的业务摘要；不重复提交。", status="unknown", receipt=receipt)
        if infill_response_failed(summary):
            receipt["status"] = "page_reported_error"
            report("submission_error", "苏诺局部调整原生响应明确报错。", status="unknown", receipt=receipt)
            reason = summary.get("msg") or summary.get("message") or str(summary.get("code", http_status))
            fail("苏诺局部调整原生响应错误：" + reason)


def infill_submission_state(receipt, observer):
    observe_infill_response(observer, receipt)
    info = eval_js("""(() => {
      const err=[...document.querySelectorAll('.el-message--error .el-message__content, .el-notification.error .el-notification__content')]
        .filter(e=>e.getBoundingClientRect().width>0).map(e=>e.textContent?.trim()).filter(Boolean).join('；');
      return {hash:location.hash||'',err,pending:!!document.querySelector('.replace_song button[disabled]')
        && /正在提交/.test(document.querySelector('.replace_song')?.innerText||'')};
    })()""") or {}
    if info.get("err"):
        original_error = info["err"]
        receipt.update({"status": "page_reported_error", "pageError": original_error})
        try:
            observe_infill_response(observer, receipt)
        except Exception:
            pass  # A final response read must never replace the original toast.
        rejected = original_error.strip() == "风格流派长度不能超过1000个字符"
        if rejected:
            state["confirmedValidationRejection"] = True
        receipt.update({"status": "validation_rejected" if rejected else "page_reported_error", "pageError": original_error})
        report("submission_error", "苏诺局部调整网页返回错误：" + original_error,
               status="failed" if rejected else "unknown", receipt=receipt)
        fail("苏诺局部调整网页返回错误：" + original_error)
    return info


def new_result_cards(before, submitted_local):
    # Suno rewrites the description on generated cards, often translating it.
    # Attribute the two new tracks by their insertion above the pre-click first
    # card and by their creation times. Ambiguous changes stay unknown.
    current = cards()
    if before:
        anchor = card_signature(before[0])
        anchor_index = next((i for i, c in enumerate(current)
                             if card_signature(c) == anchor), None)
        if anchor_index is None:
            return []
        if len(before) > 1 and (anchor_index + 1 >= len(current)
                                or card_signature(current[anchor_index + 1]) != card_signature(before[1])):
            return []
        fresh = current[:anchor_index]
    else:
        fresh = current
    if len(fresh) != 2:
        return []
    prior_times = [value for value in (card_time(c) for c in before) if value]
    latest_prior = max(prior_times) if prior_times else None
    fresh_times = [card_time(c) for c in fresh]
    if any(value is None for value in fresh_times):
        return []
    earliest_allowed = submitted_local - timedelta(minutes=2)
    latest_allowed = submitted_local + timedelta(seconds=RESULT_TIMEOUT + 120)
    if any(value < earliest_allowed or value > latest_allowed for value in fresh_times):
        return []
    if latest_prior and any(value <= latest_prior for value in fresh_times):
        return []
    if abs((fresh_times[0] - fresh_times[1]).total_seconds()) > 60:
        return []
    return fresh


def new_native_whole_card(before, current, source_serial_no, submitted_local):
    # The native whole result is a separate task. Its UI-bound parent ID must
    # point to this exact fragment, not merely share its title or creation time.
    known = {card_signature(card) for card in before}
    fresh = [card for card in current if card_signature(card) not in known
             and card.get("type") in INFILL_WHOLE_TYPES
             and card.get("parentSerialNo") == source_serial_no
             and card.get("serialNo")]
    if len(fresh) != 1:
        return None
    created = card_time(fresh[0])
    if (created is None or created < submitted_local - timedelta(minutes=2)
            or created > submitted_local + timedelta(seconds=RESULT_TIMEOUT + 120)):
        return None
    return fresh[0]


def native_whole_click_box(source_serial_no):
    return eval_js("""(() => {
      const rows=[...document.querySelectorAll('[data-mupu-song-serial]')]
        .filter(e=>e.getAttribute('data-mupu-song-serial')===%s);
      if(rows.length!==1)return null;const e=rows[0].querySelector('.get-whole');
      if(!e||e.textContent.trim()!=='获取整首歌'||e.disabled||e.getAttribute('aria-disabled')==='true')return null;
      e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      const hit=document.elementFromPoint(x,y);
      return r.width>0&&r.height>0&&(hit===e||e.contains(hit))?{x,y}:null;
    })()""" % json.dumps(source_serial_no))


def native_whole_card(fragment, receipt):
    source_serial_no = fragment.get("serialNo")
    if not source_serial_no or fragment.get("type") not in INFILL_FRAGMENT_TYPES:
        fail("局部调整结果没有明确的片段身份；禁止把局部片段作为整曲下载。")
    ledger_path = work_dir / ("native-whole-" + hashlib.sha256(source_serial_no.encode("utf-8")).hexdigest()[:20] + ".json")
    action = read_json(ledger_path)
    if ledger_path.exists() and action is None:
        fail("获取整首歌记录无法读取；保持未知状态，未重复点击。")
    if action is not None and (not isinstance(action, dict) or action.get("jobId") != job_id
                               or action.get("sourceSerialNo") != source_serial_no):
        fail("获取整首歌记录身份不一致；已停止，未重复点击。")

    def persist():
        atomic_json(ledger_path, action)
        receipt.setdefault("wholeActions", {})[source_serial_no] = dict(action)
        report("waiting_whole", "等待此局部片段的原生整曲任务；不重复点击。", progress=82,
               status="accepted" if action.get("acceptedSerialNo") else "unknown", receipt=receipt)

    if action is None:
        before = cards()
        source = [card for card in before if card.get("serialNo") == source_serial_no
                  and card.get("type") in INFILL_FRAGMENT_TYPES and ready_duration(card["duration"])]
        if len(source) != 1:
            fail("无法唯一定位已完成的局部片段；没有点击获取整首歌。")
        box = native_whole_click_box(source_serial_no)
        if not box:
            fail("本张片段的获取整首歌按钮不可用或被遮挡；没有点击。")
        action = {"jobId": job_id, "sourceSerialNo": source_serial_no,
                  "sourceType": fragment["type"], "action": "native-get-whole",
                  "status": "unknown", "clickIssued": False,
                  "attemptStartedAt": datetime.now(timezone.utc).isoformat(),
                  "submittedLocal": datetime.now().isoformat(), "beforeCards": before}
        # Persist intent before native input. A lost click/reply remains unknown;
        # re-entering this function can only inspect this original action.
        persist()
        cdp("Input.dispatchMouseEvent", type="mouseMoved", x=box["x"], y=box["y"])
        cdp("Input.dispatchMouseEvent", type="mousePressed", x=box["x"], y=box["y"], button="left", buttons=1, clickCount=1)
        cdp("Input.dispatchMouseEvent", type="mouseReleased", x=box["x"], y=box["y"], button="left", buttons=0, clickCount=1)
        action["clickIssued"] = True
        persist()

    submitted_local = datetime.fromisoformat(action["submittedLocal"])
    deadline = time.monotonic() + RESULT_TIMEOUT
    while time.monotonic() < deadline:
        current = cards()
        if action.get("acceptedSerialNo"):
            matching = [card for card in current if card.get("serialNo") == action["acceptedSerialNo"]
                        and card.get("type") in INFILL_WHOLE_TYPES
                        and card.get("parentSerialNo") == source_serial_no]
            whole = matching[0] if len(matching) == 1 else None
        else:
            whole = new_native_whole_card(action["beforeCards"], current, source_serial_no, submitted_local)
            if whole:
                action.update({"acceptedSerialNo": whole["serialNo"], "status": "accepted",
                               "acceptedAt": datetime.now(timezone.utc).isoformat()})
                persist()
        if whole and whole.get("taskStatus") in (3, "3", "failed"):
            fail("原生整曲任务已明确失败；保留受理 ID，不重新点击获取整首歌。")
        if whole and whole.get("taskStatus") in (2, "2", "success") and ready_duration(whole["duration"]):
            action.update({"status": "completed", "wholeType": whole["type"], "duration": whole["duration"]})
            persist()
            return whole
        time.sleep(POLL_SECONDS)
    fail("获取整首歌尚未取得可下载的原生整曲；保留原片段与动作记录，请核对原任务，禁止重复点击或手工拼接片段。")


def ready_duration(duration):
    match = re.fullmatch(r"(\d{1,2}):(\d{2})", duration)
    return bool(match and int(match.group(1)) * 60 + int(match.group(2)) > 0)


def click_card_menu(index):
    root = cdp("DOM.getDocument")["root"]["nodeId"]
    nodes = cdp("DOM.querySelectorAll", nodeId=root, selector=".create-list-scroll .song-item")["nodeIds"]
    if index >= len(nodes):
        raise RuntimeError("Suno 生成卡已移动，无法安全选择下载。")
    cdp("DOM.scrollIntoViewIfNeeded", nodeId=nodes[index])
    box = eval_js("""(() => { const e=[...document.querySelectorAll('.create-list-scroll .song-item')][%d]
      ?.querySelector('.icon-more'); if (!e) return null; const r=e.getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (hit !== e && !e.contains(hit)) return null;
      return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,
        menuId:e.parentElement?.getAttribute('aria-controls')}; })()""" % index)
    if not box or box["w"] < 1 or box["h"] < 1 or not box["menuId"]:
        raise RuntimeError("Suno 下载菜单不可见。")
    click_at_xy(box["x"], box["y"])
    return box["menuId"]


def download_card(card):
    if infill_mode and card.get("type") not in INFILL_WHOLE_TYPES:
        raise RuntimeError("局部调整只下载原生整曲，不能把局部片段当作完整 BGM。")
    card_key = hashlib.sha256(json.dumps(card_signature(card), ensure_ascii=False).encode("utf-8")).hexdigest()[:16]
    download_dir = work_dir / "suno-downloads" / card_key
    download_dir.mkdir(parents=True, exist_ok=True)
    baseline = {p.name for p in download_dir.iterdir() if p.is_file()}
    cdp("Page.setDownloadBehavior", behavior="allow", downloadPath=str(download_dir))
    try:
        current = [c for c in cards() if card_signature(c) == card_signature(card)
                   and ready_duration(c["duration"])]
        if len(current) != 1:
            raise RuntimeError("无法唯一定位本次 Suno 作品卡，已停止下载。")
        menu_id = click_card_menu(current[0]["index"])
        wait_until(
            lambda: eval_js("(() => { const root=document.getElementById(%s); return !!root && root.getBoundingClientRect().width>0 && [...root.querySelectorAll('.menu_item')].some(e=>e.textContent.trim()==='下载导出'&&e.getBoundingClientRect().width>0) })()" % json.dumps(menu_id)),
            8,
            "未找到 Suno 下载导出菜单。",
        )
        submenu_id = click_matching(menu_id, "下载导出")
        if not submenu_id:
            raise RuntimeError("Suno 下载菜单未关联到这张作品卡。")
        submenu_ready = lambda: eval_js("(() => { const root=document.getElementById(%s); return !!root && root.getBoundingClientRect().width>0 && [...root.querySelectorAll('.menu_item')].some(e=>e.textContent.trim()==='下载音频'&&e.getBoundingClientRect().width>0) })()" % json.dumps(submenu_id))
        try:
            wait_until(submenu_ready, 2, "下载子菜单未及时打开。")
        except RuntimeError:
            # A still-closing menu from the preceding card can absorb the
            # first hover/click. Re-open this exact card's free submenu once.
            click_matching(menu_id, "下载导出")
            wait_until(submenu_ready, 8, "未找到本张 Suno 作品卡的下载音频选项。")
        click_matching(submenu_id, "下载音频")
        report("downloading", "已从本次生成卡请求下载音轨。", progress=88, status="accepted")
        deadline = time.monotonic() + DOWNLOAD_TIMEOUT
        stable_name = None
        stable_size = None
        stable_count = 0
        while time.monotonic() < deadline:
            files = [p for p in download_dir.iterdir() if p.is_file() and p.name not in baseline
                     and p.suffix.lower() in (".mp3", ".wav", ".m4a", ".flac")]
            pending = [p for p in download_dir.iterdir() if p.suffix.lower() == ".crdownload"]
            if len(files) > 1:
                raise RuntimeError("下载目录出现多个新音频，无法确定哪一首属于本次任务。")
            if len(files) == 1 and not pending and files[0].stat().st_size > 32768:
                size = files[0].stat().st_size
                if files[0].name == stable_name and size == stable_size:
                    stable_count += 1
                else:
                    stable_name, stable_size, stable_count = files[0].name, size, 1
                if stable_count >= 3:
                    return files[0]
            time.sleep(0.5)
        raise RuntimeError("Suno 音轨下载未在时限内完成；原生成卡已保留。")
    finally:
        cdp("Page.setDownloadBehavior", behavior="default")


try:
    known_tab_id = state.get("tabId")
    matching_tab = next((t for t in list_tabs() if t.get("targetId") == known_tab_id
                         and "suno.cn" in t.get("url", "")), None)
    if matching_tab:
        switch_tab(known_tab_id)
    else:
        known_tab_id = new_tab(SITE_URL)
    report("page_opening", "已取得独立任务页，等待 Suno.cn 导航完成。", progress=10, tabId=known_tab_id)
    focus_browser(True)
    try:
        wait_for_load()
        tab = wait_until(lambda: current_tab() if "suno.cn" in current_tab().get("url", "") else None,
                         APP_TIMEOUT, "独立任务页未导航到 Suno.cn。")
        if tab.get("targetId") != known_tab_id:
            fail("浏览器任务页身份发生变化，已停止。")
        report("page_open", "已连接到独立的 Suno.cn 任务页。", progress=12,
               tabId=known_tab_id, pageUrl=tab["url"])
        if infill_mode:
            before = wait_for_infill_baseline()
            form = prepare_infill_form(before)
            report("ready", f"已核对局部调整选区（{form['timeText']}）、器乐间奏与音乐风格。",
                   progress=35, status="ready", promptLength=len(prompt), createLabel=form["submitText"],
                   websiteMode="局部调整", styleField="音乐风格", audioReferenceConsumed=False)
            if dry_run:
                raise SystemExit(0)
        else:
            form = prepare_text_form()
            report("ready", "已核对自定义模式、完整英文音乐风格、纯音乐与 2 首/10 积分；未附带音频。",
                   progress=35, status="ready", promptLength=len(prompt), createLabel=form["fee"],
                   websiteMode="自定义模式", styleField="音乐风格", audioReferenceConsumed=False)
            if dry_run:
                raise SystemExit(0)
            before = cards()

        receipt = {"tabId": known_tab_id, "url": current_tab().get("url"),
                   "promptSha256": prompt_hash, "beforeCardCount": len(before),
                   "beforeCards": [{k: c[k] for k in ('title', 'date', 'prompt', 'serialNo') if k in c} for c in before],
                   "websiteMode": "局部调整" if infill_mode else "自定义模式", "styleField": "音乐风格",
                   "instrumentalEnabled": True, "audioReferenceConsumed": False,
                   "attemptStartedAt": datetime.now(timezone.utc).isoformat()}
        if structure_mode:
            receipt.update({"id": job_id, "provider": "suno", "inputKind": "picture-structure",
                            "planSha256": job["planSha256"], "scoreSha256": job["scoreSha256"],
                            "generationAttemptId": str(uuid.uuid4())})
        elif infill_mode:
            receipt.update({"id": job_id, "provider": "suno", "inputKind": "suno-infill",
                            "scoreSha256": job["scoreSha256"], "generationAttemptId": str(uuid.uuid4()),
                            "startSeconds": infill_start, "endSeconds": infill_end})
        infill_observer = start_infill_response_observer() if infill_mode else None
        state["attempted"] = True
        report("submit", "已记录唯一提交尝试，等待桌面程序持久化确认。", progress=40,
               status="unknown", receipt=receipt, clickIssued=False)
        wait_until(lambda: (read_json(ack_path) or {}).get("id") == job_id
                   and (read_json(ack_path) or {}).get("attempted") is True,
                   10, "桌面程序未确认已持久化唯一提交尝试；未点击生成。")

        # The only paid click in this script. Any exception after this point is
        # an unknown submission; a caller must reconcile the existing tab.
        if infill_mode:
            click_infill_submit_once()
        else:
            verify_text_form()
            click_selector(".create-btn")
        submitted_local = datetime.now()
        receipt["submittedAt"] = datetime.now(timezone.utc).isoformat()
        receipt["status"] = "submitted_unconfirmed"
        report("waiting_result", "已点击一次创作，正在等待本次新增的作品卡。", progress=48,
               status="unknown", receipt=receipt, clickIssued=True)
        if infill_mode:
            def infill_submitted_or_error():
                state_info = infill_submission_state(receipt, infill_observer)
                # Pending only means the request started. Acceptance still
                # requires the two new result cards; keep checking late errors.
                return "#/create" in state_info.get("hash", "") or state_info.get('pending')
            wait_until(infill_submitted_or_error, 15,
                       "局部调整已提交，等待返回创作列表核对新增作品卡。")

        deadline = time.monotonic() + RESULT_TIMEOUT
        selected = None
        last_update = 0
        while time.monotonic() < deadline:
            if infill_mode:
                infill_submission_state(receipt, infill_observer)
            matching = new_result_cards(before, submitted_local)
            completed = [card for card in matching if ready_duration(card["duration"])]
            if len(completed) == len(matching) == 2:
                if infill_mode and any(card.get("type") not in INFILL_FRAGMENT_TYPES for card in matching):
                    fail("本次局部调整新增卡未能确认为两条局部片段；保留原页，未下载或重新提交。")
                selected = matching
                receipt["cards"] = [{k: c[k] for k in ("title", "date", "duration", "serialNo", "type", "parentSerialNo") if k in c} for c in matching]
                receipt["selected"] = list(receipt["cards"])
                receipt["status"] = "completed_card_observed"
                report("result_ready", "已按提交前作品卡基线和创建时间定位两张新作品卡。", progress=80,
                       status="accepted", receipt=receipt)
                break
            if time.monotonic() - last_update > 20:
                report("waiting_result", "等待 Suno 生成及作品卡，当前不重复点击。", progress=60,
                       status="unknown", receipt=receipt)
                last_update = time.monotonic()
            time.sleep(POLL_SECONDS)
        if not selected:
            fail("未在时限内明确识别本次新增的两张完成作品卡；请在任务页核对，禁止自动重提。")

        fragments = list(selected) if infill_mode else []
        if infill_mode:
            receipt["infillFragments"] = list(receipt["selected"])
            # Each fragment needs its own native whole action. Downloading the
            # short region and fitting it locally repeats context at the seam.
            selected = [native_whole_card(fragment, receipt) for fragment in fragments]
            receipt["selected"] = [{k: card[k] for k in ("title", "date", "duration", "serialNo", "type", "parentSerialNo") if k in card}
                                   for card in selected]
            receipt["status"] = "native_whole_cards_completed"
            report("result_ready", "两条局部调整均已取得原生整曲，正在下载整曲候选。", progress=85,
                   status="accepted", receipt=receipt)
        candidates = []
        for index, card in enumerate(selected):
            audio_path = download_card(card)
            size = audio_path.stat().st_size
            digest = hashlib.sha256(audio_path.read_bytes()).hexdigest()
            candidates.append({"path": str(audio_path.resolve()), "filename": audio_path.name,
                               "title": card["title"], "duration": card["duration"],
                               "bytes": size, "sha256": digest,
                               **({"serialNo": card["serialNo"]} if card.get("serialNo") else {}),
                               **({"nativeWholeSong": True, "type": "native-full-song", "providerType": card["type"],
                                   "sourceSerialNo": fragments[index]["serialNo"], "sourceType": fragments[index]["type"],
                                   "sourceDuration": fragments[index]["duration"]} if infill_mode else {})})
        if (len({candidate["path"] for candidate in candidates}) != 2
                or len({candidate["sha256"] for candidate in candidates}) != 2):
            fail("两张 Suno 作品卡的下载结果无法区分，已保留原页供核对。")
        result = {"path": candidates[0]["path"], "filename": candidates[0]["filename"],
                  "candidates": candidates,
                  "receipt": receipt, "promptSha256": prompt_hash}
        if infill_mode:
            result["infillFragments"] = receipt["infillFragments"]
        if structure_mode:
            result["structureAudit"] = {key: receipt[key] for key in
                ("provider", "inputKind", "planSha256", "scoreSha256", "promptSha256", "generationAttemptId")}
            result["structureAudit"].update({"jobId": job_id, "instrumentalEnabled": True, "audioReferenceConsumed": False})
        atomic_json(result_path, result)
        report("complete", "两首 Suno 音轨已下载，可供幕谱选择并适配片长。", progress=100,
               status="complete", receipt=receipt, downloadedPath=candidates[0]["path"],
               candidates=candidates)
    finally:
        focus_browser(False)
except SystemExit:
    raise
except Exception as exc:
    fail(str(exc))
