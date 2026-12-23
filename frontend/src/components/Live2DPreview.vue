<template>
  <div ref="wrapRef" class="l2d-wrap">
    <canvas ref="canvasRef"></canvas>
    <div v-if="showHitAreas && hitRects.length" class="l2d-hit-overlay">
      <div
        v-for="r in hitRects"
        :key="r.label"
        class="l2d-hit-box"
        :class="'l2d-hit-' + r.kind"
        :style="{ left: r.rect.x + 'px', top: r.rect.y + 'px', width: r.rect.w + 'px', height: r.rect.h + 'px' }"
      >{{ r.label }}</div>
    </div>
    <div v-if="traceText" class="l2d-trace">追踪：{{ traceText }}</div>
  </div>
</template>

<script setup>
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { Application, Ticker } from 'pixi.js'
import { Live2DModel } from 'pixi-live2d-display-lipsyncpatch/cubism4'
import { assetUrl, bridge } from '../bridge'
import { voiceEnabled } from '../utils/voice'
import '../../../templates/wallpaper-layout.js'

const WL = window.WallpaperLayout

// pixi.js v7 单包已自动注册 TickerPlugin 与 interaction 插件，无需手动 registerPlugin；
// Live2DModel 的 autoUpdate 需要知道用哪个 Ticker。
Live2DModel.registerTicker(Ticker)

const props = defineProps({
  skin: { type: Object, required: true },
  animation: { type: String, default: '' },
  scale: { type: Number, default: 100 },
  offsetX: { type: Number, default: 0 },
  offsetY: { type: Number, default: 0 },
  alignment: { type: String, default: 'center' },
  interactionMode: { type: Boolean, default: false },
  showHitAreas: { type: Boolean, default: false },
  // 开场动画开关（导出面板「开场动画」联动）：关闭后预览不播 login 开场，直接播待机
  intro: { type: Boolean, default: true },
  // 鼠标追踪开关：角色视线/头部跟随鼠标（与壁纸端 WE 面板开关一致）
  mouseTrack: { type: Boolean, default: true },
})
const emit = defineEmits(['ready', 'error', 'animations', 'scaleChange', 'panChange', 'subtitle'])

const wrapRef = ref(null)
const canvasRef = ref(null)

let app = null
let model = null
let motionList = []
let initW = 0
let initH = 0
let contentBounds = null
let drag = null
let currentLabel = ''
let initialLabel = ''
let interactionCtrl = null
let forceLoop = null // null=按动作自带 Meta.Loop；true/false=强制循环/播一次
let resumeOnFinish = false
let entryPlan = null // 入场 home→idle：父级自动选中的目标动作在 home 播完前先忽略
let disposed = false // 卸载后置位：异步 load() 恢复时不再触碰已销毁的实例
const hitRects = ref([])
let lastHitKey = ''
const traceText = ref('')

// 运行时交互追踪（排障用）：显示最近一次点击/播放/回退决策
function trace(msg) {
  traceText.value = `${new Date().toLocaleTimeString()} ${msg}`
}

// ---- 互动语音（本地有该船语音时播放对应 cue）----
let voiceShipId = null
let voicePick = null // {touch_head: cue, touch_1: cue, ...}
let voiceMains = [] // 待机 main_* cue 列表
let voiceWords = {} // 台词文本（headtouch/touch/touch2/login/home/main）
let voiceAudio = null
let shipL2dEntries = [] // 官方 ship_l2d.json 交互规则（空数组时回退内置默认）
const subtitleText = ref('')
// 台词 → 右侧面板文本框（父级在预览右侧面板展示，不再叠加在画布上）
watch(subtitleText, (t) => emit('subtitle', t))
// 语音开关（与「拖拽/互动」控件组共享，utils/voice.js 管理状态）；关闭时停音清字幕
watch(voiceEnabled, (on) => {
  if (!on) {
    if (voiceAudio) {
      voiceAudio.pause()
      voiceAudio.close && voiceAudio.close()
      voiceAudio = null
    }
    subtitleText.value = ''
  }
})

// 互动动作 → 语音 cue 基础名
const VOICE_BASE = {
  touch_head: 'touch_head',
  touch_body: 'touch_1',
  touch_special: 'touch_2',
  login: 'login',
  home: 'home',
}
// cue 基础名 → 台词分类
const WORDS_KEY = {
  touch_head: 'headtouch',
  touch_1: 'touch',
  touch_2: 'touch2',
  login: 'login',
  home: 'home',
}
// 语音 cue 回退链：很多船（企业/Z46 等）语音包没有 touch_head 专属 cue，
// 摸头时回退到身体触摸（touch_1）再特殊（touch_2），保证点击必有语音。
const VOICE_FALLBACK = {
  touch_head: ['touch_head', 'touch_1', 'touch_2'],
  touch_body: ['touch_1', 'touch_2', 'touch_head'],
  touch_special: ['touch_2', 'touch_1', 'touch_head'],
  login: ['login'],
  home: ['home'],
}
// 台词回退链：语音有但该类别无台词文本（或后端已按船借用）时，逐级回退
const WORDS_FALLBACK = {
  headtouch: ['headtouch', 'touch', 'touch2'],
  touch: ['touch', 'touch2', 'headtouch'],
  touch2: ['touch2', 'touch', 'headtouch'],
  login: ['login'],
  home: ['home'],
}

async function loadVoiceStatus() {
  try {
    const vs = await bridge.voiceStatus(props.skin.painting || '')
    if (vs && vs.ok && vs.shipId && vs.cues.length) {
      voiceShipId = vs.shipId
      voicePick = vs.pick || {}
      voiceMains = (vs.cues || []).filter((c) => /^main_\d+/.test(c))
      voiceWords = vs.words || {}
      trace(`语音就绪：船 ${voiceShipId}，pick=${JSON.stringify(voicePick)}，words=${Object.keys(voiceWords).length} 类`)
    } else {
      trace(`语音不可用：${props.skin.painting || '(无painting)'} → ${vs && vs.error ? vs.error : '该船未下载语音'}`)
    }
  } catch (e) {
    trace(`语音加载失败：${e.message || e}`)
  }
}

function playVoiceCue(cue, text) {
  if (!voiceShipId || !cue) {
    trace(`语音跳过：${!voiceShipId ? '无shipId' : '无cue'}`)
    return
  }
  if (!voiceEnabled.value) {
    trace(`语音跳过：开关已关`)
    return
  }
  try {
    if (voiceAudio) {
      voiceAudio.pause()
      voiceAudio.close && voiceAudio.close()
      voiceAudio = null
    }
    const a = new Audio(assetUrl(`voice/${voiceShipId}/${cue}.wav`))
    a.volume = 0.9
    // 播放失败（cue 文件缺失等）：清掉字幕，避免显示“无内容的台词”
    a.play().catch(() => {
      if (voiceAudio === a) {
        voiceAudio = null
        subtitleText.value = ''
      }
    })
    voiceAudio = a
    subtitleText.value = text || ''
    trace(`▶ 语音 ${cue}${text ? '（' + text.slice(0, 14) + '…）' : ''}`)
  } catch (e) {
    /* 无语音不影响互动 */
  }
}

function playVoice(label) {
  if (!voicePick) return
  // label 是互动区域名（touch_body/touch_special），voicePick 按 cue 基础名
  //（touch_1/touch_2）收录，必须先经 VOICE_BASE 映射，否则身体/特殊点击查不到语音。
  const base = VOICE_BASE[label] || label
  // cue 回退：本类别无语音时沿回退链找第一个可用的（如摸头无专属 → 用身体触摸语音）
  let cue = null
  let cueBase = ''
  for (const b of VOICE_FALLBACK[base] || [base]) {
    if (voicePick[b]) {
      cue = voicePick[b]
      cueBase = b
      break
    }
  }
  if (!cue) {
    trace(`语音跳过：${label} 无可用 cue`)
    return
  }
  // 台词回退：该类别无文本时沿回退链找（如无 headtouch 台词 → 用 touch 台词）
  const wantKey = WORDS_KEY[cueBase] || WORDS_KEY[base]
  let text = ''
  for (const k of WORDS_FALLBACK[wantKey] || [wantKey]) {
    if (voiceWords[k]) {
      text = voiceWords[k]
      break
    }
  }
  playVoiceCue(cue, text)
}

function playVoiceRandomMain() {
  if (!voiceMains.length) return
  const cue = voiceMains[Math.floor(Math.random() * voiceMains.length)]
  const m = /^main_(\d+)/.exec(cue)
  const idx = m ? parseInt(m[1], 10) - 1 : 0
  const lines = Array.isArray(voiceWords.main) ? voiceWords.main : []
  playVoiceCue(cue, lines[idx] || '')
}

function updateHitOverlay() {
  if (!props.showHitAreas || !model) {
    hitRects.value = []
    lastHitKey = ''
    return
  }
  try {
    hitRects.value = WL.l2dHitAreaRects(model, shipL2dEntries) || []
  } catch (e) {
    hitRects.value = []
  }
}

function applyLayout() {
  if (!model || !initW || !initH) return
  const w = wrapRef.value.clientWidth
  const h = wrapRef.value.clientHeight
  if (!w || !h) return
  const a = WL.anchor(props.alignment)
  const out = WL.l2dLayout(initW, initH, w, h, {
    scale: props.scale,
    offsetX: props.offsetX,
    offsetY: props.offsetY,
    alignX: a.x,
    alignY: a.y,
    content: contentBounds,
  })
  model.scale.set(out.sx)
  model.position.set(out.x, out.y)
  updateHitOverlay()
}

function onResize() {
  applyLayout()
}

function playMotion(label, record = true, forceLoopArg, preserveParams = false) {
  if (!model || !motionList.length) return
  const findLabel = (l) =>
    motionList.find((m) => m.label === l || (l && m.label.startsWith(l + '_')))
  let target = findLabel(label)
  // 具体 touch 动作缺失时回退到同类动作（如只有 touch_drag1-3，但拖 11 号区）
  if (!target && /^touch/i.test(label || '')) {
    const kind = /^touch_drag/i.test(label)
      ? 'touch_drag'
      : /^touch_idle/i.test(label)
        ? 'touch_idle'
        : null
    if (kind) target = motionList.find((m) => m.label.startsWith(kind))
  }
  if (!target && (!label || !/^touch/i.test(label))) {
    target =
      motionList.find((m) => /^idle$/i.test(m.label)) ||
      motionList.find((m) => m.label === 'home') ||
      motionList[0]
  }
  if (!target) return
  try {
    const im = model.internalModel
    // 参数复位（使用 WL.resetL2DParams 操作真实 coreModel.getModel().parameters）：
    // - 场景过渡切入目标 idleN（preserveParams=true）：仅复位待机框位置参数（清除上一阶段幽灵框），
    //   保留 Param141 / Paramzhengti* 等过渡状态与换装参数；
    // - 切换全新主动画或返回默认 idle:0（preserveParams=false）：全量复位；
    // - touch_* 短反应：不复位任何参数。
    const isTouch = /^touch/i.test(label || '')
    if (!isTouch) {
      WL.resetL2DParams(model, preserveParams)
    }
    // 动作被强制循环后，当前动作的 NORMAL 优先级不会复位，同优先级的新动作会被库拒绝
    //（MotionState.reserve: priority <= currentPriority 直接 return false）。
    // 切换前先停掉当前动作把状态清空（currentPriority=0），再播新的。
    resumeOnFinish = false // 防止 stopAllMotions 触发 finish 误恢复
    forceLoop = forceLoopArg !== undefined ? forceLoopArg : null
    im?.motionManager?.stopAllMotions?.()
    model.motion(target.group, target.index)
    if (record) currentLabel = target.label
    trace(`▶ 播放 ${target.label}（${target.group}，loop=${forceLoop === null ? '自动' : forceLoop}${record ? '，记录为当前' : ''}）`)
  } catch (e) {
    /* 动作组不存在时忽略 */
  }
}

async function load() {
  const base = assetUrl(props.skin.asset.dir)
  const modelPath = props.skin.asset.model
  const meta = await (await fetch(`${base}/${modelPath}`)).json()
  // 皮肤切换/退出预览发生在加载期间：组件已卸载，不能再碰 refs 与 emit
  if (disposed) return

  motionList = []
  for (const [group, items] of Object.entries(meta.Motions || {})) {
    for (let i = 0; i < items.length; i++) {
      const file = items[i].File || ''
      const label = file.split('/').pop().replace(/\.motion3\.json$/i, '')
      motionList.push({ label, group, index: i })
    }
  }
  emit('animations', motionList.map((m) => m.label))

  app = new Application({
    view: canvasRef.value,
    backgroundAlpha: 0,
    autoStart: true,
    resizeTo: wrapRef.value,
    antialias: true,
    // 透明 WebGL 画布在拖拽时容易在合成阶段留下上一帧的“虚影”，
    // preserveDrawingBuffer 可避免浏览器在合成后清空/残留缓冲
    preserveDrawingBuffer: true,
  })
  // 命中区指示框逐帧跟随模型：动作/拖动会移动部件，不能只算一次快照
  app.ticker.add(() => {
    if (!props.showHitAreas || !model) return
    try {
      const rects = WL.l2dHitAreaRects(model, shipL2dEntries) || []
      const key = rects
        .map((r) => `${r.label}|${Math.round(r.rect.x)},${Math.round(r.rect.y)},${Math.round(r.rect.w)},${Math.round(r.rect.h)}`)
        .join(';')
      if (key !== lastHitKey) {
        lastHitKey = key
        hitRects.value = rects
      }
    } catch (e) {
      /* 忽略单帧异常 */
    }
  })
  model = await Live2DModel.from(`${base}/${modelPath}`, {
    autoUpdate: true,
    // 关闭库自带的鼠标追踪/命中（autoHitTest 会监听 pointermove 并自动 focus），
    // 改为自定义 mousemove 实现，以便「鼠标追踪」开关能实时开/关；
    // 自定义互动不依赖 pixi interaction，不受影响。
    // （0.5.0 起 autoInteract 拆分为 autoHitTest + autoFocus）
    autoHitTest: false,
    autoFocus: false,
  })
  if (disposed) {
    // 卸载时 app 已 destroy，model 尚未挂到舞台：手动释放避免资源残留
    model.destroy?.()
    return
  }
  model.anchor.set(0.5, 0.5)
  app.stage.addChild(model)
  // pixi-live2d-display 0.4.0 会忽略动作自带的 Loop 标志（Meta.Loop 解析后从未应用），
  // 导致每个动作播完就触发“自动随机播放 Idle 姿势”，看起来像莫名换姿势。
  // 这里强制让所有动作循环，并禁用自动随机 Idle：只有手动切换动画才会换姿势。
  const motionManager = model.internalModel?.motionManager
  if (motionManager) {
    motionManager.groups.idle = '__none__'
    motionManager.on('motionStart', (group, index) => {
      const m = motionManager.motionGroups?.[group]?.[index]
      // 修复碧蓝部分 motion3.json 中 Parameter/PartOpacity 混排导致的曲线被静默跳过
      if (m) WL.normalizeL2DMotion(m)
      // 循环与否优先按动作自带 Meta.Loop（如 touch_idle1 是 1.2s 短循环渐进动画）；
      // forceLoop 仅用于拖拽（拖动期间循环）和 home（入场播一次）。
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
      // 循环与否按 forceLoop 显式值判断，数据自带的 Loop 不影响回退决策，
      // 保证 idle 区域点击（强制循环）无论发生什么都不自动跳回。
      resumeOnFinish = forceLoop === false
    })
    motionManager.on('motionFinish', () => {
      if (resumeOnFinish) {
        resumeOnFinish = false
        entryPlan = null
        trace(`⏎ 动作播完 → 自动切回待机 ${currentLabel || '无'}`)
        // 过渡动作播完切入目标 idleN 时保留过渡参数，防止状态链断开（如 kongxiang_2 Param141）
        if (currentLabel) playMotion(currentLabel, true, undefined, true)
      }
    })
  }
  // 记录加载时的稳定模型尺寸与可见内容包围盒，作为统一缩放基准（与 Spine 同步）
  initW = model.width
  initH = model.height
  contentBounds = WL.measureL2DContent(model)
  // 用同上下文 alpha 像素扫描精准剔除画布内透明留白与羽化边（先留出出血余量防裁切贴边），
  // 再重新应用 Cover 布局，保证横屏 Live2D 与 Spine 均 100% 铺满视口。
  try {
    const bw = Math.max(1, contentBounds ? contentBounds.width : initW)
    const bh = Math.max(1, contentBounds ? contentBounds.height : initH)
    const cw = wrapRef.value?.clientWidth || 0
    const ch = wrapRef.value?.clientHeight || 0
    if (cw > 0 && ch > 0 && bw / bh >= 1.25) {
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
  window.addEventListener('mousemove', onTrackMove)
  // 进场目标：父级选中的动画优先，否则默认 idle/第一个
  const want = props.animation || ''
  const hasLogin = motionList.some((m) => m.label === 'login')
  const hasIdle = motionList.some((m) => m.label === 'idle')
  currentLabel =
    (want && motionList.some((m) => m.label === want))
      ? want
      : (hasIdle ? 'idle' : (motionList[0]?.label || ''))
  initialLabel = currentLabel
  // 迎宾：进场先播一次 login（登入动作），播完自动切到 currentLabel；
  // 开场动画开关关闭时直接播待机，不播 login（与导出壁纸行为一致）
  entryPlan = hasLogin ? currentLabel : null
  await loadVoiceStatus()
  if (disposed) return
  try {
    const l2dCfg = await bridge.l2dConfig(props.skin.painting || '')
    if (disposed) return
    shipL2dEntries = Array.isArray(l2dCfg && l2dCfg.entries) ? l2dCfg.entries : []
    if (shipL2dEntries.length) trace(`已加载官方 ship_l2d 规则：${shipL2dEntries.length} 条（skinId=${l2dCfg.skinId}）`)
  } catch (e) {
    shipL2dEntries = []
  }
  if (hasLogin && props.intro) {
    playMotion('login', false, false)
    playVoice('login')
  }
  else if (currentLabel) playMotion(currentLabel)
  emit('ready')
  createInteraction()
  syncMode()
}

watch(
  () => [props.scale, props.offsetX, props.offsetY, props.alignment],
  () => applyLayout(),
)

watch(
  () => props.animation,
  (v) => {
    // 入场 home 播完会自动切到该目标，忽略父级自动选中，避免打断 home
    if (entryPlan && v === entryPlan) return
    entryPlan = null
    if (v) playMotion(v)
  },
)

watch(
  () => props.interactionMode,
  () => syncMode(),
)

// 开场动画开关实时生效：关闭时若正在播 login 开场立即切回待机；开启时播一次 login
watch(
  () => props.intro,
  (on) => {
    if (!model || !motionList.length) return
    const hasLogin = motionList.some((m) => m.label === 'login')
    if (!on) {
      // entryPlan 挂起 = login 开场进行中（播完会自动回退到 currentLabel）
      if (entryPlan) {
        entryPlan = null
        if (currentLabel) playMotion(currentLabel)
      }
    } else if (hasLogin && !entryPlan) {
      entryPlan = currentLabel
      playMotion('login', false, false)
      playVoice('login')
    }
  },
)

watch(
  () => props.showHitAreas,
  () => updateHitOverlay(),
)

// 鼠标追踪开关实时生效：关闭时视线/头部参数归零
watch(
  () => props.mouseTrack,
  (on) => setMouseTrack(on),
)

function onWheel(e) {
  if (props.interactionMode) return
  e.preventDefault()
  const factor = Math.pow(1.1, -e.deltaY / 100)
  const next = WL.clampScale(props.scale * factor)
  emit('scaleChange', Math.round(next))
}

function onPanDown(e) {
  if (props.interactionMode || e.button !== 0) return
  drag = { x: e.clientX, y: e.clientY, ox: props.offsetX, oy: props.offsetY }
  wrapRef.value.style.cursor = 'grabbing'
}

// 鼠标追踪：鼠标移动时让角色视线/头部跟随（受「鼠标追踪」开关控制）
function onTrackMove(e) {
  if (!props.mouseTrack || !model) return
  model.focus(e.clientX, e.clientY)
}

// 切换鼠标追踪：关闭时把视线/头部参数平滑归零（focusController 目标置 0，
// 参数累加量归零后恢复动画原本的姿态）
function setMouseTrack(on) {
  if (on || !model) return
  try {
    model.internalModel?.focusController?.focus(0, 0, true)
  } catch (e) { /* 模型未就绪时忽略 */ }
}

// 拖拽/缩放（布局模式）与互动模式互斥：按 interactionMode 附加/移除各自的事件。
// 幂等：先全部解绑再按模式绑定（syncMode 在 onMounted 与 load() 末尾各调用一次，
// 若直接 add 会把事件绑两遍，卸载时只解一遍，残留引用已销毁实例的僵尸监听）。
function syncMode() {
  const interactive = props.interactionMode
  if (interactionCtrl) interactionCtrl.setEnabled(interactive)
  const wrap = wrapRef.value
  wrap.removeEventListener('wheel', onWheel)
  wrap.removeEventListener('mousedown', onPanDown)
  window.removeEventListener('mousemove', onMove)
  window.removeEventListener('mouseup', onUp)
  if (interactive) {
    wrap.style.cursor = 'default'
  } else {
    wrap.addEventListener('wheel', onWheel, { passive: false })
    wrap.addEventListener('mousedown', onPanDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    wrap.style.cursor = 'grab'
  }
}

// touch_idleN 区域点击 → 永远映射到 Idle 组动画（渐进待机）：
// 同名 idleN 优先；无同名找最近的可用 idleN（idle2 缺失 → idle1/idle3）；
// 绝不回退到 touch_idleN 短反应。
function idleRegionLabel(label) {
  const m = /^touch_idle(\d+)$/i.exec(label || '')
  if (!m) return label
  const n = parseInt(m[1], 10)
  const has = (l) => motionList.some((x) => x.label === l)
  if (has('idle' + n)) return 'idle' + n
  for (let d = 1; d <= 99; d++) {
    if (has('idle' + (n - d))) return 'idle' + (n - d)
    if (has('idle' + (n + d))) return 'idle' + (n + d)
  }
  return has('idle') ? 'idle' : label
}

// 点击/拖拽互动控制器（共享模块 wallpaper-layout.js，与导出壁纸同一套逻辑）。
function createInteraction() {
  if (interactionCtrl || !model) return
  interactionCtrl = WL.l2dInteraction(model, wrapRef.value, {
    shipL2d: shipL2dEntries,
    trace,
    getCurrentIdle: () => currentLabel,
    // 官方 action_trigger_active.idle 场景切换：先播过渡动作再落到目标 idleN，无过渡动作则直接切
    // 还原游戏本体：仅固定部位（头/身/特殊）触发语音，TouchIdle 切换不重复播 main 台词
    playScene: (action, idleIdx) => {
      const sceneLabel = idleIdx > 0 ? 'idle' + idleIdx : 'idle'
      const hasScene = motionList.some((x) => x.label === sceneLabel)
      const finalTarget = hasScene ? sceneLabel : currentLabel
      const keepParams = idleIdx > 0
      entryPlan = null
      if (action && /^touch_(head|body|special)$/i.test(action)) {
        playVoice(action)
      }
      if (action && action !== sceneLabel && motionList.some((x) => x.label === action)) {
        currentLabel = finalTarget
        playMotion(action, false, false, true)
      } else if (hasScene) {
        playMotion(sceneLabel, true, true, keepParams)
      } else if (action) {
        playMotion(action, false, false, true)
      }
    },
    // 点击/拖拽的 touch_* 动作只播不记录，拖拽结束恢复的还是点之前的动作
    play: (label, fromDrag) => {
      const isDrag = /^touch_drag/i.test(label || '')
      // idle 区域点击：先播一次 touch_idleN 短反应，播完自动跳转到 Idle 组动画并保持
      if (!fromDrag && /^touch_idle/i.test(label || '')) {
        const finalTarget = idleRegionLabel(label) // 最终保持的 Idle 组动画（idleN 或最近的）
        currentLabel = finalTarget // 记录为当前：反应播完后的落点
        const hasReaction = motionList.some((x) => x.label === label)
        entryPlan = null
        if (hasReaction && finalTarget !== label) {
          // 先播短反应（播一次，不记录），finish 后 resumeOnFinish 自动切到 finalTarget 保持
          trace(`点击 idle 区域 ${label} → 先播 ${label}，播完跳转 ${finalTarget} 保持`)
          playMotion(label, false, false)
        } else {
          trace(`点击 idle 区域 ${label} → 直接跳转 ${finalTarget} 保持`)
          playMotion(finalTarget, true, true)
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
      entryPlan = null // 用户互动打断进场迎宾，避免旧 entryPlan 吞掉后续下拉选择
      trace(`${fromDrag ? '拖拽' : '点击'} 命中 ${label} → 目标 ${target}（record=${record}，loop=${forceLoopArg === null ? '自动' : forceLoopArg}）`)
      // 拖拽期间强制循环；其余交给 forceLoopArg / 动作自带 Meta.Loop 决定
      playMotion(target, record, isDrag && fromDrag ? true : forceLoopArg)
    },
    dragLabels: () =>
      motionList.filter((m) => /^touch_drag/i.test(m.label)).map((m) => m.label),
    revert: () => {
      trace(`↩ 拖拽结束 → 恢复 ${currentLabel || '无'}`)
      currentLabel && playMotion(currentLabel)
    },
  })
  interactionCtrl.setEnabled(props.interactionMode)
  updateHitOverlay()
}

function onMove(e) {
  if (!drag) return
  drag.lastX = e.clientX
  drag.lastY = e.clientY
  const w = wrapRef.value.clientWidth || 1
  const h = wrapRef.value.clientHeight || 1
  const ox = WL.clampOffset(drag.ox + ((e.clientX - drag.x) / w) * 100)
  const oy = WL.clampOffset(drag.oy + ((e.clientY - drag.y) / h) * 100)
  const a = WL.anchor(props.alignment)
  const out = WL.l2dLayout(initW, initH, w, h, {
    scale: props.scale,
    offsetX: ox,
    offsetY: oy,
    alignX: a.x,
    alignY: a.y,
    content: contentBounds,
  })
  model.scale.set(out.sx)
  model.position.set(out.x, out.y)
}

function onUp() {
  if (!drag) return
  const w = wrapRef.value.clientWidth || 1
  const h = wrapRef.value.clientHeight || 1
  const lx = drag.lastX != null ? drag.lastX : drag.x
  const ly = drag.lastY != null ? drag.lastY : drag.y
  const ox = Math.round(WL.clampOffset(drag.ox + ((lx - drag.x) / w) * 100))
  const oy = Math.round(WL.clampOffset(drag.oy + ((ly - drag.y) / h) * 100))
  drag = null
  wrapRef.value.style.cursor = 'grab'
  emit('panChange', { x: ox, y: oy })
}

onMounted(() => {
  load().catch((e) => emit('error', e.message || String(e)))
  syncMode()
  window.addEventListener('resize', onResize)
})

// keep-alive 缓存（图鉴页）下切走时暂停渲染与语音：隐藏页继续跑 ticker 是纯资源浪费
onDeactivated(() => {
  if (app) app.ticker.stop()
  if (voiceAudio) {
    voiceAudio.pause()
    voiceAudio.close && voiceAudio.close()
    voiceAudio = null
  }
})
onActivated(() => {
  if (app) app.ticker.start()
})

onBeforeUnmount(() => {
  disposed = true
  // 切换皮肤/退出预览会销毁组件：不暂停会导致上一个皮肤的语音继续响
  if (voiceAudio) {
    voiceAudio.pause()
    voiceAudio.close && voiceAudio.close()
    voiceAudio = null
  }
  window.removeEventListener('resize', onResize)
  window.removeEventListener('mousemove', onMove)
  window.removeEventListener('mousemove', onTrackMove)
  window.removeEventListener('mouseup', onUp)
  if (interactionCtrl) interactionCtrl.destroy()
  if (app) app.destroy(true)
})

function measureDrawableContent() {
  return WL.measureL2DContent(model)
}

defineExpose({
  resetToIdle: () => {
    if (!model || !motionList.length) return
    if (voiceAudio) {
      voiceAudio.pause()
      voiceAudio.close && voiceAudio.close()
      voiceAudio = null
    }
    subtitleText.value = ''
    entryPlan = null
    if (interactionCtrl && typeof interactionCtrl.resetParams === 'function') {
      interactionCtrl.resetParams()
    }
    WL.resetL2DParams(model, false)
    const target =
      initialLabel && motionList.some((m) => m.label === initialLabel)
        ? initialLabel
        : (motionList.find((m) => /^idle$/i.test(m.label))?.label ||
          motionList.find((m) => m.label === 'home')?.label ||
          motionList[0]?.label ||
          '')
    if (target) {
      playMotion(target, true, true, false)
      trace(`↺ 一键重置 → 回到初始待机 ${target}`)
    }
    updateHitOverlay()
  },
  capture: () => {
    try {
      return canvasRef.value ? canvasRef.value.toDataURL('image/png') : null
    } catch (e) {
      return null
    }
  },
  // 导出壁纸封面：把整张立绘完整装进 16:9 画布（不跟随当前拖拽/缩放）。
  // 同步执行resize→render→capture→restore，浏览器只在结束后合成一次，预览不会闪。
  captureCover: () => {
    if (!app || !model || !canvasRef.value) return null
    const content = measureDrawableContent()
    const contentW = content?.width || initW
    const contentH = content?.height || initH
    if (!contentW || !contentH) return null
    const width = 1280
    const height = 720
    const renderer = app.renderer
    const saved = {
      width: renderer.width,
      height: renderer.height,
      scaleX: model.scale.x,
      scaleY: model.scale.y,
      x: model.position.x,
      y: model.position.y,
    }
    try {
      const scale = Math.min(width / contentW, height / contentH) * 0.96
      renderer.resize(width, height)
      if (content) {
        model.scale.set(scale)
        model.position.set(width / 2 - content.centerX * scale, height / 2 + content.centerY * scale)
      } else {
        const out = WL.l2dLayout(initW, initH, width, height, {
          scale: 100,
          offsetX: 0,
          offsetY: 0,
          alignX: 0.5,
          alignY: 0.5,
        })
        model.scale.set(out.sx)
        model.position.set(out.x, out.y)
      }
      app.render()
      return canvasRef.value.toDataURL('image/png')
    } catch (e) {
      return null
    } finally {
      renderer.resize(saved.width, saved.height)
      model.scale.set(saved.scaleX, saved.scaleY)
      model.position.set(saved.x, saved.y)
      app.render()
    }
  },
})
</script>

<style scoped>
.l2d-wrap {
  width: 100%;
  height: 100%;
  position: relative;
  touch-action: none;
}

.l2d-wrap canvas {
  width: 100%;
  height: 100%;
}

.l2d-hit-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}

.l2d-trace {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 6;
  max-width: 92%;
  font-size: 14px;
  line-height: 22px;
  color: #ffd77a;
  background: rgba(0, 0, 0, 0.75);
  padding: 4px 14px;
  border-radius: 6px;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.l2d-hit-box {
  position: absolute;
  border: 1.5px dashed rgba(255, 255, 255, 0.85);
  color: #fff;
  font-size: 11px;
  line-height: 16px;
  padding: 0 4px;
  border-radius: 4px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
  box-sizing: border-box;
}

.l2d-hit-head {
  background: rgba(255, 90, 90, 0.24);
  border-color: rgba(255, 120, 120, 0.9);
}

.l2d-hit-body {
  background: rgba(90, 140, 255, 0.22);
  border-color: rgba(140, 180, 255, 0.9);
}

.l2d-hit-special {
  background: rgba(90, 220, 140, 0.22);
  border-color: rgba(140, 255, 180, 0.9);
}

.l2d-hit-drag {
  background: rgba(190, 120, 255, 0.25);
  border-color: rgba(210, 160, 255, 0.9);
}

.l2d-hit-idle {
  background: rgba(255, 170, 80, 0.25);
  border-color: rgba(255, 200, 120, 0.9);
}

.l2d-hit-idle-reset {
  background: rgba(50, 220, 175, 0.24);
  border-color: rgba(90, 255, 210, 0.95);
}

.l2d-hit-click {
  background: rgba(70, 210, 235, 0.24);
  border-color: rgba(120, 230, 250, 0.9);
}
</style>
