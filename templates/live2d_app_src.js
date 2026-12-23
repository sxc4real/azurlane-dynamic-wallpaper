import { Application, Ticker } from 'pixi.js'
import { Live2DModel } from 'pixi-live2d-display-lipsyncpatch/cubism4'

// 布局统一模块由 wallpaper-layout.js 注入 window.WallpaperLayout
const WL = window.WallpaperLayout

// pixi.js v7 单包已自动注册 TickerPlugin 与 interaction 插件，无需手动 registerPlugin；
// Live2DModel 的 autoUpdate 需要知道用哪个 Ticker。
Live2DModel.registerTicker(Ticker)

let model = null
let app = null
let initW = 0
let initH = 0
let contentBounds = null
let scale = 100
let ox = 0
let oy = 0
let alignment = 'center'
let meta = null
let lastMotionLabel = ''
let forceLoop = null // null=按动作自带 Meta.Loop；true/false=强制循环/播一次
let resumeOnFinish = false
// WE 面板开关（右侧属性面板）：语音开/关、开场动画开/关（login 播一次再回 idle）、
// 互动开/关（点击/拖拽等交互是否生效）、鼠标追踪开/关（视线/头部跟随鼠标）
let voiceOn = true
let subtitleOn = true
let introOn = true
let interactOn = true
let mouseTrackOn = true
let showHitAreas = false
let lastHitKey = ''
let shipL2dEntries = []
let fpsLimit = 60
let layoutControl = null
// 互动控制器（start() 内创建，提升为模块级以便 WE 面板实时切换）
let interaction = null
let hudPanel = null
let initialIdleLabel = ''

function updateHitOverlay() {
  const layer = document.getElementById('hit-overlay')
  if (!layer) return
  if (!showHitAreas || !model) {
    if (lastHitKey !== '') {
      layer.innerHTML = ''
      lastHitKey = ''
    }
    return
  }
  let rects = []
  try { rects = WL.l2dHitAreaRects(model, shipL2dEntries) || [] } catch (e) { rects = [] }
  const key = rects
    .map((r) => `${r.label}|${Math.round(r.rect.x)},${Math.round(r.rect.y)},${Math.round(r.rect.w)},${Math.round(r.rect.h)}`)
    .join(';')
  if (key === lastHitKey) return
  lastHitKey = key
  layer.innerHTML = ''
  for (const r of rects) {
    const el = document.createElement('div')
    el.className = 'hit-box hit-' + r.kind
    el.style.left = r.rect.x + 'px'
    el.style.top = r.rect.y + 'px'
    el.style.width = r.rect.w + 'px'
    el.style.height = r.rect.h + 'px'
    el.textContent = r.label
    layer.appendChild(el)
  }
}

function applyLayout() {
  if (!model || !initW || !initH) return
  const a = WL.anchor(alignment)
  const out = WL.l2dLayout(initW, initH, window.innerWidth, window.innerHeight, {
    scale,
    offsetX: ox,
    offsetY: oy,
    alignX: a.x,
    alignY: a.y,
    content: contentBounds,
  })
  model.scale.set(out.sx)
  model.position.set(out.x, out.y)
  updateHitOverlay()
}

// 鼠标追踪：鼠标移动时让角色视线/头部跟随（受 WE 面板「鼠标追踪」开关控制）
function onMouseMove(e) {
  if (!mouseTrackOn || layoutControl?.state.adjustSize || !model) return
  model.focus(e.clientX, e.clientY)
}

function stopVoiceAndSubtitle() {
  if (voiceAudio) {
    voiceAudio.pause()
    voiceAudio = null
  }
  hideSubtitle()
  if (hudPanel) hudPanel.setSubtitle('')
}

function resetToIdle() {
  stopVoiceAndSubtitle()
  if (interaction && typeof interaction.resetParams === 'function') interaction.resetParams()
  if (model) WL.resetL2DParams(model, false)
  const target = initialIdleLabel || (labelsHas('idle') ? 'idle' : (labelsHas('home') ? 'home' : lastMotionLabel))
  if (target) {
    lastMotionLabel = target
    playMotionByLabel(target, true, true, false)
  }
  if (showHitAreas) {
    lastHitKey = ''
    updateHitOverlay()
  }
}

function onWheelZoom(e) {
  if (!layoutControl || !layoutControl.state.adjustSize) return
  e.preventDefault()
  const factor = Math.pow(1.1, -e.deltaY / 100)
  layoutControl.setLayout({ scale: Math.round(WL.clampScale(scale * factor)) })
}

function syncInputMode() {
  const adjusting = !!layoutControl?.state.adjustSize
  if (interaction) interaction.setEnabled(interactOn && !adjusting)
  if (!mouseTrackOn || adjusting) {
    try {
      model?.internalModel?.focusController?.focus(0, 0, true)
    } catch (e) { /* 模型未就绪时忽略 */ }
  }
  const cv = document.getElementById('canvas')
  if (cv) cv.style.cursor = adjusting ? 'grab' : 'default'
  if (hudPanel) hudPanel.sync({ adjustSize: adjusting, interact: interactOn })
}

// 切换鼠标追踪：关闭时把视线/头部参数平滑归零（focusController 目标置 0，
// 参数累加量归零后恢复动画原本的姿态）
function setMouseTrack(on) {
  mouseTrackOn = on
  syncInputMode()
}

function applyFpsLimit(value) {
  const fps = Number(value)
  fpsLimit = Number.isFinite(fps) ? Math.min(200, Math.max(15, fps)) : 60
  if (app) app.ticker.maxFPS = fpsLimit
}

async function start() {
  const cfg = window.__L2D_CONFIG
  const init = window.__L2D_INIT || {}
  scale = WL.clampScale(init.scale != null ? init.scale : 100)
  ox = WL.clampOffset(init.ox != null ? init.ox : 0)
  oy = WL.clampOffset(init.oy != null ? init.oy : 0)
  alignment = init.alignment || 'center'
  layoutControl = WL.layoutController(document.getElementById('canvas'), {
    scale,
    offsetX: ox,
    offsetY: oy,
    alignment,
    storageKey: init.storageKey || '',
    onChange: (state) => {
      scale = state.scale
      ox = state.offsetX
      oy = state.offsetY
      alignment = state.alignment
      applyLayout()
    },
    onModeChange: () => {
      if (voiceAudio) {
        voiceAudio.pause()
        voiceAudio = null
      }
      hideSubtitle()
      syncInputMode()
    },
  })
  scale = layoutControl.state.scale
  ox = layoutControl.state.offsetX
  oy = layoutControl.state.offsetY
  alignment = layoutControl.state.alignment
  const wantAnim = init.anim || ''
  // 面板开关默认值来自导出内联 __L2D_INIT；WE 存储的覆盖值在首推里单独采纳
  voiceOn = init.voice !== false
  subtitleOn = init.subtitle !== false
  introOn = init.intro !== false
  interactOn = init.interact !== false
  mouseTrackOn = init.track !== false

  app = new Application({
    view: document.getElementById('canvas'),
    backgroundAlpha: 0,
    autoStart: true,
    resizeTo: window,
    antialias: true,
  })
  applyFpsLimit(fpsLimit)
  model = await Live2DModel.from(cfg.model, {
    autoUpdate: true,
    ticker: app.ticker,
    // 关闭库自带的鼠标追踪/命中（autoHitTest 会监听 pointermove 并自动 focus），
    // 改为自定义 mousemove 实现，以便 WE 面板「鼠标追踪」开关能实时开/关；
    // 自定义互动不依赖 pixi interaction，不受影响。
    // （0.5.0 起 autoInteract 拆分为 autoHitTest + autoFocus）
    autoHitTest: false,
    autoFocus: false,
  })
  model.anchor.set(0.5, 0.5)
  app.stage.addChild(model)
  // pixi-live2d-display 0.4.0 会忽略动作自带的 Loop 标志，动作播完会自动随机切 Idle 姿势。
  // 这里强制所有动作循环并禁用随机 Idle：壁纸只会一直播放当前动作。
  const motionManager = model.internalModel?.motionManager
  if (motionManager) {
    motionManager.groups.idle = '__none__'
    motionManager.on('motionStart', (group, index) => {
      const m = motionManager.motionGroups?.[group]?.[index]
      // 修复碧蓝部分 motion3.json 中 Parameter/PartOpacity 混排导致的曲线被静默跳过
      if (m) WL.normalizeL2DMotion(m)
      // 循环与否优先按动作自带 Meta.Loop；forceLoop 仅用于拖拽与 home
      const autoLoop = !!(m && m._motionData && m._motionData.loop)
      const loop = forceLoop !== null ? forceLoop : autoLoop
      if (m && typeof m.setIsLoop === 'function') {
        m.setIsLoop(loop)
        // 循环时禁止“循环重淡入”：Cubism SDK 在循环点会重置 fadeInStartTime
        //（_isLoopFadeIn 默认 true），fadeIn 权重瞬间归零再花 2 秒淡入，
        // 每循环一次就“顿一下回默认姿势再淡入”——这就是 idle 卡顿感的来源。
        // 关闭后循环点权重连续，达到 Spine 那种无缝衔接。
        if (typeof m.setIsLoopFadeIn === 'function') m.setIsLoopFadeIn(false)
        // 禁用动作淡入淡出（默认 idle 组 fadeIn 长达 2 秒）：权重恒 1，
        // idle 循环点与 login→idle 切换都立即生效，消除“渐停/淡入”的卡顿感
        //（Spine 的 loop 就是无 fade 直接循环）。
        if (typeof m.setFadeInTime === 'function') m.setFadeInTime(0)
        if (typeof m.setFadeOutTime === 'function') m.setFadeOutTime(0)
      }
      // 只回退“显式要求播一次”的动作（头/身/特反应、进场 login）：
      // 数据自带的 Loop 不影响回退决策，保证 idle 区域点击（强制循环）不自动跳回。
      resumeOnFinish = forceLoop === false
    })
    motionManager.on('motionFinish', () => {
      if (resumeOnFinish) {
        resumeOnFinish = false
        // 过渡动作（如 touch_idle19 → idle19）播完切入目标待机时保留过渡产生的参数状态
        if (lastMotionLabel) playMotionByLabel(lastMotionLabel, false, null, true)
      }
    })
  }
  app.ticker.add(() => {
    if (showHitAreas && model) updateHitOverlay()
  })
  const _shipEntries = Array.isArray(window.__L2D_SHIP_CFG?.entries) ? window.__L2D_SHIP_CFG.entries : []
  shipL2dEntries = _shipEntries
  // 碧蓝 model3.json 无 HitAreas，注入 moc3 自带的官方命中部件及 ship_l2d 配置引用的命中区
  WL.setupL2DHitAreas(model, shipL2dEntries)
  initW = model.width
  initH = model.height
  contentBounds = WL.measureL2DContent(model)
  // 用同上下文 alpha 像素扫描精准剔除画布内透明留白与羽化边（先留出出血余量防裁切贴边），
  // 再重新应用 Cover 布局，保证横屏 Live2D 与 Spine 均 100% 铺满视口。
  try {
    const bw = Math.max(1, contentBounds ? contentBounds.width : initW)
    const bh = Math.max(1, contentBounds ? contentBounds.height : initH)
    if (bw / bh >= 1.25) {
      const cw = window.innerWidth
      const ch = window.innerHeight
      const tmpCx = contentBounds ? contentBounds.centerX : 0
      const tmpCy = contentBounds ? contentBounds.centerY : 0
      const gl = app.renderer && app.renderer.gl
      const factors = [0.65, 0.42]
      for (let fi = 0; fi < factors.length && gl; fi++) {
        const tmpSx = Math.min(cw / bw, ch / bh) * factors[fi]
        model.scale.set(tmpSx)
        model.position.set(cw / 2 - tmpCx * tmpSx, ch / 2 + tmpCy * tmpSx)
        app.render()
        const glW = gl.drawingBufferWidth, glH = gl.drawingBufferHeight
        const rect = WL.scanOpaqueRect(gl, glW, glH, 200, 4, { minCoverage: 0.5 })
        if (!rect) break
        const clipped = rect.minX <= 1 || rect.maxX >= glW - 2 || rect.minY <= 1 || rect.maxY >= glH - 2
        if (clipped) {
          // 仍贴边说明存在超大黑边遮罩（如 nuomandi_2 的 jiezhihuan*）：放弃覆盖，保留逻辑画布框
          if (fi < factors.length - 1) continue
          break
        }
        const dprX = glW / Math.max(1, cw)
        const dprY = glH / Math.max(1, ch)
        const sMinX = rect.minX / dprX, sMaxX = rect.maxX / dprX
        const sMinY = rect.minY / dprY, sMaxY = rect.maxY / dprY
        // 反算回模型局部像素坐标（Y 向上，相对 model.position）
        const nw = (sMaxX - sMinX) / tmpSx
        const nh = (sMaxY - sMinY) / tmpSx
        const ncx = ((sMinX + sMaxX) / 2 - model.position.x) / tmpSx
        const ncy = -((sMinY + sMaxY) / 2 - model.position.y) / tmpSx
        if (nw > bw * 0.45 && nh > bh * 0.45) {
          contentBounds = { width: nw, height: nh, centerX: ncx, centerY: ncy }
        }
        break
      }
    }
  } catch (e) { /* 像素精修失败保留几何包围盒 */ }
  applyLayout()
  // 鼠标追踪：视线/头部跟随鼠标（pixi-live2d-display 的 model.focus 会按
  // 鼠标相对模型的方向驱动 ParamEyeBall/Angle/BodyAngle，与库内置行为一致）
  window.addEventListener('mousemove', onMouseMove)
  try {
    meta = await (await fetch(cfg.model)).json()
    // 进场目标：预览选中的动作优先，否则默认 idle/home/第一个
    const labels = []
    for (const g of Object.keys(meta.Motions || {})) {
      for (const it of meta.Motions[g] || []) {
        const stem = (it.File || '').split('/').pop().replace(/\.motion3\.json$/i, '')
        if (!labels.includes(stem)) labels.push(stem)
      }
    }
    const hasLogin = labels.includes('login')
    const hasIdle = labels.includes('idle')
    lastMotionLabel =
      (wantAnim && labels.includes(wantAnim))
        ? wantAnim
        : (hasIdle ? 'idle' : (labels[0] || ''))
    initialIdleLabel = lastMotionLabel
    // 迎宾：开场动画开着时先播一次 login（登入动作），播完自动切到 lastMotionLabel；
    // 关闭时直接播 idle（可在 WE 右侧面板开关，重启壁纸后按存储值生效）
    if (hasLogin && introOn) {
      playMotionByLabel('login', false, false)
      playVoice('login')
    }
    else if (lastMotionLabel) playMotionByLabel(lastMotionLabel)
  } catch (e) { /* 无动作不影响显示 */ }

// touch_idleN 区域点击 → 优先切到 Idle 组同名 idleN（渐进待机动画）；无同名则保持 touch_idleN
function idleRegionLabel(label) {
  const m = /^touch_idle(\d+)$/i.exec(label || '')
  if (!m) return label
  const n = parseInt(m[1], 10)
  const stemOf = (it) => (it.File || '').split('/').pop().replace(/\.motion3\.json$/i, '')
  const has = (l) => {
    const groups = Object.keys(meta.Motions || {})
    for (const g of groups) {
      if ((meta.Motions[g] || []).some((it) => stemOf(it) === l)) return true
    }
    return false
  }
  // 永远映射到 Idle 组动画（渐进待机）：同名 idleN 优先，无同名找最近的可用 idleN，
  // 绝不回退到 touch_idleN 短反应。
  if (has('idle' + n)) return 'idle' + n
  for (let d = 1; d <= 99; d++) {
    if (has('idle' + (n - d))) return 'idle' + (n - d)
    if (has('idle' + (n + d))) return 'idle' + (n + d)
  }
  return has('idle') ? 'idle' : label
}

// meta 里是否存在同名动作
function labelsHas(label) {
  if (!meta) return false
  const groups = Object.keys(meta.Motions || {})
  for (const g of groups) {
    if ((meta.Motions[g] || []).some((it) =>
      (it.File || '').split('/').pop().replace(/\.motion3\.json$/i, '') === label,
    )) return true
  }
  return false
}

// 壁纸端恒为互动模式：点击播 touch_*，按住拖动播 touch_drag*，松手恢复拖拽前动作。
// 互动开关（WE 面板「互动」）可整体关闭：interaction.setEnabled 内部已按 enabled 拦截事件。
interaction = WL.l2dInteraction(model, document.getElementById('canvas'), {
  shipL2d: shipL2dEntries,
  // 无 ship_l2d 规则的导出壁纸仅保留三部位点按；有官方规则时按 ship_l2d 驱动点击/拖拽/参数切换
  dragEnabled: shipL2dEntries.length > 0,
  getCurrentIdle: () => lastMotionLabel,
  // 还原游戏本体：仅固定部位（头/身/特殊）触发语音，TouchIdle 切换不重复播 main 台词
  playScene: (action, idleIdx) => {
    const sceneLabel = idleIdx > 0 ? 'idle' + idleIdx : 'idle'
    const hasScene = labelsHas(sceneLabel)
    const finalTarget = hasScene ? sceneLabel : lastMotionLabel
    const keepParams = idleIdx > 0
    if (action && /^touch_(head|body|special)$/i.test(action)) {
      playVoice(action)
    }
    if (action && action !== sceneLabel && labelsHas(action)) {
      lastMotionLabel = finalTarget
      playMotionByLabel(action, false, false, true)
    } else if (hasScene) {
      playMotionByLabel(sceneLabel, true, true, keepParams)
    } else if (action) {
      playMotionByLabel(action, false, false, true)
    }
  },
  // touch_* 只播不记录，拖拽结束恢复的还是拖拽前的动作
  play: (label, fromDrag) => {
    const isDrag = /^touch_drag/i.test(label || '')
    // idle 区域点击：先播一次 touch_idleN 短反应，播完自动跳转到 Idle 组动画并保持
    if (!fromDrag && /^touch_idle/i.test(label || '')) {
      const finalTarget = idleRegionLabel(label) // 最终保持的 Idle 组动画（idleN 或最近的）
      lastMotionLabel = finalTarget // 记录为当前：反应播完后的落点
      const hasReaction = labelsHas(label)
      if (hasReaction && finalTarget !== label) {
        // 先播短反应（播一次，不记录），finish 后 resumeOnFinish 自动切到 finalTarget 保持
        playMotionByLabel(label, false, false)
      } else {
        playMotionByLabel(finalTarget, true, true)
      }
      return
    }
    let target = label
    // 拖拽动作也记录为当前动画：松手后保持播放，直到下一次点击/拖动
    let record = fromDrag || (!fromDrag && !/^touch/i.test(label || ''))
    let forceLoopArg = null
    if (!fromDrag && /^touch_idle/i.test(label || '')) {
      // idleN 区域点击：切到 Idle 组同名 idleN 渐进动画并强制循环保持（保证不自动回退）
      target = idleRegionLabel(label)
      record = true
      forceLoopArg = true
    } else if (!fromDrag && /^touch_(head|body|special)$/i.test(label || '')) {
      // 头/身/特：一次性反应，播完由 resumeOnFinish 自动切回当前待机动画
      forceLoopArg = false
      playVoice(label) // 对应台词
    }
    // 拖拽期间强制循环；其余交给 forceLoopArg / 动作自带 Meta.Loop 决定
    playMotionByLabel(target, record, isDrag && fromDrag ? true : forceLoopArg)
  },
    dragLabels: l2dDragLabels,
    revert: () => playMotionByLabel(lastMotionLabel),
  })
  syncInputMode()
  const cvEl = document.getElementById('canvas')
  if (cvEl) cvEl.addEventListener('wheel', onWheelZoom, { passive: false })
  if (typeof WL.createHudPanel === 'function') {
    hudPanel = WL.createHudPanel({
      storageKey: (window.__L2D_INIT && window.__L2D_INIT.storageKey) || '',
      defaultCollapsed: true,
      dualForm: window.__dualActiveForm || '',
      onFormChange: typeof window.__dualSwitchForm === 'function' ? window.__dualSwitchForm : null,
      adjustSize: !!(layoutControl && layoutControl.state.adjustSize),
      interact: interactOn,
      hasVoice: !!VOICE_CFG,
      voice: voiceOn,
      subtitle: subtitleOn,
      showHitAreas,
      hasTrack: true,
      mouseTrack: mouseTrackOn,
      hasIntro: labelsHas('login'),
      intro: introOn,
      subtitleWho: window.__L2D_TITLE || SUBTITLE_WHO,
      onReset: resetToIdle,
      onChange: (key, val) => {
        if (key === 'adjustSize') {
          if (layoutControl) layoutControl.setAdjustSize(!!val)
        } else if (key === 'interact') {
          interactOn = !!val
          syncInputMode()
        } else if (key === 'voice') {
          voiceOn = !!val
          if (!voiceOn) stopVoiceAndSubtitle()
        } else if (key === 'subtitle') {
          subtitleOn = !!val
          if (!subtitleOn) hideSubtitle()
        } else if (key === 'showHitAreas') {
          showHitAreas = !!val
          lastHitKey = ''
          updateHitOverlay()
        } else if (key === 'mouseTrack') {
          setMouseTrack(!!val)
        } else if (key === 'intro') {
          introOn = !!val
        }
      },
    })
  }
}

// ---- 互动语音（导出壁纸内嵌 __L2D_VOICE）----
const VOICE_CFG = window.__L2D_VOICE || null
const VOICE_WORDS = (VOICE_CFG && VOICE_CFG.words && typeof VOICE_CFG.words === 'object') ? VOICE_CFG.words : {}
const SUBTITLE_WHO = String(window.__L2D_TITLE || '').split(' · ')[0] || ''
const WORDS_KEY = { touch_head: 'headtouch', touch_1: 'touch', touch_2: 'touch2', login: 'login', home: 'home' }
const WORDS_FALLBACK = {
  headtouch: ['headtouch', 'touch', 'touch2'],
  touch: ['touch', 'touch2', 'headtouch'],
  touch2: ['touch2', 'touch', 'headtouch'],
  login: ['login'],
  home: ['home'],
}
let voiceAudio = null
let subtitleTimer = 0

function showSubtitle(text) {
  if (hudPanel) hudPanel.setSubtitle(voiceOn ? (text || '') : '')
  const bar = document.getElementById('subtitle-bar')
  const whoEl = document.getElementById('subtitle-who')
  const txtEl = document.getElementById('subtitle-text')
  if (!bar || !txtEl) return
  clearTimeout(subtitleTimer)
  subtitleTimer = 0
  if (!subtitleOn || !voiceOn || !text) {
    bar.classList.add('hidden')
    return
  }
  if (whoEl) {
    whoEl.textContent = SUBTITLE_WHO
    whoEl.style.display = SUBTITLE_WHO ? 'inline-block' : 'none'
  }
  txtEl.textContent = text
  bar.classList.remove('hidden')
}

function hideSubtitle() {
  clearTimeout(subtitleTimer)
  subtitleTimer = 0
  const bar = document.getElementById('subtitle-bar')
  if (bar) bar.classList.add('hidden')
}

function scheduleHideSubtitle(audioRef, delayMs = 1200) {
  clearTimeout(subtitleTimer)
  subtitleTimer = setTimeout(() => {
    if (voiceAudio === audioRef || !voiceAudio) hideSubtitle()
  }, delayMs)
}

function playVoiceCue(cue, text) {
  if (!VOICE_CFG || !cue || !voiceOn) return
  try {
    if (voiceAudio) {
      voiceAudio.pause()
      voiceAudio = null
    }
    const a = new Audio(VOICE_CFG.dir + '/' + cue + '.wav')
    a.volume = 0.9
    a.addEventListener('ended', () => {
      if (voiceAudio === a) scheduleHideSubtitle(a, 1200)
    })
    a.play().catch(() => {
      if (voiceAudio === a) {
        voiceAudio = null
        hideSubtitle()
      }
    })
    voiceAudio = a
    showSubtitle(text || '')
  } catch (e) { /* 无语音不影响互动 */ }
}

// 语音 cue 回退链：很多船语音包没有 touch_head 专属 cue，摸头回退到身体触摸语音
const VOICE_FALLBACK = {
  touch_head: ['touch_head', 'touch_1', 'touch_2'],
  touch_body: ['touch_1', 'touch_2', 'touch_head'],
  touch_special: ['touch_2', 'touch_1', 'touch_head'],
  login: ['login'],
  home: ['home'],
}

function playVoice(label) {
  if (!VOICE_CFG || !VOICE_CFG.pick) return
  const base = label || ''
  let cue = null
  let cueBase = ''
  for (const b of VOICE_FALLBACK[base] || [base]) {
    if (VOICE_CFG.pick[b]) {
      cue = VOICE_CFG.pick[b]
      cueBase = b
      break
    }
  }
  if (!cue) return
  const wantKey = WORDS_KEY[cueBase] || WORDS_KEY[base]
  let text = ''
  for (const k of WORDS_FALLBACK[wantKey] || [wantKey]) {
    if (VOICE_WORDS[k]) {
      text = VOICE_WORDS[k]
      break
    }
  }
  playVoiceCue(cue, text)
}

function playVoiceRandomMain() {
  if (VOICE_CFG && VOICE_CFG.mains && VOICE_CFG.mains.length) {
    const cue = VOICE_CFG.mains[Math.floor(Math.random() * VOICE_CFG.mains.length)]
    const m = /^main_(\d+)/.exec(cue)
    const idx = m ? parseInt(m[1], 10) - 1 : 0
    const lines = Array.isArray(VOICE_WORDS.main) ? VOICE_WORDS.main : []
    playVoiceCue(cue, lines[idx] || '')
  }
}

// 按动作文件名播放（供初始动作与点击/拖拽互动共用）。
// 切换前重置参数并停掉当前动作（同预览 playMotion，避免旧动作遗留/同优先级被拒）。
function playMotionByLabel(label, record = true, forceLoopArg, preserveParams = false) {
  if (!label || !meta || !model) return false
  const groups = Object.keys(meta.Motions || {})
  for (const g of groups) {
    const items = meta.Motions[g] || []
    const stemOf = (m) => (m.File || '').split('/').pop().replace(/\.motion3\.json$/i, '')
    let idx = items.findIndex((m) => {
      const stem = stemOf(m)
      return stem === label || stem.startsWith(label + '_')
    })
    // 具体 touch 动作缺失时回退到同类动作（如只有 touch_drag1-3，但拖 11 号区）
    if (idx < 0 && /^touch/i.test(label || '')) {
      const kind = /^touch_drag/i.test(label) ? 'touch_drag' : (/^touch_idle/i.test(label) ? 'touch_idle' : null)
      if (kind) idx = items.findIndex((m) => stemOf(m).startsWith(kind))
    }
    if (idx >= 0) {
      try {
        const im = model.internalModel
        // 参数复位（使用 WL.resetL2DParams 操作真实 coreModel.getModel().parameters）：
        // - 场景过渡切入目标 idleN（preserveParams=true）：仅复位待机框位置参数（清除上一阶段幽灵框），
        //   保留 Param141 / Paramzhengti* 等过渡状态与换装参数；
        // - 切换全新主动画或返回默认 idle:0（preserveParams=false）：全量复位；
        // - touch_* 短反应：不复位任何参数。
        if (!/^touch/i.test(label || '')) {
          WL.resetL2DParams(model, preserveParams)
        }
        resumeOnFinish = false // 防止 stopAllMotions 触发 finish 误恢复
        forceLoop = forceLoopArg !== undefined ? forceLoopArg : null
        im?.motionManager?.stopAllMotions?.()
        model.motion(g, idx)
      } catch (e) { return false }
      if (record) lastMotionLabel = label
      return true
    }
  }
  return false
}

// 可用拖拽动作（touch_drag*，并非所有模型都有）。
function l2dDragLabels() {
  if (!meta) return []
  const out = []
  const groups = Object.keys(meta.Motions || {})
  for (const g of groups) {
    const items = meta.Motions[g] || []
    for (let i = 0; i < items.length; i++) {
      const label = (items[i].File || '').split('/').pop().replace(/\.motion3\.json$/i, '')
      if (/^touch_drag/i.test(label)) out.push(label)
    }
  }
  return out
}

// WE 首次推送用于恢复该壁纸路径下保存的布局，后续推送用于实时调整。
window.wallpaperPropertyListener = {
  applyUserProperties: function (properties) {
    try {
      if (properties.targetfps) applyFpsLimit(properties.targetfps.value)
      if (layoutControl) layoutControl.applyUserProperties(properties)
      if (properties.voice) {
        voiceOn = !!properties.voice.value
        // 关语音立即停掉正在播放的 cue 并隐藏台词
        if (!voiceOn) stopVoiceAndSubtitle()
        if (hudPanel) hudPanel.sync({ voice: voiceOn })
      }
      if (properties.showsubtitle) {
        subtitleOn = !!properties.showsubtitle.value
        if (!subtitleOn) hideSubtitle()
        if (hudPanel) hudPanel.sync({ subtitle: subtitleOn })
      }
      if (properties.playintro) {
        introOn = !!properties.playintro.value
        if (hudPanel) hudPanel.sync({ intro: introOn })
      }
      if (properties.mousetrack) {
        setMouseTrack(!!properties.mousetrack.value)
        if (hudPanel) hudPanel.sync({ mouseTrack: mouseTrackOn })
      }
      if (properties.interact) {
        interactOn = !!properties.interact.value
        syncInputMode()
      }
      if (properties.showhitareas) {
        showHitAreas = properties.showhitareas.value === true || properties.showhitareas.value === 1
        updateHitOverlay()
        if (hudPanel) hudPanel.sync({ showHitAreas })
      }
      if (model) applyLayout()
    } catch (e) {}
  },
}

window.__captureCanvasDataURL = function () {
  try {
    return document.getElementById('canvas').toDataURL('image/png')
  } catch (e) {
    return ''
  }
}

window.addEventListener('resize', () => { if (model) applyLayout() })
start().catch((e) => { document.title = 'ERR ' + e.message })
