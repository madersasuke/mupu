"""One-use Suno.cn arrangement job, fed to Browser Use CLI on stdin.

The desktop runner durably acknowledges each paid boundary. A previously
attempted job is never submitted again by this script.
"""

import hashlib
import json
import math
import os
import re
import time
import uuid
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit


SITE_URL = "https://www.suno.cn/home/#/create?model=suno"
APP_TIMEOUT = 45
RESULT_TIMEOUT = 12 * 60
DOWNLOAD_TIMEOUT = 120
POLL_SECONDS = 2
UPLOAD_TIMEOUT = 180
ARRANGEMENT_CONTROLS = {"audioReference": 0.3, "styleReference": 1.0,
                        "weirdness": 0.6, "maxMode": False, "diversity": 0}


def atomic_json(path, value):
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    with temporary.open("x", encoding="utf-8") as output:
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.flush()
        os.fsync(output.fileno())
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
if (job.get("mode") != "arrange-draft" or not job_id or not work_dir.is_dir()
        or job_path.parent != work_dir):
    raise RuntimeError("Suno job identity or work directory is invalid")
progress_path = work_dir / "progress.json"
result_path = work_dir / "result.json"
upload_receipt_path = work_dir / "upload-attempt.json"
upload_ack_path = work_dir / "upload-ack.json"
generation_receipt_path = work_dir / "generation-attempt.json"
generation_ack_path = work_dir / "generation-ack.json"
dry_run = os.environ.get("MUPU_SUNO_DRY_RUN") == "1"
old_progress = read_json(progress_path)
if not isinstance(old_progress, dict) or old_progress.get("id") != job_id:
    old_progress = {}
state = dict(old_progress)
state.update({"id": job_id, "mode": "arrange-draft",
              "attempted": bool(old_progress.get("attempted"))})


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
    raise RuntimeError(message)


def valid_creation_fee(label):
    # The site may render the credit unit as an icon, omitting “积分” from
    # textContent. Match the complete price, retaining the two-song/10 limit.
    compact = re.sub(r"\s+", "", label or "")
    return re.fullmatch(r"创作[（(]2首/10(?:积分)?[）)]", compact) is not None


if result_path.exists():
    existing_result = read_json(result_path)
    existing_candidates = existing_result.get("candidates") if isinstance(existing_result, dict) else None
    if (isinstance(existing_candidates, list) and len(existing_candidates) == 2
            and all(isinstance(item, dict) and Path(item.get("path") or "").is_file()
                    for item in existing_candidates)):
        report("complete", "已有两首可用的 Suno 候选音轨文件。", progress=100, status="complete")
        raise SystemExit(0)
    fail("结果记录已存在但不完整；禁止重新上传或生成。")
if state["attempted"]:
    fail("此任务已经记录过一次提交尝试；请先在原 Suno 网页核对，不自动再次点击。")
if upload_receipt_path.exists() or generation_receipt_path.exists():
    fail("此任务已经存在付费操作收据；禁止创建第二次尝试。")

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

draft_path = Path(job.get("draftSongPath") or "").resolve()
draft_hash = str(job.get("draftSha256") or "")
if (not draft_path.is_file() or draft_path.parent != work_dir
        or not re.fullmatch(r"[0-9a-f]{64}", draft_hash)):
    fail("完整音乐草稿路径或 SHA-256 无效。")
if hashlib.sha256(draft_path.read_bytes()).hexdigest() != draft_hash:
    fail("完整音乐草稿 SHA-256 与任务记录不一致。")
try:
    with wave.open(str(draft_path), "rb") as wav:
        draft_duration = wav.getnframes() / wav.getframerate()
except (OSError, EOFError, wave.Error) as exc:
    fail("完整音乐草稿 WAV 无法读取: " + str(exc))
try:
    verified_duration = float(job.get("verifiedDuration"))
except (TypeError, ValueError):
    fail("缺少已核验的草稿时长。")
if (not math.isfinite(verified_duration) or abs(draft_duration - verified_duration) > 0.01
        or verified_duration < 20 or verified_duration > 480):
    fail("草稿时长与 WAV 不一致，或超出 Suno 上传的 20–480 秒范围。")
target_seconds = int(math.floor(verified_duration + 0.5))
video_duration_value = job.get("videoDuration")
if video_duration_value is not None:
    try:
        video_duration = float(video_duration_value)
    except (TypeError, ValueError):
        fail("视频时长无效。")
    if not math.isfinite(video_duration) or abs(video_duration - verified_duration) > 0.01:
        fail("完整草稿与视频时长不一致。")
else:
    video_duration = verified_duration
request_id = str(job.get("requestId") or "")
score_hash = str(job.get("scoreSha256") or "")
if score_hash and not re.fullmatch(r"[0-9a-f]{64}", score_hash):
    fail("本地音乐草稿的来源校验值无效。")
project_name = str(job.get("projectName") or "幕谱配乐").strip() or "幕谱配乐"
song_title = (project_name[:50] + " 配乐编曲 " + job_id[:8]).strip()

report(
    "connecting",
    "使用已登录的 Suno.cn 网页，为已含旋律的完整音乐草稿添加伴奏。",
    progress=5,
    status="preparing",
    promptSha256=prompt_hash,
    draftSha256=draft_hash,
    verifiedDuration=verified_duration,
    videoDuration=video_duration,
    scoreSha256=score_hash or None,
    requestId=request_id,
)


def eval_js(expression):
    if "_mupu_wait_for_auth" in globals():
        _mupu_wait_for_auth()
    return js(expression)


def is_official_suno_url(url):
    if not isinstance(url, str):
        return False
    try:
        parsed = urlsplit(url)
        return (parsed.scheme == "https" and parsed.hostname == "www.suno.cn"
                and parsed.port in (None, 443)
                and not parsed.username and not parsed.password)
    except ValueError:
        return False


def require_owned_suno_page():
    tab = current_tab()
    if (tab.get("targetId") != known_tab_id
            or not is_official_suno_url(tab.get("url"))
            or not is_official_suno_url(eval_js("location.href"))):
        fail("本任务页已离开 https://www.suno.cn；禁止上传或创作。")
    return tab


def current_owned_suno_tab():
    tab = current_tab()
    return tab if (tab.get("targetId") == known_tab_id
                   and is_official_suno_url(tab.get("url"))) else None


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
      const r = e.getBoundingClientRect(); const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,
        hit:hit===e||e.contains(hit)}; })()""" % json.dumps(selector)
    box = eval_js(expression)
    if not box or box["w"] < 1 or box["h"] < 1 or not box["hit"]:
        raise RuntimeError("Suno 控件不可见: " + selector)
    click_at_xy(box["x"], box["y"])


def click_label(selector, label):
    options = eval_js("[...document.querySelectorAll(%s)].map(e=>e.textContent.trim())" %
                      json.dumps(selector)) or []
    positions = [i for i, text in enumerate(options) if text == label]
    if len(positions) != 1:
        raise RuntimeError("Suno 控件文案不唯一或缺失: " + label)
    position = positions[0]
    root = cdp("DOM.getDocument")["root"]["nodeId"]
    nodes = cdp("DOM.querySelectorAll", nodeId=root, selector=selector)["nodeIds"]
    cdp("DOM.scrollIntoViewIfNeeded", nodeId=nodes[position])
    box = eval_js("""(() => {const e=[...document.querySelectorAll(%s)][%d];
      const r=e.getBoundingClientRect(); const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,
        hit:hit===e||e.contains(hit)};})()""" % (json.dumps(selector), position))
    if not box or not box["hit"] or box["w"] < 1 or box["h"] < 1:
        raise RuntimeError("Suno 控件无法点击: " + label)
    click_at_xy(box["x"], box["y"])


def fill_selector(selector, value):
    click_selector(selector)
    cdp("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA",
        modifiers=2, windowsVirtualKeyCode=65, nativeVirtualKeyCode=65)
    cdp("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA",
        modifiers=2, windowsVirtualKeyCode=65, nativeVirtualKeyCode=65)
    cdp("Input.insertText", text=value)
    actual = eval_js("document.querySelector(%s)?.value" % json.dumps(selector))
    if actual != value:
        raise RuntimeError("Suno 输入框未完整保留指定内容: " + selector)


def exact_ack(path, attempt_id, stage):
    ack = read_json(path)
    return bool(isinstance(ack, dict) and ack.get("id") == job_id
                and ack.get("attemptId") == attempt_id and ack.get("stage") == stage
                and ack.get("attempted") is True)


def form_state():
    return eval_js("""({mode:document.querySelector('.model-select-item.active')?.textContent.trim(),
      operation:[...document.querySelectorAll('.refer-operation-chip.is-active')].map(e=>e.textContent.trim()),
      source:document.querySelector('.refer-audio-title')?.textContent.trim(),
      sourceDuration:document.querySelector('.refer-audio-duration')?.textContent.trim(),
      whole:document.querySelector('.refer-whole-hint')?.textContent.trim(),
      pure:document.querySelector('.custom-pure-left input[role=switch]')?.getAttribute('aria-checked'),
      title:document.querySelector('input[placeholder="请输入歌曲名称"]')?.value,
      prompt:document.querySelector('textarea[placeholder="请输入音乐风格"]')?.value,
      durationVisible:!!document.querySelector('.suno-duration-control'),
      durationValue:document.querySelector('input[aria-label="音乐时长（秒）"]')?.value,
      fee:document.querySelector('.create-btn')?.textContent.trim(),
      createDisabled:document.querySelector('.create-btn')?.disabled})""")


def close_upload_metadata():
    """Discard upload recognition; it must never replace the picture's style."""
    require_owned_suno_page()
    target = eval_js("""(() => {
      const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
      const dialogs=[...document.querySelectorAll('[role=dialog],.el-dialog')]
        .filter(e=>visible(e)&&e.innerText.includes('回填上传音频的信息'));
      if (!dialogs.length) return null;
      if (dialogs.length!==1) return {ambiguous:true};
      const buttons=[...dialogs[0].querySelectorAll('button,[role=button]')]
        .filter(e=>visible(e)&&e.textContent.trim()==='关闭'&&!e.disabled);
      if (buttons.length!==1) return {ambiguous:true};
      const e=buttons[0],r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      const hit=document.elementFromPoint(x,y);
      return {x,y,blocked:hit!==e&&!e.contains(hit)};
    })()""")
    if target is None:
        return False
    if target.get("ambiguous") or target.get("blocked"):
        fail("上传识别信息弹窗的关闭按钮不能唯一核验；没有回填歌词或风格。")
    click_at_xy(target["x"], target["y"])
    return True


def arrangement_controls_state():
    return eval_js("""(() => {
      const value=label=>{const e=document.querySelector('[role=slider][aria-label="'+label+'"]');
        return e?Number(e.getAttribute('aria-valuenow')):null;};
      const diversity=document.querySelector('[role=slider][aria-label="多样性"]');
      return {modelVersion:document.querySelector('.suno-model-select .el-select__placeholder')?.innerText.trim()||'',
        audioReference:value('音频参考度'),styleReference:value('风格参考度'),weirdness:value('怪异参考度'),
        maxMode:document.querySelector('input[role=switch][aria-label="最大模式"]')?.getAttribute('aria-checked'),
        diversity:value('多样性'),
        diversityLabel:diversity?.closest('.el-slider')?.parentElement?.parentElement?.innerText||''};
    })()""")


def press_control_key(key, code):
    cdp("Input.dispatchKeyEvent", type="keyDown", key=key, code=key,
        windowsVirtualKeyCode=code, nativeVirtualKeyCode=code)
    cdp("Input.dispatchKeyEvent", type="keyUp", key=key, code=key,
        windowsVirtualKeyCode=code, nativeVirtualKeyCode=code)


def set_arrangement_slider(label, target):
    selector = '[role=slider][aria-label=' + json.dumps(label, ensure_ascii=False) + ']'
    details = eval_js("""(() => {const all=document.querySelectorAll(%s);if(all.length!==1)return null;
      const e=all[0];return {min:Number(e.getAttribute('aria-valuemin')),
        max:Number(e.getAttribute('aria-valuemax')),value:Number(e.getAttribute('aria-valuenow')),
        disabled:e.getAttribute('aria-disabled')};})()""" % json.dumps(selector))
    if (not details or details.get("disabled") != "false"
            or not details["min"] <= target <= details["max"]):
        fail("Suno 高级参数不可用: " + label)
    read = lambda: eval_js("Number(document.querySelector(%s)?.getAttribute('aria-valuenow'))" % json.dumps(selector))
    if abs(details["value"] - target) < 0.000001:
        return
    node = node_for(selector)
    cdp("DOM.scrollIntoViewIfNeeded", nodeId=node)
    cdp("DOM.focus", nodeId=node)
    if target == details["max"]:
        press_control_key("End", 35)
    else:
        press_control_key("Home", 36)
        wait_until(lambda: read() == details["min"], 3, "高级参数未归位: " + label)
        if target != details["min"]:
            press_control_key("ArrowRight", 39)
            first = wait_until(lambda: read() if read() > details["min"] else None,
                               3, "高级参数未响应键盘调整: " + label)
            step = first - details["min"]
            steps = (target - details["min"]) / step
            if abs(steps - round(steps)) > 0.000001 or not 1 <= round(steps) <= 100:
                fail("高级参数步长无法精确到达目标: " + label)
            for _ in range(int(round(steps)) - 1):
                press_control_key("ArrowRight", 39)
    wait_until(lambda: abs(read() - target) < 0.000001, 3, "高级参数未保留指定值: " + label)


def verify_arrangement_controls(controls):
    if (not isinstance(controls, dict) or not re.match(r"^苏诺V6(?:\s|[（(]|$)", controls.get("modelVersion", ""))
            or controls.get("maxMode") != "false"
            or any(controls.get(key) != value for key, value in ARRANGEMENT_CONTROLS.items() if key != "maxMode")
            or "关闭" not in controls.get("diversityLabel", "")):
        fail("Suno 预演生成参数与已设定的 30/100/60、最大模式和多样性关闭不一致。")


def configure_arrangement_controls():
    close_upload_metadata()
    if eval_js("document.querySelector('.custom-layout__advanced-trigger')?.getAttribute('aria-expanded')") != "true":
        click_selector(".custom-layout__advanced-trigger")
    maximum = arrangement_controls_state().get("maxMode")
    if maximum == "true":
        click_selector('.el-switch:has(input[role=switch][aria-label="最大模式"]) .el-switch__core')
    elif maximum != "false":
        fail("Suno 最大模式开关无法核验。")
    for label, key in (("音频参考度", "audioReference"), ("风格参考度", "styleReference"),
                       ("怪异参考度", "weirdness"), ("多样性", "diversity")):
        set_arrangement_slider(label, ARRANGEMENT_CONTROLS[key])
    controls = arrangement_controls_state()
    verify_arrangement_controls(controls)
    return controls


def set_duration(seconds):
    if eval_js("document.querySelector('.custom-pure-left input[role=switch]')?.getAttribute('aria-checked')") != "false":
        raise RuntimeError("指定时长前须处于纯音乐关闭的可见状态。")
    if not eval_js("!!document.querySelector('.suno-duration-control')"):
        raise RuntimeError("Suno 未显示指定时长控件。")
    checked = eval_js("document.querySelector('.suno-duration-control .el-checkbox')?.classList.contains('is-checked')")
    if not checked:
        click_selector(".suno-duration-control .el-checkbox")
    selector = 'input[aria-label="音乐时长（秒）"]'
    fill_selector(selector, str(seconds))
    cdp("Input.dispatchKeyEvent", type="keyDown", key="Tab", code="Tab", windowsVirtualKeyCode=9)
    cdp("Input.dispatchKeyEvent", type="keyUp", key="Tab", code="Tab", windowsVirtualKeyCode=9)
    value = eval_js("document.querySelector(%s)?.value" % json.dumps(selector))
    slider = eval_js("document.querySelector('.suno-duration-control [role=slider]')?.getAttribute('aria-valuenow')")
    checked = eval_js("document.querySelector('.suno-duration-control .el-checkbox')?.classList.contains('is-checked')")
    if value != str(seconds) or slider != str(seconds) or checked is not True:
        raise RuntimeError("Suno 指定时长未稳定保持在目标秒数。")


def source_duration_ok(display):
    match = re.fullmatch(r"00:00 / (\d{1,2}):(\d{2})", display or "")
    if not match:
        return False
    seconds = int(match.group(1)) * 60 + int(match.group(2))
    return abs(seconds - verified_duration) <= 1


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
    return eval_js("""[...document.querySelectorAll('.create-list-scroll .song-item')]
      .map((e, index) => ({index, title:e.querySelector('.song-title')?.textContent.trim()||'',
      date:e.querySelector('.song-meta')?.textContent.trim()||'',
      prompt:e.querySelector('.song-tags')?.textContent.trim()||'',
      duration:e.querySelector('.duration-tag')?.textContent.trim()||'',
      art:(e.querySelector('.song-content img')?.getAttribute('src')||'').split('?')[0],
      playable:!!e.querySelector('.audio_play_btn'),
      disabled:!!e.querySelector('.song-content.is-disabled'),
      text:e.innerText.slice(0,350)}))""") or []


def card_signature(card):
    # Duration can change on an old in-progress card. It must not make that
    # pre-existing card look like a result of this submission.
    # A Suno pair normally shares title, timestamp and description. Its two
    # stable cover paths distinguish the cards without using mutable duration.
    return (card["title"], card["date"], card["prompt"], (card.get("art") or "").split('?')[0])


def baseline_card_summary(card):
    return {"title": card["title"], "date": card["date"],
            "art": (card.get("art") or "").split('?')[0],
            "promptSha256": hashlib.sha256(card["prompt"].encode("utf-8")).hexdigest()}


def card_time(card):
    try:
        return datetime.strptime(card["date"], "%Y-%m-%d %H:%M:%S")
    except (KeyError, TypeError, ValueError):
        return None


def new_result_cards(before, submitted_local):
    # Suno rewrites the description on generated cards, often translating it.
    # Attribute the two new tracks by their insertion above the pre-click first
    # card and by their creation times. Ambiguous changes stay unknown.
    require_owned_suno_page()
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
    if (any(card["title"] != song_title or card["disabled"] or not card["playable"]
            or not card["art"] or "/static/images/" in card["art"] for card in fresh)
            or fresh[0]["art"] == fresh[1]["art"]):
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


def ready_duration(duration):
    match = re.fullmatch(r"(\d{1,2}):(\d{2})", duration)
    return bool(match and int(match.group(1)) * 60 + int(match.group(2)) > 0)


def click_card_menu(index, expected_art):
    root = cdp("DOM.getDocument")["root"]["nodeId"]
    nodes = cdp("DOM.querySelectorAll", nodeId=root, selector=".create-list-scroll .song-item")["nodeIds"]
    if index >= len(nodes):
        raise RuntimeError("Suno 生成卡已移动，无法安全选择下载。")
    cdp("DOM.scrollIntoViewIfNeeded", nodeId=nodes[index])
    box = eval_js("""(() => { const card=[...document.querySelectorAll('.create-list-scroll .song-item')][%d];
      if (!card || (card.querySelector('.song-content img')?.getAttribute('src')||'').split('?')[0] !== %s)
        return null;
      const e=card.querySelector('.icon-more'); if (!e) return null; const r=e.getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (hit !== e && !e.contains(hit)) return null;
      return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,
        menuId:e.parentElement?.getAttribute('aria-controls')}; })()""" %
      (index, json.dumps(expected_art)))
    if not box or box["w"] < 1 or box["h"] < 1 or not box["menuId"]:
        raise RuntimeError("Suno 下载菜单不可见。")
    click_at_xy(box["x"], box["y"])
    return box["menuId"]


def download_card(card):
    require_owned_suno_page()
    card_key = hashlib.sha256(card["art"].encode("utf-8")).hexdigest()[:16]
    download_dir = work_dir / "suno-downloads" / card_key
    download_dir.mkdir(parents=True, exist_ok=True)
    baseline = {p.name for p in download_dir.iterdir() if p.is_file()}
    cdp("Page.setDownloadBehavior", behavior="allow", downloadPath=str(download_dir))
    try:
        current = [c for c in cards() if c["art"] == card["art"]
                   and c["title"] == card["title"] and c["date"] == card["date"]
                   and c["playable"] and not c["disabled"]]
        if len(current) != 1:
            raise RuntimeError("无法唯一定位本次 Suno 作品卡，已停止下载。")
        menu_id = click_card_menu(current[0]["index"], card["art"])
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
        require_owned_suno_page()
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


def prepare_custom_form():
    wait_until(lambda: eval_js("document.querySelectorAll('.model-select-item').length >= 3"),
               APP_TIMEOUT, "Suno.cn 创作页面没有加载完成；可能需要手动登录。")
    if eval_js("document.querySelector('.model-select-item.active')?.textContent.trim()") != "自定义模式":
        click_label(".model-select-item", "自定义模式")
    wait_until(lambda: eval_js("document.querySelector('.model-select-item.active')?.textContent.trim() === '自定义模式'"),
               8, "无法切换到自定义模式。")
    model_version = arrangement_controls_state().get("modelVersion", "")
    if not re.match(r"^苏诺V6(?:\s|[（(]|$)", model_version):
        fail("Suno 预演流程需要苏诺V6；当前模型版本无法核验，已停止在付费上传前。")
    if eval_js("document.querySelector('.custom-layout__advanced-trigger')?.getAttribute('aria-expanded')") != "true":
        click_selector(".custom-layout__advanced-trigger")
    wait_until(lambda: eval_js("document.querySelector('.custom-layout__advanced-trigger')?.getAttribute('aria-expanded') === 'true'"),
               8, "无法展开高级设置。")
    if eval_js("[...document.querySelectorAll('.refer-operation-chip.is-active')].map(e=>e.textContent.trim()).join()") != "添加伴奏":
        click_label(".refer-operation-chip", "添加伴奏")
    if eval_js("[...document.querySelectorAll('.refer-operation-chip.is-active')].map(e=>e.textContent.trim()).join()") != "添加伴奏":
        fail("未选中添加伴奏。")
    source_hint = eval_js("document.querySelector('.refer-operation-card')?.innerText") or ""
    if "上传音频支持 20 到 480 秒" not in source_hint:
        fail("Suno 添加伴奏上传时长说明与验证时不同。")
    style_selector = 'textarea[placeholder="请输入音乐风格"]'
    max_length = eval_js("document.querySelector(%s)?.maxLength" % json.dumps(style_selector))
    prompt_utf16_length = len(prompt.encode("utf-16-le")) // 2
    if max_length is None or (max_length >= 0 and prompt_utf16_length > max_length):
        fail("Suno 音乐风格输入框长度限制低于完整提示词，已停止在付费上传前。")
    fill_selector(style_selector, prompt)
    if form_state()["prompt"] != prompt:
        fail("Suno 音乐风格未完整读回，已停止在付费上传前。")
    report("form_preflight", "已核对自定义模式、添加伴奏和完整提示词的输入容量。",
           progress=20, status="preparing", styleMaxLength=max_length,
           promptLength=len(prompt), promptUtf16Length=prompt_utf16_length, operation="添加伴奏")


def preflight_upload_dialog():
    """Open and inspect the free chooser before any receipt or file selection."""
    require_owned_suno_page()
    click_selector(".refer-upload-action")
    wait_until(lambda: eval_js("document.querySelectorAll('input[type=file]').length === 2"),
               8, "Suno 上传类型弹窗未打开。")
    upload_choices = eval_js("""[...document.querySelectorAll('input[type=file]')]
      .map(e=>({label:e.parentElement?.innerText.trim()||'',accept:e.getAttribute('accept')||''}))""")
    dialog_text = eval_js("""[...document.querySelectorAll('[role=dialog]')]
      .filter(e=>e.getBoundingClientRect().width>0).map(e=>e.innerText).join('\\n')""") or ""
    expected_accept = ".mp3,.MP3,.wav,.WAV,.m4a,.M4A,.aac,.AAC"
    if (len(upload_choices) != 2 or upload_choices[0]["label"] != "普通上传"
            or upload_choices[1]["label"] != "兼容性优化上传（20积分）"
            or any(choice["accept"] != expected_accept for choice in upload_choices)
            or "需额外支付20积分进行处理" not in dialog_text
            or "失败则不扣费" not in dialog_text):
        fail("兼容性优化上传的文件输入或费用文案发生变化；未上传。")
    require_owned_suno_page()
    report("upload_preflight", "已核对上传弹窗、音频格式与兼容性处理费用；尚未选择文件。",
           progress=24, status="preparing", uploadDialogVerified=True)


def upload_compatibility_once():
    preflight_upload_dialog()
    upload_attempt_id = "upload-" + uuid.uuid4().hex
    receipt = {"id": job_id, "requestId": request_id, "attemptId": upload_attempt_id,
               "stage": "compatibility_upload_reserved", "status": "unknown",
               "attempted": True, "clickIssued": False,
               "paidAction": "兼容性优化上传（20积分）", "tabId": known_tab_id,
               "sourcePath": str(draft_path), "sourceSha256": draft_hash,
               "sourceDurationSeconds": verified_duration,
               "sourceBytes": draft_path.stat().st_size, "promptSha256": prompt_hash,
               "scoreSha256": score_hash or None,
               "mode": "自定义模式", "operation": "添加伴奏",
               "createdAt": datetime.now(timezone.utc).isoformat()}
    atomic_json(upload_receipt_path, receipt)
    state["attempted"] = True
    report("compatibility_upload_reserved", "已持久化唯一兼容性优化上传收据，等待桌面程序确认。",
           progress=25, status="unknown", receipt=receipt, attempted=True,
           compatibilityUploadAttempted=True, uploadAttemptId=upload_attempt_id,
           uploadClickIssued=False)
    wait_until(lambda: exact_ack(upload_ack_path, upload_attempt_id, "compatibility_upload"),
               30, "桌面程序未确认已持久化上传尝试；未选择文件。")
    require_owned_suno_page()
    current_choices = eval_js("""[...document.querySelectorAll('input[type=file]')]
      .map(e=>e.parentElement?.innerText.trim()||'')""")
    if current_choices != ["普通上传", "兼容性优化上传（20积分）"]:
        fail("确认期间上传弹窗发生变化；禁止上传。")
    if hashlib.sha256(draft_path.read_bytes()).hexdigest() != draft_hash:
        fail("确认期间草稿 WAV 内容发生变化；禁止上传。")
    root = cdp("DOM.getDocument", depth=-1, pierce=True)["root"]["nodeId"]
    nodes = cdp("DOM.querySelectorAll", nodeId=root, selector="input[type=file]")["nodeIds"]
    if len(nodes) != 2:
        fail("兼容性上传文件输入数量发生变化；禁止上传。")
    backend_node = cdp("DOM.describeNode", nodeId=nodes[1])["node"]["backendNodeId"]
    require_owned_suno_page()
    receipt.update({"stage": "compatibility_upload_issued", "clickIssued": True,
                    "issuedAt": datetime.now(timezone.utc).isoformat()})
    atomic_json(upload_receipt_path, receipt)
    report("compatibility_upload_issued", "仅一次兼容性优化上传操作已记录，正在上传完整音乐草稿。",
           progress=30, status="unknown", receipt=receipt, uploadClickIssued=True)
    require_owned_suno_page()
    cdp("DOM.setFileInputFiles", files=[str(draft_path)], backendNodeId=backend_node)
    return wait_for_uploaded_source(receipt)


def wait_for_uploaded_source(receipt):
    """Observe the already submitted upload; missing UI fields mean still waiting."""
    deadline = time.monotonic() + UPLOAD_TIMEOUT
    last_update = 0
    while time.monotonic() < deadline:
        require_owned_suno_page()
        close_upload_metadata()
        selection = eval_js("""({title:document.querySelector('.refer-audio-title')?.textContent.trim()||'',
          duration:document.querySelector('.refer-audio-duration')?.textContent.trim()||'',
          whole:document.querySelector('.refer-whole-hint')?.textContent.trim()||'',
          playable:!!document.querySelector('.refer-audio-play'),
          sourceText:document.querySelector('.refer-operation-card')?.innerText||''})""") or {}
        if (selection.get("title") == draft_path.name and selection.get("playable")
                and source_duration_ok(selection.get("duration"))
                and "整首歌曲" in (selection.get("whole") or "")
                and "添加伴奏" in (selection.get("whole") or "")):
            receipt.update({"stage": "compatibility_upload_bound", "status": "confirmed",
                            "boundSource": selection["title"],
                            "boundDuration": selection["duration"],
                            "boundWholeSource": True,
                            "confirmedAt": datetime.now(timezone.utc).isoformat()})
            atomic_json(upload_receipt_path, receipt)
            report("compatibility_upload_bound", "草稿 WAV 已绑定为整首添加伴奏对象。",
                   progress=40, status="unknown", receipt=receipt,
                   boundSource=selection["title"], boundDuration=selection["duration"])
            return receipt
        if "文件检测失败" in (selection.get("sourceText") or "") or "上传失败" in (selection.get("sourceText") or ""):
            fail("兼容性优化上传页面报告失败；不重复上传，也不创建歌曲。")
        if time.monotonic() - last_update > 10:
            report("compatibility_upload_waiting", "正在等待 Suno 完成一次兼容性优化上传。",
                   progress=34, status="unknown", receipt=receipt)
            last_update = time.monotonic()
        time.sleep(2)
    fail("兼容性优化上传超时；结果未知，禁止重试。")


def ready_arrangement_form():
    close_upload_metadata()
    form = form_state()
    if (form["mode"] != "自定义模式" or form["operation"] != ["添加伴奏"]
            or form["source"] != draft_path.name
            or not source_duration_ok(form["sourceDuration"])
            or "整首歌曲" not in (form["whole"] or "")):
        fail("上传后的添加伴奏处理对象与冻结草稿不一致。")
    fill_selector('input[placeholder="请输入歌曲名称"]', song_title)
    fill_selector('textarea[placeholder="请输入音乐风格"]', prompt)
    if form_state()["pure"] == "true":
        click_selector(".custom-pure-left .el-switch__core")
    set_duration(target_seconds)
    click_selector(".custom-pure-left .el-switch__core")
    controls = configure_arrangement_controls()
    form = form_state()
    if (form["mode"] != "自定义模式" or form["operation"] != ["添加伴奏"]
            or form["source"] != draft_path.name
            or not source_duration_ok(form["sourceDuration"])
            or "添加伴奏" not in (form["whole"] or "")
            or form["pure"] != "true" or form["title"] != song_title
            or form["prompt"] != prompt or form["durationVisible"] or form["createDisabled"]):
        fail("生成前的源音频、纯音乐或提示词核对失败；尚未提交 BGM 生成。")
    if not valid_creation_fee(form["fee"]):
        fail("Suno 生成按钮费用或状态与预期不一致；没有点击生成。")
    form["generationParameters"] = controls
    report("ready", "已核对整首草稿、纯音乐、完整提示词和两首/10积分。",
           progress=45, status="unknown", title=song_title,
           durationSetBeforePure=target_seconds,
           durationSettingApproximate=True,
           durationApplicability="unknown while pure music true",
           createLabel=form["fee"], generationParameters=controls)
    return form


def collect_results(before, submitted_local, receipt):
    # Completed cards need not display a duration badge. Download first; the
    # desktop verifies the real decoded duration before accepting any BGM.
    deadline = time.monotonic() + RESULT_TIMEOUT
    selected = None
    last_update = 0
    while time.monotonic() < deadline:
        matching = new_result_cards(before, submitted_local)
        if len(matching) == 2:
            selected = matching
            receipt.update({"stage": "result_ready", "status": "confirmed",
                            "resultCards": [{key: card[key] for key in
                                             ("title", "date", "duration", "art")}
                                            for card in selected]})
            atomic_json(generation_receipt_path, receipt)
            report("result_ready", "按提交前作品卡基线和各自缩略图定位两张新作品。",
                   progress=80, status="accepted", receipt=receipt)
            break
        if time.monotonic() - last_update > 20:
            report("waiting_result", "等待 Suno 生成与作品卡；不重复点击创作。",
                   progress=65, status="unknown", receipt=receipt)
            last_update = time.monotonic()
        time.sleep(POLL_SECONDS)
    if selected is None:
        fail("未能唯一识别本次两张完成作品卡；请在原任务页核对，禁止重提。")

    candidates = []
    for card in selected:
        audio_path = download_card(card)
        digest = hashlib.sha256(audio_path.read_bytes()).hexdigest()
        candidates.append({"path": str(audio_path.resolve()),
                           "filename": audio_path.name, "title": card["title"],
                           "duration": card["duration"], "artPath": card["art"],
                           "bytes": audio_path.stat().st_size, "sha256": digest})
    if (len({item["path"] for item in candidates}) != 2
            or len({item["sha256"] for item in candidates}) != 2):
        fail("两张新卡下载文件无法唯一对应；原任务页已保留。")
    result = {"path": candidates[0]["path"], "filename": candidates[0]["filename"],
              "candidates": candidates, "receipt": receipt,
              "promptSha256": prompt_hash, "draftSha256": draft_hash,
              "exactDurationNeedsVerification": True}
    atomic_json(result_path, result)
    report("complete", "两首候选音轨已下载；幕谱将逐首核验真实时长与音画节奏。",
           progress=100, status="complete", receipt=receipt,
           downloadedPath=candidates[0]["path"], candidates=candidates)
    return result


try:
    known_tab_id = state.get("tabId") if state.get("tabOwnerJobId") == job_id else None
    matching_tab = next((tab for tab in list_tabs()
                         if tab.get("targetId") == known_tab_id
                         and is_official_suno_url(tab.get("url"))), None)
    if matching_tab:
        switch_tab(known_tab_id)
    else:
        known_tab_id = new_tab(SITE_URL)
    report("page_opening", "已取得本任务独立 Suno.cn 页签。", progress=10,
           status="preparing", tabId=known_tab_id, tabOwnerJobId=job_id)
    focus_browser(True)
    try:
        wait_for_load()
        tab = wait_until(current_owned_suno_tab,
                         APP_TIMEOUT, "本任务页未导航到 https://www.suno.cn。")
        require_owned_suno_page()
        report("page_open", "已连接到本任务独立 Suno.cn 页签。", progress=12,
               status="preparing", pageUrl=tab["url"])
        prepare_custom_form()
        if dry_run:
            preflight_upload_dialog()
            report("ready", "无付费预检通过，已核对上传弹窗；未选择文件、上传音频或点击创作。",
                   progress=24, status="ready", dryRun=True, uploadDialogVerified=True)
            raise SystemExit(0)

        upload_receipt = upload_compatibility_once()
        form = ready_arrangement_form()
        require_owned_suno_page()
        before = cards()
        if before and sum(card_signature(card) == card_signature(before[0]) for card in before) != 1:
            fail("提交前首张作品卡不能作为唯一基线。")
        generation_attempt_id = "generation-" + uuid.uuid4().hex
        receipt = {"id": job_id, "requestId": request_id,
                   "attemptId": generation_attempt_id, "stage": "generation_reserved",
                   "status": "unknown", "attempted": True, "clickIssued": False,
                   "tabId": known_tab_id, "pageUrl": current_tab().get("url"),
                   "sourcePath": str(draft_path), "sourceSha256": draft_hash,
                   "sourceDurationSeconds": verified_duration,
                   "sourceBoundTitle": draft_path.name,
                   "sourceBoundDuration": form["sourceDuration"],
                   "sourceRange": "整首歌曲", "mode": "自定义模式",
                   "operation": "添加伴奏", "pureMusic": True,
                   "durationSetSecondsBeforePure": target_seconds,
                   "durationSettingApproximate": True,
                   "durationVisibleAtSubmit": False,
                   "durationApplicability": "unknown while pure music true",
                   "title": song_title, "promptSha256": prompt_hash,
                   "scoreSha256": score_hash or None,
                   "promptLength": len(prompt), "feeObserved": form["fee"],
                   "generationParameters": form["generationParameters"],
                   "uploadAttemptId": upload_receipt["attemptId"],
                   "beforeCardCount": len(before),
                   "beforeCardSignatures": [baseline_card_summary(card) for card in before[:2]],
                   "createdAt": datetime.now(timezone.utc).isoformat()}
        atomic_json(generation_receipt_path, receipt)
        report("generation_reserved", "已持久化唯一创作尝试，等待桌面程序确认。",
               progress=50, status="unknown", receipt=receipt, attempted=True,
               generationAttempted=True, generationAttemptId=generation_attempt_id,
               generationClickIssued=False)
        wait_until(lambda: exact_ack(generation_ack_path, generation_attempt_id, "generation"),
                   30, "桌面程序未确认已持久化创作尝试；未点击创作。")
        require_owned_suno_page()
        latest = form_state()
        keys = ("mode", "operation", "source", "sourceDuration", "whole",
                "pure", "title", "prompt", "durationVisible", "fee", "createDisabled")
        if (any(latest[key] != form[key] for key in keys)
                or arrangement_controls_state() != form["generationParameters"]):
            fail("桌面确认期间创作表单发生变化；禁止点击。")
        latest_cards = cards()
        if [card_signature(card) for card in latest_cards] != [card_signature(card) for card in before]:
            fail("桌面确认期间作品卡基线发生变化；禁止点击。")
        require_owned_suno_page()
        receipt.update({"stage": "generation_issued", "clickIssued": True,
                        "issuedAt": datetime.now(timezone.utc).isoformat()})
        atomic_json(generation_receipt_path, receipt)
        report("generation_issued", "唯一创作点击即将执行；如中断保持未知，不重试。",
               progress=55, status="unknown", receipt=receipt,
               generationClickIssued=True)
        require_owned_suno_page()
        click_selector(".create-btn")
        submitted_local = datetime.now()
        receipt.update({"stage": "waiting_result", "submittedAt": datetime.now(timezone.utc).isoformat(),
                        "status": "submitted_unconfirmed"})
        atomic_json(generation_receipt_path, receipt)
        report("waiting_result", "已点击一次创作，等待本次新增的两张作品卡。",
               progress=60, status="unknown", receipt=receipt)

        collect_results(before, submitted_local, receipt)
    finally:
        focus_browser(False)
except SystemExit:
    raise
except Exception as exc:
    attempted = bool(state.get("attempted"))
    report("needs_review" if attempted else "failed", str(exc),
           status="unknown" if attempted else "failed")
    raise
