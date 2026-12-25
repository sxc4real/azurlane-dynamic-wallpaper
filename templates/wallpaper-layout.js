/*
 * 壁纸布局统一模块（预览与导出共用，单一事实来源）。
 *
 * 语义约定：
 *  - scale：百分比，100 = 自适应（contain，模型占画布 98%），20~800。
 *  - offsetX / offsetY：画布宽/高的百分比，±100。
 *  - alignX / alignY：0=左/上，0.5=居中，1=右/下（画布坐标系，Y 向下）。
 *
 * 经典脚本（无 import/export），可被导出壁纸 <script> 直接加载；
 * 前端通过副作用 import 读取 window.WallpaperLayout。
 */
(function (root) {
  'use strict'

  var MARGIN = 0.98 // 模型包围盒最多占画布 98%（撑满预览框，参照 azurlane.nagami.moe）
  var MIN_SCALE = 20
  var MAX_SCALE = 800
  var MAX_OFFSET = 100
  var ALIGN_ORDER = ['center', 'left-top', 'right-top', 'left-bottom', 'right-bottom']
  var ALIGNMENTS = {
    center: { x: 0.5, y: 0.5 },
    'left-top': { x: 0, y: 0 },
    'right-top': { x: 1, y: 0 },
    'left-bottom': { x: 0, y: 1 },
    'right-bottom': { x: 1, y: 1 },
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v))
  }

  function clampScale(pct) {
    return clamp(pct == null ? 100 : pct, MIN_SCALE, MAX_SCALE)
  }

  function clampOffset(pct) {
    return clamp(pct == null ? 0 : pct, -MAX_OFFSET, MAX_OFFSET)
  }

  function fitFactor(scalePct) {
    return clampScale(scalePct) / 100
  }

  function anchor(name) {
    var a = ALIGNMENTS[name || 'center']
    return a ? { x: a.x, y: a.y } : { x: 0.5, y: 0.5 }
  }

  var LANDSCAPE_ASPECT = 1.25 // 宽高比 >= 1.25 视为横构图场景，100% 默认 Cover 铺满画布
  var COVER_BLEED = 1.008 // 横构图防漏边微量出血（+0.8%），消除亚像素抗锯齿与轻微待机位移导致的 1~3px 缝隙

  /*
   * Spine 与 Live2D 统一的基础缩放函数：
   *  - 横构图场景（bw/bh >= 1.25）：按 Cover 铺满画布（max(cw/bw, ch/bh) * COVER_BLEED），
   *    确保双形态 Live2D / Spine 在 scale=100% 下均刚好铺满 16:9 屏幕、零留白。
   *  - 竖构图纯立绘（bw/bh < 1.25）：按高度 fit 到 MARGIN（0.98），避免裁切头脚。
   */
  function computeUnifiedFit(bw, bh, canvasW, canvasH) {
    var safeW = Math.max(1e-3, bw)
    var safeH = Math.max(1e-3, bh)
    if (safeW / safeH >= LANDSCAPE_ASPECT) {
      return Math.max(canvasW / safeW, canvasH / safeH) * COVER_BLEED
    }
    return (canvasH * MARGIN) / safeH
  }

  /*
   * Spine：把模型包围盒放进画布，返回相机参数（world 坐标）。
   * zoom 为“像素/世界单位”，越大看到的区域越大、模型越小，
   * 所以缩放比例作为除数：zoom = fitZoom / scaleFactor。
   */
  function spineCamera(bounds, canvasW, canvasH, opts) {
    opts = opts || {}
    var scale = fitFactor(opts.scale)
    var ox = clampOffset(opts.offsetX)
    var oy = clampOffset(opts.offsetY)
    var ax = opts.alignX != null ? opts.alignX : 0.5
    var ay = opts.alignY != null ? opts.alignY : 0.5
    var w = Math.max(1e-3, bounds.maxX - bounds.minX)
    var h = Math.max(1e-3, bounds.maxY - bounds.minY)
    var cx = (bounds.maxX + bounds.minX) / 2
    var cy = (bounds.maxY + bounds.minY) / 2
    var fit = computeUnifiedFit(w, h, canvasW, canvasH)
    var fitZoom = 1 / Math.max(1e-6, fit)
    var zoom = Math.max(1e-6, fitZoom / scale)
    var slackW = canvasW * zoom - w
    var slackH = canvasH * zoom - h
    return {
      zoom: zoom,
      x: cx + (0.5 - ax) * slackW - ((ox / 100) * canvasW) * zoom,
      y: cy + (ay - 0.5) * slackH + ((oy / 100) * canvasH) * zoom,
    }
  }

  /*
   * Live2D 可见内容包围盒（单一事实来源）：
   * 过滤掉不可见/透明、无贴图、画布外 Touch* / HitArea* 碰撞盒，
   * 完全在 moc 逻辑画布外的离屏部件（如 kongxiang_2 的 ArtMesh657），
   * 以及超大低顶点黑边遮罩（宽高 > 画布 1.8 倍，如 nuomandi_2 的 jiezhihuan*）。
   * 保留轻微超出的场景背景出血区（如 kongxiang_2 的 ArtMesh652）以正确修正真实居中偏移。
   */
  var L2D_HIT_ID_RE = /^(?:touch|hitarea|hit_)/i
  function measureL2DContent(model) {
    var im = model && model.internalModel
    var cm = im && im.coreModel
    var raw = cm && typeof cm.getModel === 'function' ? cm.getModel() : null
    var drawables = raw && raw.drawables
    if (!drawables || !drawables.count) return null
    var ppu = im.pixelsPerUnit || 1
    var halfW = (im.width || 0) / 2
    var halfH = (im.height || 0) / 2
    var hasCanvas = halfW > 0 && halfH > 0
    var left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
    var texIdx = drawables.textureIndices
    var ids = drawables.ids
    for (var i = 0; i < drawables.count; i++) {
      if (!(drawables.dynamicFlags[i] & 1) || drawables.opacities[i] <= 0) continue
      if (texIdx && texIdx[i] < 0) continue
      var id = ids && ids[i] ? String(ids[i]) : ''
      if (id && L2D_HIT_ID_RE.test(id)) continue
      var vertices = drawables.vertexPositions[i]
      if (!vertices || !vertices.length) continue
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (var j = 0; j + 1 < vertices.length; j += 2) {
        var vx = vertices[j] * ppu, vy = vertices[j + 1] * ppu
        if (!isFinite(vx) || !isFinite(vy)) continue
        if (vx < x0) x0 = vx
        if (vx > x1) x1 = vx
        if (vy < y0) y0 = vy
        if (vy > y1) y1 = vy
      }
      if (!isFinite(x0)) continue
      // 跳过完全在逻辑画布之外的离屏部件
      if (hasCanvas && (x1 < -halfW || x0 > halfW || y1 < -halfH || y0 > halfH)) continue
      // 跳过超大低顶点黑边遮罩（宽高超过逻辑画布 1.15 倍）
      var vc = vertices.length / 2
      if (hasCanvas && vc <= 16 && (x1 - x0 > im.width * 1.15 || y1 - y0 > im.height * 1.15)) continue
      if (x0 < left) left = x0
      if (x1 > right) right = x1
      if (y0 < top) top = y0
      if (y1 > bottom) bottom = y1
    }
    if (!isFinite(left) || right <= left || bottom <= top) return null
    // 限制在 moc 逻辑画布内（防止黑边遮罩/出血区反向缩小视口；透明留白交由 alpha 像素精修裁齐）
    if (hasCanvas) {
      left = Math.max(left, -halfW)
      right = Math.min(right, halfW)
      top = Math.max(top, -halfH)
      bottom = Math.min(bottom, halfH)
      if (right <= left || bottom <= top) return null
    }
    var w = right - left
    var h = bottom - top
    if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return null
    return {
      width: w,
      height: h,
      centerX: (left + right) / 2,
      centerY: (top + bottom) / 2,
    }
  }

  /*
   * 同 WebGL 上下文轻量级 alpha 像素包围盒扫描。
   * 返回画布屏幕坐标系（Y 向下）下的非透明矩形 { minX, maxX, minY, maxY, width, height }。
   * - 先按粗步长定位（或直接对四边按 1px 精度收紧），绝不盲目 +st 外扩导致 1px 漏边。
   * - 传 opts.minCoverage（如 0.5）时，优先取“行/列实心覆盖率 >= minCoverage”的内切矩形，
   *   用于横构图场景背景精准剔除透明羽化边与边缘散落粒子；若无满足行/列则自动回退到普通非透明包围盒。
   */
  function scanOpaqueRect(gl, w, h, alphaThreshold, stride, opts) {
    if (!gl || !w || !h) return null
    var thr = alphaThreshold != null ? alphaThreshold : 24
    var st = stride || 4
    var minCov = opts && opts.minCoverage > 0 ? opts.minCoverage : 0
    var buf = new Uint8Array(w * h * 4)
    try {
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf)
    } catch (e) {
      return null
    }
    var minX = w, maxX = -1, minY = h, maxY = -1
    for (var gy = 0; gy < h; gy += st) {
      var sy = h - 1 - gy
      var rowOff = gy * w * 4
      for (var gx = 0; gx < w; gx += st) {
        if (buf[rowOff + gx * 4 + 3] > thr) {
          if (gx < minX) minX = gx
          if (gx > maxX) maxX = gx
          if (sy < minY) minY = sy
          if (sy > maxY) maxY = sy
        }
      }
    }
    if (maxX < minX || maxY < minY) return null
    // 在粗框四边附近以 1px 精度精确收紧（不外扩）
    var xLo = Math.max(0, minX - st + 1), xHi = Math.min(w - 1, maxX + st - 1)
    var yLo = Math.max(0, minY - st + 1), yHi = Math.min(h - 1, maxY + st - 1)
    var eMinX = xHi, eMaxX = xLo, eMinY = yHi, eMaxY = yLo
    for (var sy2 = yLo; sy2 <= yHi; sy2++) {
      var gy2 = h - 1 - sy2
      var off = gy2 * w * 4
      for (var x = xLo; x <= xHi; x++) {
        if (buf[off + x * 4 + 3] > thr) {
          if (x < eMinX) eMinX = x
          break
        }
      }
      for (var xr = xHi; xr >= xLo; xr--) {
        if (buf[off + xr * 4 + 3] > thr) {
          if (xr > eMaxX) eMaxX = xr
          break
        }
      }
    }
    for (var x2 = xLo; x2 <= xHi; x2++) {
      for (var syT = yLo; syT <= yHi; syT++) {
        if (buf[((h - 1 - syT) * w + x2) * 4 + 3] > thr) {
          if (syT < eMinY) eMinY = syT
          break
        }
      }
      for (var syB = yHi; syB >= yLo; syB--) {
        if (buf[((h - 1 - syB) * w + x2) * 4 + 3] > thr) {
          if (syB > eMaxY) eMaxY = syB
          break
        }
      }
    }
    if (eMaxX >= eMinX && eMaxY >= eMinY) {
      minX = eMinX; maxX = eMaxX; minY = eMinY; maxY = eMaxY
    }
    // 实心覆盖率内切：剔除透明羽化边与边缘散落粒子
    if (minCov > 0) {
      var boxW = maxX - minX + 1
      var boxH = maxY - minY + 1
      var stepY = Math.max(1, Math.floor(boxH / 160))
      var stepX = Math.max(1, Math.floor(boxW / 160))
      var effNeedCol = Math.max(2, Math.floor((Math.floor((boxH - 1) / stepY) + 1) * minCov))
      var effNeedRow = Math.max(2, Math.floor((Math.floor((boxW - 1) / stepX) + 1) * minCov))
      var cMinX = -1, cMaxX = -1, cMinY = -1, cMaxY = -1
      var colOk = function (cx) {
        var hits = 0
        for (var syc = minY; syc <= maxY; syc += stepY) {
          if (buf[((h - 1 - syc) * w + cx) * 4 + 3] > thr) hits++
        }
        return hits >= effNeedCol
      }
      var rowOk = function (ry) {
        var hits = 0, rOff = (h - 1 - ry) * w * 4
        for (var sxc = minX; sxc <= maxX; sxc += stepX) {
          if (buf[rOff + sxc * 4 + 3] > thr) hits++
        }
        return hits >= effNeedRow
      }
      for (var lx = minX; lx <= maxX; lx++) { if (colOk(lx)) { cMinX = lx; break } }
      for (var rx = maxX; rx >= minX; rx--) { if (colOk(rx)) { cMaxX = rx; break } }
      for (var ty = minY; ty <= maxY; ty++) { if (rowOk(ty)) { cMinY = ty; break } }
      for (var by = maxY; by >= minY; by--) { if (rowOk(by)) { cMaxY = by; break } }
      if (cMinX >= 0 && cMaxX > cMinX && cMinY >= 0 && cMaxY > cMinY) {
        minX = cMinX; maxX = cMaxX; minY = cMinY; maxY = cMaxY
      }
    }
    return {
      minX: minX,
      maxX: maxX,
      minY: minY,
      maxY: maxY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    }
  }

  /*
   * Live2D：与 spineCamera 共用 computeUnifiedFit，保证 scale=100% 时
   * 横构图场景均刚好 Cover 铺满画布、竖构图纯立绘按高度铺满 98%。
   */
  function l2dLayout(modelW, modelH, canvasW, canvasH, opts) {
    opts = opts || {}
    var scale = fitFactor(opts.scale)
    var ox = clampOffset(opts.offsetX)
    var oy = clampOffset(opts.offsetY)
    var ax = opts.alignX != null ? opts.alignX : 0.5
    var ay = opts.alignY != null ? opts.alignY : 0.5
    var c = opts.content
    var hasContent = c && isFinite(c.width) && isFinite(c.height) && c.width > 0 && c.height > 0
    var bw = Math.max(1, hasContent ? c.width : modelW)
    var bh = Math.max(1, hasContent ? c.height : modelH)
    var cx = hasContent && isFinite(c.centerX) ? c.centerX : 0
    var cy = hasContent && isFinite(c.centerY) ? c.centerY : 0
    var fit = computeUnifiedFit(bw, bh, canvasW, canvasH)
    var sx = fit * scale
    return {
      sx: sx,
      x: (bw * sx) / 2 + ax * (canvasW - bw * sx) - cx * sx + ((ox / 100) * canvasW),
      y: (bh * sx) / 2 + ay * (canvasH - bh * sx) + cy * sx + ((oy / 100) * canvasH),
    }
  }

  function layoutController(el, opts) {
    opts = opts || {}
    var state = {
      scale: clampScale(opts.scale),
      offsetX: clampOffset(opts.offsetX),
      offsetY: clampOffset(opts.offsetY),
      alignment: ALIGNMENTS[opts.alignment] ? opts.alignment : 'center',
      adjustSize: !!opts.adjustSize,
    }
    var storageKey = opts.storageKey || ''
    var restored = false
    var firstManagedPush = true
    var down = null
    var saveTimer = null

    function snapshot() {
      return {
        version: 1,
        scale: state.scale,
        offsetX: state.offsetX,
        offsetY: state.offsetY,
        alignment: state.alignment,
      }
    }

    function load() {
      if (!storageKey || !root.localStorage) return
      try {
        var saved = JSON.parse(root.localStorage.getItem(storageKey) || 'null')
        if (!saved || saved.version !== 1) return
        if (!isFinite(Number(saved.scale)) || !isFinite(Number(saved.offsetX)) || !isFinite(Number(saved.offsetY))) return
        state.scale = clampScale(Number(saved.scale))
        state.offsetX = clampOffset(Number(saved.offsetX))
        state.offsetY = clampOffset(Number(saved.offsetY))
        if (ALIGNMENTS[saved.alignment]) state.alignment = saved.alignment
        restored = true
      } catch (e) { /* 损坏存储回退导出默认值 */ }
    }

    function save() {
      if (!storageKey || !root.localStorage) return
      if (saveTimer) { root.clearTimeout(saveTimer); saveTimer = null }
      try { root.localStorage.setItem(storageKey, JSON.stringify(snapshot())) } catch (e) {}
    }

    function scheduleSave() {
      if (saveTimer) root.clearTimeout(saveTimer)
      saveTimer = root.setTimeout(save, 180)
    }

    function changed(persist) {
      if (opts.onChange) opts.onChange(state)
      if (persist) scheduleSave()
    }

    function finishDrag() {
      if (!down) return
      var pointerId = down.pointerId
      down = null
      try {
        if (el.hasPointerCapture && el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
      } catch (e) {}
      save()
    }

    function setAdjustSize(on) {
      state.adjustSize = !!on
      if (!state.adjustSize) finishDrag()
      if (opts.onModeChange) opts.onModeChange(state.adjustSize)
    }

    function onPointerDown(e) {
      if (!state.adjustSize || (e.button != null && e.button !== 0)) return
      down = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        offsetX: state.offsetX,
        offsetY: state.offsetY,
      }
      try { el.setPointerCapture(e.pointerId) } catch (err) {}
      e.preventDefault()
    }

    function onPointerMove(e) {
      if (!state.adjustSize || !down || e.pointerId !== down.pointerId) return
      var rect = el.getBoundingClientRect()
      state.offsetX = clampOffset(down.offsetX + ((e.clientX - down.x) / Math.max(1, rect.width)) * 100)
      state.offsetY = clampOffset(down.offsetY + ((e.clientY - down.y) / Math.max(1, rect.height)) * 100)
      changed(true)
      e.preventDefault()
    }

    function onPointerUp(e) {
      if (!down || e.pointerId !== down.pointerId) return
      finishDrag()
      e.preventDefault()
    }

    function applyUserProperties(properties) {
      properties = properties || {}
      var hasLayout = !!(properties.scalectrl || properties.offsetx || properties.offsety || properties.alignment)
      var hasManaged = hasLayout || !!properties.adjustsize
      var skipLayout = firstManagedPush && restored
      if (hasLayout) {
        if (!skipLayout) {
          if (properties.scalectrl) state.scale = clampScale(Number(properties.scalectrl.value))
          if (properties.offsetx) state.offsetX = clampOffset(Number(properties.offsetx.value))
          if (properties.offsety) state.offsetY = clampOffset(Number(properties.offsety.value))
          if (properties.alignment) {
            var av = properties.alignment.value
            if (typeof av === 'number') av = ALIGN_ORDER[av]
            if (ALIGNMENTS[av]) state.alignment = av
          }
          save()
        }
      }
      if (properties.adjustsize) setAdjustSize(properties.adjustsize.value === true || properties.adjustsize.value === 1)
      if (hasManaged) firstManagedPush = false
      changed(false)
    }

    load()
    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointercancel', onPointerUp)
    el.addEventListener('lostpointercapture', finishDrag)
    root.addEventListener('pagehide', save)

    return {
      state: state,
      restored: function () { return restored },
      applyUserProperties: applyUserProperties,
      setAdjustSize: setAdjustSize,
      save: save,
      setLayout: function (patch) {
        if (!patch || typeof patch !== 'object') return
        if (patch.scale != null && isFinite(Number(patch.scale))) state.scale = clampScale(Number(patch.scale))
        if (patch.offsetX != null && isFinite(Number(patch.offsetX))) state.offsetX = clampOffset(Number(patch.offsetX))
        if (patch.offsetY != null && isFinite(Number(patch.offsetY))) state.offsetY = clampOffset(Number(patch.offsetY))
        if (patch.alignment && ALIGNMENTS[patch.alignment]) state.alignment = patch.alignment
        changed(true)
      },
      destroy: function () {
        finishDrag()
        if (saveTimer) root.clearTimeout(saveTimer)
        el.removeEventListener('pointerdown', onPointerDown)
        el.removeEventListener('pointermove', onPointerMove)
        el.removeEventListener('pointerup', onPointerUp)
        el.removeEventListener('pointercancel', onPointerUp)
        el.removeEventListener('lostpointercapture', finishDrag)
        root.removeEventListener('pagehide', save)
      },
    }
  }

  /*
   * Live2D 点击/拖拽互动（预览与导出共用，单一事实来源）。
   *
   * 碧蓝官方 model3.json 不声明 HitAreas，但每个 moc3 都内置官方命中部件
   * TouchHead / TouchSpecial / TouchBody；富互动模型还带 TouchDrag1..N /
   * TouchIdle1..N（对应 touch_dragN / touch_idleN 动作）。setupL2DHitAreas
   * 动态探测并注入 internalModel.settings.hitAreas，之后 model.hitTest() 即生效
   * （无需 fork 库）。
   * 动作播放/恢复由调用方（预览组件或导出运行时）通过回调实现，本模块只做状态机。
   */
  var L2D_DRAG_THRESHOLD = 6 // 位移超过该像素数判定为拖拽而非点击
  var L2D_MAX_NUM_AREAS = 40

  function probeDrawable(core, id) {
    return typeof core.getDrawableIndex === 'function' && core.getDrawableIndex(id) >= 0
  }

  function isValidOffset(v) {
    return typeof v === 'number' && isFinite(v) && v !== 0 && Math.abs(v) < 10000
  }

  function hasDragOffset(cfg) {
    return !!(cfg && (isValidOffset(cfg.offset_x) || isValidOffset(cfg.offset_y)))
  }

  function areaNameForDrawable(id) {
    if (!id) return ''
    if (/^TouchHead$/i.test(id)) return 'touch_head'
    if (/^TouchBody$/i.test(id)) return 'touch_body'
    if (/^TouchSpecial$/i.test(id)) return 'touch_special'
    if (/^Touch/i.test(id)) return id.replace(/^Touch/i, 'touch_').toLowerCase()
    return 'l2d_' + id.toLowerCase()
  }

  function groupShipL2dByDrawable(entries) {
    var map = {}
    if (!Array.isArray(entries)) return map
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i]
      if (!e || !e.draw_able_name) continue
      if (!map[e.draw_able_name]) map[e.draw_able_name] = []
      map[e.draw_able_name].push(e)
    }
    return map
  }

  /*
   * 发现并注入 moc3 自带的全部 Touch* 命中部件（以及 ship_l2d 配置引用的任意 drawable）。
   * 命中区 Name 直接用动作名（touch_body / touch_drag11 / touch_idle16 …），
   * 这样 hitTest() 返回的就是可直接播放的动作名。
   * 返回注入的 {Id: 动作名} 映射；无任何命中部件返回 null。
   */
  function setupL2DHitAreas(model, shipL2d) {
    var im = model && model.internalModel
    if (!im || !im.settings || !im.coreModel) return null
    var core = im.coreModel
    var found = {}
    var fixed = {
      TouchBody: 'touch_body',
      TouchHead: 'touch_head',
      TouchSpecial: 'touch_special',
    }
    var id
    for (id in fixed) if (probeDrawable(core, id)) found[id] = fixed[id]
    var miss = 0
    for (var i = 1; i <= L2D_MAX_NUM_AREAS; i++) {
      id = 'TouchDrag' + i
      if (probeDrawable(core, id)) { found[id] = 'touch_drag' + i; miss = 0 }
      else if (++miss >= 3) break
    }
    miss = 0
    for (var j = 1; j <= L2D_MAX_NUM_AREAS; j++) {
      id = 'TouchIdle' + j
      if (probeDrawable(core, id)) { found[id] = 'touch_idle' + j; miss = 0 }
      else if (++miss >= 3) break
    }
    // 补充 ship_l2d 官方配置声明的命中网格（如 TouchDrag / TouchIdle / 超断层编号 / ArtMesh*）
    if (Array.isArray(shipL2d)) {
      for (var k = 0; k < shipL2d.length; k++) {
        id = shipL2d[k] && shipL2d[k].draw_able_name
        if (id && !found[id] && probeDrawable(core, id)) {
          found[id] = areaNameForDrawable(id)
        }
      }
    }
    var defs = []
    for (id in found) defs.push({ Name: found[id], Id: id })
    if (!defs.length) return null
    im.settings.hitAreas = defs
    if (typeof im.setupHitAreas === 'function') im.setupHitAreas()
    return found
  }

  // 命中优先级：头 > 特殊 > 具体部位(拖拽/待机/官方规则网格) > 身体兜底（TouchBody 包围盒通常覆盖全身）
  function hitPriority(label) {
    if (/^touch_head/i.test(label)) return 5
    if (/^touch_special/i.test(label)) return 4
    if (/^touch_drag/i.test(label)) return 3
    if (/^l2d_/i.test(label)) return 3
    if (/^touch_idle/i.test(label)) return 2
    if (/^touch_body/i.test(label)) return 1
    return 0
  }

  function hitDefsAt(model, pt) {
    var im = model && model.internalModel
    var cm = im && im.coreModel
    var raw = cm && typeof cm.getModel === 'function' ? cm.getModel() : null
    var renderOrders = raw && raw.drawables && raw.drawables.renderOrders
    var names = []
    try { names = model.hitTest(pt.x, pt.y) || [] } catch (e) { names = [] }
    var out = []
    for (var i = 0; i < names.length; i++) {
      var n = names[i]
      var def = im && im.hitAreas && im.hitAreas[n]
      var area = Infinity
      var renderOrder = -1
      if (def) {
        if (renderOrders && typeof renderOrders[def.index] === 'number') {
          renderOrder = renderOrders[def.index]
        }
        if (im && typeof im.getDrawableBounds === 'function') {
          try {
            var b = im.getDrawableBounds(def.index, {})
            if (b && isFinite(b.width) && isFinite(b.height) && b.width > 0 && b.height > 0) {
              area = b.width * b.height
            }
          } catch (e) {}
        }
      }
      out.push({ name: n, id: def ? def.id : '', area: area, renderOrder: renderOrder })
    }
    return out
  }

  function hitLabelAt(model, pt) {
    var defs = hitDefsAt(model, pt)
    var best = null
    var bestP = -1
    for (var i = 0; i < defs.length; i++) {
      var p = hitPriority(defs[i].name)
      if (p > bestP) { bestP = p; best = defs[i].name }
    }
    return best
  }

  function pickArrayAction(arr, bag, key) {
    if (!arr || !arr.length) return null
    var idx = bag[key] || 0
    var act = arr[idx % arr.length]
    bag[key] = (idx + 1) % arr.length
    return act
  }

  function nearestPart(val, parts) {
    if (!Array.isArray(parts) || !parts.length) return val
    var best = parts[0]
    var bestD = Math.abs(val - best)
    for (var i = 1; i < parts.length; i++) {
      var d = Math.abs(val - parts[i])
      if (d < bestD) { best = parts[i]; bestD = d }
    }
    return best
  }

  function cfgRange(cfg) {
    var r = cfg && cfg.range
    if (Array.isArray(r) && r.length >= 2 && isFinite(r[0]) && isFinite(r[1])) return [Number(r[0]), Number(r[1])]
    return [0, 1]
  }

  function nextCircleValue(cfg, cur) {
    var parts = cfg.parts_data && Array.isArray(cfg.parts_data.parts) && cfg.parts_data.parts.length
      ? cfg.parts_data.parts.map(Number)
      : null
    if (parts && parts.length >= 2) {
      var idx = 0
      var bestD = Math.abs(cur - parts[0])
      for (var i = 1; i < parts.length; i++) {
        var d = Math.abs(cur - parts[i])
        if (d < bestD) { idx = i; bestD = d }
      }
      return parts[(idx + 1) % parts.length]
    }
    var r = cfgRange(cfg)
    var trig = cfg.action_trigger || {}
    var target = trig.target != null ? Number(trig.target) : r[1]
    return Math.abs(cur - target) < 0.05 ? r[0] : target
  }

  /*
   * l2dInteraction(model, el, opts) → { setEnabled(bool), hitAreas(), resetParams(), destroy() }
   *  opts:
   *    shipL2d               官方 ship_l2d 条目数组（空/缺失时回退原三部位+同名拖拽逻辑）
   *    play(label, fromDrag) 播放动作；fromDrag=true 表示拖拽触发（调用方不要记为“当前动作”）
   *    playScene(action, idleIdx) 可选：官方 action_trigger_active.idle 场景切换回调
   *    dragEnabled           是否允许拖拽（默认 true）
   *    dragLabels()          可用拖拽动作 label 列表（无则 []）
   *    revert()              拖拽结束恢复拖拽前的动作
   *    trace(msg)            可选：调试追踪回调
   */
  function l2dInteraction(model, el, opts) {
    opts = opts || {}
    var enabled = false
    var down = null
    var shipL2d = Array.isArray(opts.shipL2d) ? opts.shipL2d : []
    var byDrawable = groupShipL2dByDrawable(shipL2d)
    var hasCfg = shipL2d.length > 0
    var actionBags = {}
    // 官方 ship_l2d 持久参数状态（防止下一帧 idle 动作覆盖用户切换的换装/开关/拖拽状态）
    var paramState = {}
    var revertTimers = {}
    var im = model && model.internalModel
    var core = im && im.coreModel

    // 防御性：确保命中区已注入（导出模板可能已显式调用，重复注入无害）
    setupL2DHitAreas(model, shipL2d)

    function emitTrace(msg) {
      if (typeof opts.trace === 'function') opts.trace(msg)
    }

    function getParam(id, fallback) {
      if (!id) return fallback || 0
      if (Object.prototype.hasOwnProperty.call(paramState, id)) return paramState[id]
      if (core && typeof core.getParameterValueById === 'function') {
        try { return core.getParameterValueById(id) } catch (e) {}
      }
      return fallback || 0
    }

    function setParam(id, val, persist) {
      if (!id) return
      if (persist !== false) paramState[id] = val
      if (core && typeof core.setParameterValueById === 'function') {
        try { core.setParameterValueById(id, val) } catch (e) {}
      }
    }

    function clearRevert(id) {
      if (revertTimers[id]) {
        clearTimeout(revertTimers[id])
        delete revertTimers[id]
      }
    }

    function scheduleRevert(cfg) {
      var id = cfg && cfg.parameter
      if (!id || !(typeof cfg.revert === 'number' && cfg.revert > 0)) return
      clearRevert(id)
      var r = cfgRange(cfg)
      var backVal = typeof cfg.start_value === 'number' ? cfg.start_value : r[0]
      revertTimers[id] = setTimeout(function () {
        delete revertTimers[id]
        setParam(id, backVal, false)
        delete paramState[id]
      }, cfg.revert)
    }

    function applyParams() {
      if (!core) return
      for (var id in paramState) {
        if (Object.prototype.hasOwnProperty.call(paramState, id)) {
          try { core.setParameterValueById(id, paramState[id]) } catch (e) {}
        }
      }
    }

    if (im && typeof im.on === 'function') {
      im.on('afterMotionUpdate', applyParams)
    }

    function revertSceneParams(idleIdx) {
      if (!hasCfg) return
      for (var i = 0; i < shipL2d.length; i++) {
        var c = shipL2d[i]
        var ri = c.revert_idle_index
        if (!c.parameter || !ri) continue
        var match = String(ri) === '1' || (Array.isArray(ri) && ri.indexOf(idleIdx) >= 0)
        if (match) {
          clearRevert(c.parameter)
          delete paramState[c.parameter]
        }
      }
    }

    function triggerActionCfg(cfg, fromDrag) {
      var trig = cfg.action_trigger && typeof cfg.action_trigger === 'object' ? cfg.action_trigger : {}
      var active = cfg.action_trigger_active && typeof cfg.action_trigger_active === 'object' ? cfg.action_trigger_active : null
      var nextIdle = active && typeof active.idle === 'number' ? active.idle : null
      var act = trig.action
      if (Array.isArray(act)) act = pickArrayAction(act, actionBags, cfg.id || cfg.draw_able_name)
      if (!act && trig.type === 3 && Array.isArray(trig.action_list) && trig.action_list.length) {
        act = trig.action_list[0].action
      }
      if (nextIdle !== null) revertSceneParams(nextIdle)
      if (typeof opts.playScene === 'function' && nextIdle !== null) {
        emitTrace('ship_l2d ' + cfg.draw_able_name + ' → ' + (act || 'idle') + ' (idle' + (nextIdle || '') + ')')
        opts.playScene(act || 'idle', nextIdle)
        return true
      }
      if (act && opts.play) {
        var target = (act === 'idle' && nextIdle !== null) ? (nextIdle > 0 ? 'idle' + nextIdle : 'idle') : act
        emitTrace('ship_l2d ' + cfg.draw_able_name + ' → ' + target)
        opts.play(target, !!fromDrag)
        return true
      }
      return false
    }

    function matchedConfigsAt(defs) {
      var out = []
      if (!hasCfg || !defs.length) return out
      // 优先按部位优先级（高→低）；同优先级按包围盒面积从小到大，避免大框吞掉小框
      var sorted = defs.slice().sort(function (a, b) {
        var dp = hitPriority(b.name) - hitPriority(a.name)
        if (dp !== 0) return dp
        var aa = typeof a.area === 'number' && isFinite(a.area) ? a.area : Infinity
        var ab = typeof b.area === 'number' && isFinite(b.area) ? b.area : Infinity
        return aa - ab
      })
      for (var i = 0; i < sorted.length; i++) {
        var list = byDrawable[sorted[i].id]
        if (!list) continue
        for (var j = 0; j < list.length; j++) out.push(list[j])
      }
      return out
    }

    function clientPoint(e) {
      var r = el.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }

    function onPointerDown(e) {
      if (!enabled) return
      if (e.button != null && e.button !== 0) return
      var pt = clientPoint(e)
      var defs = hitDefsAt(model, pt)
      var label = null
      var bestP = -1
      for (var i = 0; i < defs.length; i++) {
        var p = hitPriority(defs[i].name)
        if (p > bestP) { bestP = p; label = defs[i].name }
      }
      var cfgs = matchedConfigsAt(defs)
      var dragCfgs = []
      var starts = {}
      if (hasCfg && opts.dragEnabled !== false) {
        for (var j = 0; j < cfgs.length; j++) {
          var c = cfgs[j]
          if (hasDragOffset(c) && c.parameter) {
            dragCfgs.push(c)
            starts[c.parameter] = getParam(c.parameter, c.start_value || 0)
            clearRevert(c.parameter)
          }
        }
      }
      down = {
        x: pt.x,
        y: pt.y,
        label: label,
        defs: defs,
        cfgs: cfgs,
        dragCfgs: dragCfgs,
        starts: starts,
        dragTriggered: {},
        dragged: false,
      }
    }

    function onPointerMove(e) {
      if (!enabled || !down) return
      var pt = clientPoint(e)
      var dx = pt.x - down.x
      var dy = pt.y - down.y
      var moved = Math.sqrt(dx * dx + dy * dy) > L2D_DRAG_THRESHOLD
      if (moved) down.dragged = true
      if (!down.dragged || opts.dragEnabled === false) return

      // 官方 ship_l2d 拖拽参数驱动
      if (down.dragCfgs.length) {
        for (var i = 0; i < down.dragCfgs.length; i++) {
          var c = down.dragCfgs[i]
          var vertical = isValidOffset(c.offset_y)
          var offset = vertical ? c.offset_y : c.offset_x
          var delta = vertical ? -dy : dx
          var dist = Math.max(30, Math.abs(offset))
          var r = cfgRange(c)
          var span = c.range_abs ? (r[1] - r[0]) : 1
          var next = down.starts[c.parameter] + (delta / dist) * (offset >= 0 ? 1 : -1) * span
          if (next < r[0]) next = r[0]
          if (next > r[1]) next = r[1]
          setParam(c.parameter, next, true)
          var trig = c.action_trigger && typeof c.action_trigger === 'object' ? c.action_trigger : null
          if (trig && (trig.type === 1 || trig.type === 3) && !down.dragTriggered[c.id || c.parameter]) {
            var thr = typeof trig.num === 'number' ? trig.num : r[1] * 0.85
            if (Math.abs(next - down.starts[c.parameter]) >= Math.abs(thr - r[0]) * 0.85 || Math.abs(delta) >= dist * 0.9) {
              down.dragTriggered[c.id || c.parameter] = true
              triggerActionCfg(c, true)
            }
          }
        }
        return
      }

      // 回退：非配置型拖拽仅在首次越阈值时触发同名 touch_drag*
      if (moved && !down.fallbackDragged) {
        down.fallbackDragged = true
        var label = null
        if (down.label && /^touch_drag/i.test(down.label)) label = down.label
        if (!label) {
          var labels = (opts.dragLabels && opts.dragLabels()) || []
          if (labels.length) label = labels[Math.floor(Math.random() * labels.length)]
        }
        if (label && opts.play) opts.play(label, true)
      }
    }

    // 点按互动只保留三个固定部位：摸头 / 摸身体 / 特殊。
    function isTapLabel(label) {
      return /^touch_(head|body|special)$/i.test(label || '')
    }

    function onPointerUp() {
      if (!enabled || !down) return
      var d = down
      down = null
      if (d.dragged) {
        // 松手时处理官方档位吸附（parts_data.parts）与自动回弹（revert > 0）
        for (var i = 0; i < d.dragCfgs.length; i++) {
          var c = d.dragCfgs[i]
          if (c.revert > 0) {
            scheduleRevert(c)
          } else if (c.parts_data && Array.isArray(c.parts_data.parts) && c.parts_data.parts.length) {
            var cur = getParam(c.parameter, 0)
            setParam(c.parameter, nearestPart(cur, c.parts_data.parts.map(Number)), true)
          }
        }
        return
      }
      // 官方 ship_l2d 点击规则优先（type === 2）：
      // 切换场景时已精准复位上一阶段的待机框位置参数（Paramdaijikuangweizhi* 等），
      // 幽灵框不再残留；这里仅按“优先级高→低、同级面积小→大”做确定性命中。
      if (d.cfgs.length) {
        var clickCfg = null
        for (var j = 0; j < d.cfgs.length; j++) {
          var t = d.cfgs[j].action_trigger
          if (t && typeof t === 'object' && t.type === 2) {
            clickCfg = d.cfgs[j]
            break
          }
        }
        if (clickCfg) {
          var trig = clickCfg.action_trigger
          if (trig.circle && clickCfg.parameter) {
            var nv = nextCircleValue(clickCfg, getParam(clickCfg.parameter, clickCfg.start_value || 0))
            clearRevert(clickCfg.parameter)
            setParam(clickCfg.parameter, nv, true)
            emitTrace('ship_l2d ' + clickCfg.draw_able_name + ' 切换参数 ' + clickCfg.parameter + ' = ' + nv)
            if (clickCfg.revert > 0) scheduleRevert(clickCfg)
            return
          }
          if (triggerActionCfg(clickCfg, false)) return
          if (trig.target != null && clickCfg.parameter) {
            clearRevert(clickCfg.parameter)
            setParam(clickCfg.parameter, Number(trig.target), true)
            emitTrace('ship_l2d ' + clickCfg.draw_able_name + ' 设参数 ' + clickCfg.parameter + ' = ' + trig.target)
            if (clickCfg.revert > 0) scheduleRevert(clickCfg)
            return
          }
        }
      }
      // 兜底：三固定部位触摸动画与语音
      if (d.label && isTapLabel(d.label) && opts.play) opts.play(d.label, false)
    }

    function onPointerCancel() {
      if (!enabled || !down) return
      down = null
    }

    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointercancel', onPointerCancel)

    return {
      setEnabled: function (v) {
        enabled = !!v
        if (!enabled) down = null
      },
      hitAreas: function () {
        var im2 = model && model.internalModel
        return (im2 && im2.hitAreas) ? Object.keys(im2.hitAreas) : []
      },
      resetParams: function () {
        for (var id in revertTimers) clearRevert(id)
        paramState = {}
      },
      destroy: function () {
        for (var id in revertTimers) clearRevert(id)
        if (im && typeof im.off === 'function') im.off('afterMotionUpdate', applyParams)
        el.removeEventListener('pointerdown', onPointerDown)
        el.removeEventListener('pointermove', onPointerMove)
        el.removeEventListener('pointerup', onPointerUp)
        el.removeEventListener('pointercancel', onPointerCancel)
      },
    }
  }

  /*
   * l2dHitAreaRects(model, shipL2d) → [{ label, kind, rect:{x,y,w,h} }]（画布坐标系，供命中区叠加显示）。
   * 命中区包围盒来自 drawable 顶点（模型空间），经模型世界变换换算到屏幕坐标。
   * 传入 shipL2d 时按官方规则标注点击/拖拽/切换语义，并过滤尺寸过小的休眠区域。
   */
  function describeHitArea(name, id, byDrawable) {
    var baseLabel = name.replace(/^touch_/, '')
    var list = id ? byDrawable[id] : null
    if (!list || !list.length) {
      var kind = /^drag/i.test(baseLabel) ? 'drag' : (/^idle/i.test(baseLabel) ? 'idle' : baseLabel)
      return { label: baseLabel, kind: kind }
    }
    var clickCfg = null
    var dragCfg = null
    for (var i = 0; i < list.length; i++) {
      var c = list[i]
      if (!clickCfg && c.action_trigger && c.action_trigger.type === 2) clickCfg = c
      if (!dragCfg && hasDragOffset(c) && c.parameter) dragCfg = c
    }
    if (clickCfg) {
      var trig = clickCfg.action_trigger
      var active = clickCfg.action_trigger_active
      var act = Array.isArray(trig.action) ? (trig.action[0] + '…') : trig.action
      if (trig.circle && clickCfg.parameter) {
        return { label: id + ' ↻', kind: 'click' }
      }
      if (active && typeof active.idle === 'number') {
        if (active.idle === 0) return { label: id + ' ↩ idle', kind: 'idle-reset' }
        return { label: id + ' → idle' + active.idle, kind: 'idle' }
      }
      if (act) {
        return { label: id + ' → ' + act, kind: 'click' }
      }
    }
    if (dragCfg) {
      var axis = isValidOffset(dragCfg.offset_y) ? '↕' : '↔'
      return { label: id + ' ' + axis, kind: 'drag' }
    }
    var fallbackKind = /^drag/i.test(baseLabel) ? 'drag' : (/^idle/i.test(baseLabel) ? 'idle' : baseLabel)
    return { label: baseLabel, kind: fallbackKind }
  }

  function l2dHitAreaRects(model, shipL2d) {
    var im = model && model.internalModel
    if (!im || !im.hitAreas) return []
    var byDrawable = groupShipL2dByDrawable(shipL2d)
    var out = []
    var names = Object.keys(im.hitAreas)
    for (var i = 0; i < names.length; i++) {
      var def = im.hitAreas[names[i]]
      var b = null
      try { b = im.getDrawableBounds(def.index, {}) } catch (e) { b = null }
      if (!b || !isFinite(b.x) || !isFinite(b.y)) continue
      var corners = [
        model.toGlobal({ x: b.x, y: b.y }),
        model.toGlobal({ x: b.x + b.width, y: b.y }),
        model.toGlobal({ x: b.x, y: b.y + b.height }),
        model.toGlobal({ x: b.x + b.width, y: b.y + b.height }),
      ]
      var minX = Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x)
      var maxX = Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x)
      var minY = Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y)
      var maxY = Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y)
      if (maxX - minX < 2 || maxY - minY < 2) continue
      var meta = describeHitArea(names[i], def.id, byDrawable)
      var rw = maxX - minX, rh = maxY - minY
      out.push({ label: meta.label, kind: meta.kind, area: rw * rh, rect: { x: minX, y: minY, w: rw, h: rh } })
    }
    // 大框先画、小框后画（小框标签与边框浮在上面不被遮挡）
    out.sort(function (a, b) { return b.area - a.area })
    return out
  }

  /*
   * 复位 Cubism 模型参数（兼容 pixi-live2d-display Cubism 4 的 coreModel.getModel().parameters）。
   * - hitboxOnly=true：仅把待机框位置/触发区参数（Paramdaijikuangweizhi* / Paramtouch_idle* 等）
   *   复位回默认值，让上一阶段的幽灵碰撞盒消失，同时保留过渡动作与换装状态参数（如 Param141）。
   * - hitboxOnly=false：全量复位所有参数回 defaultValues（用于返回默认 idle:0 或下拉切换全新主动画）。
   */
  var HITBOX_PARAM_RE = /daijikuang|kuangweizhi|touch_idle|touchbox|hitarea|hitbox/i
  function resetL2DParams(model, hitboxOnly) {
    var im = model && model.internalModel
    var cm = im && im.coreModel
    var raw = cm && typeof cm.getModel === 'function' ? cm.getModel() : null
    var p = raw && raw.parameters
    if (!p || !p.count || !p.values || !p.defaultValues) return 0
    var ids = p.ids || []
    var resetCount = 0
    for (var i = 0; i < p.count; i++) {
      if (hitboxOnly) {
        var pid = ids[i] ? String(ids[i]) : ''
        if (!pid || !HITBOX_PARAM_RE.test(pid)) continue
      }
      if (p.values[i] !== p.defaultValues[i]) {
        p.values[i] = p.defaultValues[i]
        resetCount++
      }
    }
    return resetCount
  }

  /*
   * 规范化 Cubism 4 动作曲线顺序（幂等）。
   * Live2D Cubism Web Framework 的 CubismMotion.doUpdateParameters 假设 curves 严格按
   * Model(0) → Parameter(1) → PartOpacity(2) 分段排列，遇到首个 PartOpacity 即终止 Parameter 循环。
   * 碧蓝大量新皮肤 motion3.json 为 Parameter/PartOpacity/Parameter 混排（如 aerbien_5 idle16），
   * 导致排在首个 PartOpacity 之后的 Parameter 曲线（如移动 TouchIdle17~20 碰撞盒的 Param408）被静默丢弃。
   * 原地稳定排序不会影响 curve.baseSegmentIndex/segmentCount。
   */
  function normalizeL2DMotion(motion) {
    var md = motion && motion._motionData
    if (!md || !Array.isArray(md.curves) || md.curves.length < 2) return false
    if (motion.__curvesNormalized) return false
    var needSort = false
    for (var i = 1; i < md.curves.length; i++) {
      if ((md.curves[i].type | 0) < (md.curves[i - 1].type | 0)) {
        needSort = true
        break
      }
    }
    if (needSort) {
      md.curves.sort(function (a, b) { return (a.type | 0) - (b.type | 0) })
    }
    motion.__curvesNormalized = true
    return needSort
  }

  /*
   * 壁纸端浮动「互动控制」面板（Live2D / Spine / 双形态共用，单一事实来源）。
   * 视觉复刻软件预览页磨砂玻璃风格，可最小化为右上角半透明图标按钮（默认收起，避免遮挡桌面）。
   * - 面板内所有点击/滚轮/拖拽事件均 stopPropagation，绝不穿透误触角色互动或平移。
   * - 展开/收起及开关偏好通过独立 storageKey 持久化到 localStorage。
   * - 与 WE 属性面板双向同步：外部调用 hud.sync(partial) 更新 UI；面板点击触发回调。
   */
  var HUD_STYLE_ID = 'azl-hud-panel-style'
  function ensureHudStyle() {
    if (typeof document === 'undefined' || document.getElementById(HUD_STYLE_ID)) return
    var css = [
      '@keyframes azlHudIn{from{opacity:0;transform:translate3d(0,-6px,0) scale(.92);}to{opacity:1;transform:translate3d(0,0,0) scale(1);}}',
      '@keyframes azlHudChipIn{from{opacity:0;transform:scale(.82);}to{transform:scale(1);}}',
      '@keyframes azlHudBodyIn{from{opacity:0;transform:translate3d(0,-4px,0);}to{opacity:1;transform:translate3d(0,0,0);}}',
      '.azl-hud{position:fixed;top:16px;right:16px;z-index:30;width:248px;max-height:calc(100vh - 32px);overflow:hidden;transform-origin:top right;font-family:"Noto Serif SC","Source Han Serif SC","STSong","Segoe UI","PingFang SC","Microsoft YaHei",serif;',
      'background:linear-gradient(165deg,rgba(24,34,58,.80),rgba(10,14,24,.70));',
      'border:1px solid rgba(255,255,255,.15);border-radius:18px;padding:12px 12px 10px;',
      'box-shadow:0 18px 48px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.08);',
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);color:rgba(240,235,227,.92);',
      'user-select:none;animation:azlHudIn .24s cubic-bezier(.22,1,.36,1) backwards;transition:opacity .18s ease,box-shadow .18s ease,border-color .18s ease;}',
      '.azl-hud,.azl-hud *{box-sizing:border-box;}',
      '.azl-hud.collapsed{width:40px;height:40px;padding:0;border-radius:13px;opacity:.62;animation:azlHudChipIn .2s cubic-bezier(.22,1,.36,1) backwards;}',
      '.azl-hud.collapsed:hover{opacity:1;border-color:rgba(201,168,76,.55);box-shadow:0 10px 26px rgba(0,0,0,.45);}',
      '.azl-hud-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:nowrap;gap:8px;min-height:24px;margin-bottom:10px;}',
      '.azl-hud.collapsed .azl-hud-head{width:100%;height:100%;margin-bottom:0;justify-content:center;gap:0;}',
      '.azl-hud-title{display:inline-flex;align-items:center;gap:7px;height:24px;line-height:1;white-space:nowrap;flex-shrink:0;font-size:13px;letter-spacing:2.5px;font-weight:500;color:rgba(240,235,227,.94);}',
      '.azl-hud.collapsed .azl-hud-title{display:none;}',
      '.azl-hud-dot{display:block;flex-shrink:0;width:6px;height:6px;border-radius:50%;background:#c9a84c;box-shadow:0 0 8px rgba(201,168,76,.85);}',
      '.azl-hud-toggle{width:24px;height:24px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border:none;border-radius:8px;',
      'background:rgba(0,0,0,.35);color:rgba(255,255,255,.78);font-size:14px;line-height:1;cursor:pointer;padding:0;transition:background .18s,color .18s;}',
      '.azl-hud.collapsed .azl-hud-toggle{width:100%;height:100%;border-radius:12px;background:transparent;color:rgba(240,235,227,.95);}',
      '.azl-hud-toggle:hover{background:rgba(255,255,255,.16);color:#fff;}',
      '.azl-hud.collapsed .azl-hud-toggle:hover{background:rgba(255,255,255,.08);}',
      '.azl-hud-toggle svg{width:18px;height:18px;display:block;}',
      '.azl-hud-body{display:block;max-height:calc(100vh - 90px);overflow-y:auto;overscroll-behavior:contain;animation:azlHudBodyIn .26s cubic-bezier(.22,1,.36,1) .03s both;}',
      '.azl-hud-body::-webkit-scrollbar{width:4px;}',
      '.azl-hud-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.2);border-radius:999px;}',
      '.azl-hud.collapsed .azl-hud-body{display:none;}',
      '.azl-hud-dual{margin-bottom:8px;}',
      '.azl-hud-dual-lbl{font-size:11px;letter-spacing:1px;color:rgba(255,255,255,.58);margin:0 2px 4px;}',
      '.azl-hud-dual-seg{display:flex;gap:3px;background:rgba(0,0,0,.4);border-radius:12px;padding:3px;}',
      '.azl-hud-dual-btn{flex:1;border:none;border-radius:9px;padding:6px 8px;background:transparent;color:rgba(255,255,255,.72);font-size:12px;cursor:pointer;transition:all .2s;}',
      '.azl-hud-dual-btn:hover{color:#fff;background:rgba(255,255,255,.08);}',
      '.azl-hud-dual-btn.active{color:#fff;background:linear-gradient(120deg,rgba(201,168,76,.9),rgba(74,111,165,.85));box-shadow:0 3px 12px rgba(201,168,76,.35);}',
      '.azl-hud-seg{position:relative;display:flex;background:rgba(0,0,0,.4);border-radius:12px;padding:3px;margin-bottom:8px;}',
      '.azl-hud-seg-thumb{position:absolute;top:3px;left:3px;width:calc(50% - 3px);height:calc(100% - 6px);border-radius:10px;',
      'background:linear-gradient(120deg,rgba(74,111,165,.92),rgba(133,205,202,.85));box-shadow:0 4px 14px rgba(74,111,165,.42);',
      'transition:transform .26s cubic-bezier(.22,1,.36,1);pointer-events:none;}',
      '.azl-hud-seg.on-interact .azl-hud-seg-thumb{transform:translateX(100%);}',
      '.azl-hud-seg-btn{position:relative;flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:7px 0;',
      'font-size:12.5px;letter-spacing:2px;color:rgba(255,255,255,.76);cursor:pointer;border:none;background:transparent;transition:color .2s;}',
      '.azl-hud-seg-btn.active{color:#fff;font-weight:500;text-shadow:0 1px 4px rgba(0,0,0,.4);}',
      '.azl-hud-seg-btn svg{width:14px;height:14px;flex:none;}',
      '.azl-hud-row{display:flex;align-items:center;gap:9px;padding:6px 4px;border-radius:11px;transition:background .18s;}',
      '.azl-hud-row:hover{background:rgba(255,255,255,.05);}',
      '.azl-hud-ico{width:26px;height:26px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:9px;',
      'background:rgba(255,255,255,.07);color:rgba(240,235,227,.82);transition:background .2s,color .2s;}',
      '.azl-hud-ico.on{color:#c9a84c;background:rgba(201,168,76,.22);}',
      '.azl-hud-ico svg{width:15px;height:15px;}',
      '.azl-hud-txt{flex:1;min-width:0;font-size:12.5px;letter-spacing:.8px;color:rgba(240,235,227,.92);line-height:1.25;}',
      '.azl-hud-txt small{display:block;font-size:10px;color:rgba(240,235,227,.5);letter-spacing:.3px;margin-top:2px;line-height:1.3;}',
      '.azl-hud-sw{position:relative;flex:none;width:38px;height:22px;display:inline-block;cursor:pointer;}',
      '.azl-hud-sw input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer;}',
      '.azl-hud-sw-track{position:absolute;inset:0;border-radius:999px;background:rgba(255,255,255,.15);transition:background .22s ease;}',
      '.azl-hud-sw-thumb{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;',
      'box-shadow:0 2px 6px rgba(0,0,0,.4);transition:transform .24s cubic-bezier(.22,1,.36,1);}',
      '.azl-hud-sw input:checked ~ .azl-hud-sw-track{background:linear-gradient(120deg,rgba(201,168,76,.92),rgba(180,120,140,.86));}',
      '.azl-hud-sw input:checked ~ .azl-hud-sw-thumb{transform:translateX(16px);}',
      '.azl-hud-sw input:focus-visible ~ .azl-hud-sw-track{outline:2px solid #c9a84c;outline-offset:2px;}',
      '.azl-hud-reset{margin-top:7px;width:100%;display:flex;align-items:center;justify-content:center;gap:6px;padding:7px 10px;',
      'border:1px solid rgba(255,255,255,.14);border-radius:11px;background:rgba(255,255,255,.06);',
      'color:rgba(240,235,227,.9);font-size:12px;letter-spacing:1.5px;cursor:pointer;transition:all .18s;}',
      '.azl-hud-reset:hover{background:rgba(201,168,76,.22);border-color:rgba(201,168,76,.5);color:#fff;}',
      '.azl-hud-reset:active{transform:scale(.98);}',
      '.azl-hud-reset svg{width:14px;height:14px;transition:transform .35s ease;}',
      '.azl-hud-reset.spinning svg{transform:rotate(-360deg);}',
      '.azl-hud-sub{position:relative;margin-top:8px;padding:10px 12px 9px 14px;max-height:92px;overflow-y:auto;',
      'border-radius:12px;background:rgba(0,0,0,.42);border:1px solid rgba(255,255,255,.11);',
      'font-size:12px;line-height:1.6;color:rgba(255,255,255,.92);text-shadow:0 1px 3px rgba(0,0,0,.7);}',
      '.azl-hud-sub.empty{color:rgba(255,255,255,.42);font-size:11.5px;padding-left:12px;}',
      '.azl-hud-sub-who{display:block;font-size:10px;letter-spacing:1.5px;color:#c9a84c;margin-bottom:2px;}',
    ].join('')
    var st = document.createElement('style')
    st.id = HUD_STYLE_ID
    st.textContent = css
    document.head.appendChild(st)
  }

  var HUD_ICONS = {
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    drag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l3 3"/></svg>',
    hand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11v-2a2 2 0 0 1 4 0v2M7 11h4M9 11v5M13 8a2 2 0 0 1 4 0v4M15 12v5"/><path d="M15 12h2a2 2 0 0 1 2 2v2a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5v-1"/></svg>',
    voice: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
    subtitle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/></svg>',
    hit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>',
    track: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4l6 15 2.2-6.8L20 10 5 4z"/></svg>',
    intro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v16l13-8-13-8z"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  }

  function createHudPanel(opts) {
    opts = opts || {}
    if (typeof document === 'undefined' || !document.body) {
      return { sync: function () {}, setSubtitle: function () {}, destroy: function () {} }
    }
    ensureHudStyle()

    var storageKey = opts.storageKey ? (String(opts.storageKey) + ':hud') : ''
    var saved = {}
    if (storageKey && root.localStorage) {
      try { saved = JSON.parse(root.localStorage.getItem(storageKey) || '{}') || {} } catch (e) { saved = {} }
    }

    var state = {
      collapsed: saved.collapsed != null ? !!saved.collapsed : (opts.defaultCollapsed !== false),
      adjustSize: !!opts.adjustSize,
      interact: saved.interact != null ? !!saved.interact : (opts.interact !== false),
      voice: saved.voice != null ? !!saved.voice : (opts.voice !== false),
      subtitle: saved.subtitle != null ? !!saved.subtitle : (opts.subtitle !== false),
      showHitAreas: saved.showHitAreas != null ? !!saved.showHitAreas : !!opts.showHitAreas,
      mouseTrack: saved.mouseTrack != null ? !!saved.mouseTrack : (opts.mouseTrack !== false),
      intro: saved.intro != null ? !!saved.intro : (opts.intro !== false),
    }

    function persist() {
      if (!storageKey || !root.localStorage) return
      try {
        root.localStorage.setItem(storageKey, JSON.stringify({
          collapsed: state.collapsed,
          interact: state.interact,
          voice: state.voice,
          subtitle: state.subtitle,
          showHitAreas: state.showHitAreas,
          mouseTrack: state.mouseTrack,
          intro: state.intro,
        }))
      } catch (e) {}
    }

    var panel = document.createElement('div')
    panel.className = 'azl-hud' + (state.collapsed ? ' collapsed' : '')
    panel.id = 'azl-hud-panel'
    panel.setAttribute('role', 'region')
    panel.setAttribute('aria-label', '互动控制')

    // 阻止面板内事件冒泡/穿透到壁纸画布
    ;['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'wheel'].forEach(function (evt) {
      panel.addEventListener(evt, function (e) { e.stopPropagation() })
    })

    var head = document.createElement('div')
    head.className = 'azl-hud-head'
    var titleEl = document.createElement('span')
    titleEl.className = 'azl-hud-title'
    titleEl.innerHTML = '<span class="azl-hud-dot"></span>互动控制'
    var toggleBtn = document.createElement('button')
    toggleBtn.type = 'button'
    toggleBtn.className = 'azl-hud-toggle'
    head.appendChild(titleEl)
    head.appendChild(toggleBtn)
    panel.appendChild(head)

    function renderToggleBtn() {
      if (state.collapsed) {
        toggleBtn.innerHTML = HUD_ICONS.gear
        toggleBtn.title = '展开互动控制面板'
        toggleBtn.setAttribute('aria-label', '展开互动控制面板')
        toggleBtn.setAttribute('aria-expanded', 'false')
      } else {
        toggleBtn.textContent = '−'
        toggleBtn.title = '最小化到右上角'
        toggleBtn.setAttribute('aria-label', '最小化互动控制面板')
        toggleBtn.setAttribute('aria-expanded', 'true')
      }
      panel.classList.toggle('collapsed', state.collapsed)
    }
    toggleBtn.addEventListener('click', function () {
      state.collapsed = !state.collapsed
      renderToggleBtn()
      persist()
    })
    renderToggleBtn()

    var body = document.createElement('div')
    body.className = 'azl-hud-body'
    panel.appendChild(body)

    // 双形态切换（仅双形态壁纸显示）
    if (opts.dualForm && typeof opts.onFormChange === 'function') {
      var dualWrap = document.createElement('div')
      dualWrap.className = 'azl-hud-dual'
      var dualLbl = document.createElement('div')
      dualLbl.className = 'azl-hud-dual-lbl'
      dualLbl.textContent = '形态切换'
      var dualSeg = document.createElement('div')
      dualSeg.className = 'azl-hud-dual-seg'
      ;[
        { id: 'live2d', label: 'Live2D' },
        { id: 'spine', label: 'Spine' },
      ].forEach(function (item) {
        var b = document.createElement('button')
        b.type = 'button'
        b.className = 'azl-hud-dual-btn' + (opts.dualForm === item.id ? ' active' : '')
        b.textContent = item.label
        b.addEventListener('click', function () {
          if (opts.dualForm !== item.id) opts.onFormChange(item.id)
        })
        dualSeg.appendChild(b)
      })
      dualWrap.appendChild(dualLbl)
      dualWrap.appendChild(dualSeg)
      body.appendChild(dualWrap)
    }

    // 拖拽 / 互动 分段切换
    var seg = document.createElement('div')
    seg.className = 'azl-hud-seg'
    var thumb = document.createElement('div')
    thumb.className = 'azl-hud-seg-thumb'
    var dragBtn = document.createElement('button')
    dragBtn.type = 'button'
    dragBtn.className = 'azl-hud-seg-btn'
    dragBtn.innerHTML = HUD_ICONS.drag + '拖拽'
    dragBtn.title = '拖动调整位置，滚轮缩放大小'
    var interBtn = document.createElement('button')
    interBtn.type = 'button'
    interBtn.className = 'azl-hud-seg-btn'
    interBtn.innerHTML = HUD_ICONS.hand + '互动'
    interBtn.title = '点击/拖拽角色触发互动'
    seg.appendChild(thumb)
    seg.appendChild(dragBtn)
    seg.appendChild(interBtn)
    body.appendChild(seg)

    function renderSeg() {
      var onInteract = !state.adjustSize && state.interact
      seg.classList.toggle('on-interact', !state.adjustSize)
      dragBtn.classList.toggle('active', state.adjustSize)
      interBtn.classList.toggle('active', !state.adjustSize)
      dragBtn.setAttribute('aria-pressed', state.adjustSize ? 'true' : 'false')
      interBtn.setAttribute('aria-pressed', onInteract ? 'true' : 'false')
    }
    dragBtn.addEventListener('click', function () {
      state.adjustSize = true
      renderSeg()
      if (opts.onChange) opts.onChange('adjustSize', true)
    })
    interBtn.addEventListener('click', function () {
      state.adjustSize = false
      state.interact = true
      renderSeg()
      persist()
      if (opts.onChange) {
        opts.onChange('adjustSize', false)
        opts.onChange('interact', true)
      }
    })
    renderSeg()

    // 开关行工厂
    var switchRefs = {}
    function addSwitch(key, iconSvg, label, desc, title) {
      var row = document.createElement('div')
      row.className = 'azl-hud-row'
      var ico = document.createElement('span')
      ico.className = 'azl-hud-ico' + (state[key] ? ' on' : '')
      ico.innerHTML = iconSvg
      var txt = document.createElement('div')
      txt.className = 'azl-hud-txt'
      txt.textContent = label
      if (desc) {
        var sm = document.createElement('small')
        sm.textContent = desc
        txt.appendChild(sm)
      }
      var sw = document.createElement('label')
      sw.className = 'azl-hud-sw'
      sw.title = title || label
      var inp = document.createElement('input')
      inp.type = 'checkbox'
      inp.setAttribute('role', 'switch')
      inp.setAttribute('aria-label', label)
      inp.checked = !!state[key]
      var track = document.createElement('span')
      track.className = 'azl-hud-sw-track'
      var knob = document.createElement('span')
      knob.className = 'azl-hud-sw-thumb'
      sw.appendChild(inp)
      sw.appendChild(track)
      sw.appendChild(knob)
      inp.addEventListener('change', function () {
        state[key] = !!inp.checked
        ico.classList.toggle('on', state[key])
        persist()
        if (opts.onChange) opts.onChange(key, state[key])
      })
      row.appendChild(ico)
      row.appendChild(txt)
      row.appendChild(sw)
      body.appendChild(row)
      switchRefs[key] = { inp: inp, ico: ico }
    }

    if (opts.hasVoice !== false) {
      addSwitch('voice', HUD_ICONS.voice, '互动语音', '点击角色时播放台词', '切换互动语音')
      addSwitch('subtitle', HUD_ICONS.subtitle, '显示台词', '在壁纸下方显示字幕', '切换字幕显示')
    }
    addSwitch('showHitAreas', HUD_ICONS.hit, '交互区域', '显示点击可触发区域', '切换交互区域显示')
    if (opts.hasTrack) {
      addSwitch('mouseTrack', HUD_ICONS.track, '鼠标追踪', '角色视线跟随鼠标', '切换鼠标追踪')
    }
    if (opts.hasIntro) {
      addSwitch('intro', HUD_ICONS.intro, '开场动画', '登录动作播一次再回待机', '切换开场动画')
    }

    // 一键重置按钮
    if (typeof opts.onReset === 'function') {
      var resetBtn = document.createElement('button')
      resetBtn.type = 'button'
      resetBtn.className = 'azl-hud-reset'
      resetBtn.innerHTML = HUD_ICONS.reset + '一键重置'
      resetBtn.title = '重置参数与表情，回到初始待机动画'
      resetBtn.addEventListener('click', function () {
        resetBtn.classList.remove('spinning')
        void resetBtn.offsetWidth
        resetBtn.classList.add('spinning')
        opts.onReset()
      })
      body.appendChild(resetBtn)
    }

    // 底部台词预览框
    var subBox = document.createElement('div')
    subBox.className = 'azl-hud-sub empty'
    subBox.textContent = '点击角色互动，台词显示在这里'
    body.appendChild(subBox)

    function setSubtitle(text) {
      if (!text) {
        subBox.className = 'azl-hud-sub empty'
        subBox.textContent = '点击角色互动，台词显示在这里'
        return
      }
      subBox.className = 'azl-hud-sub'
      subBox.innerHTML = ''
      if (opts.subtitleWho) {
        var who = document.createElement('span')
        who.className = 'azl-hud-sub-who'
        who.textContent = opts.subtitleWho
        subBox.appendChild(who)
      }
      subBox.appendChild(document.createTextNode(String(text)))
    }

    function sync(partial) {
      if (!partial || typeof partial !== 'object') return
      Object.keys(partial).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(state, k)) return
        state[k] = !!partial[k]
        if (switchRefs[k]) {
          switchRefs[k].inp.checked = state[k]
          switchRefs[k].ico.classList.toggle('on', state[k])
        }
      })
      renderSeg()
    }

    // 若从 localStorage 恢复了偏好，立即回调宿主同步运行时状态
    function applyRestored() {
      if (!opts.onChange) return
      if (opts.hasVoice !== false) {
        if (saved.voice != null) opts.onChange('voice', state.voice)
        if (saved.subtitle != null) opts.onChange('subtitle', state.subtitle)
      }
      if (saved.showHitAreas != null) opts.onChange('showHitAreas', state.showHitAreas)
      if (opts.hasTrack && saved.mouseTrack != null) opts.onChange('mouseTrack', state.mouseTrack)
      if (opts.hasIntro && saved.intro != null) opts.onChange('intro', state.intro)
      if (saved.interact != null) opts.onChange('interact', state.interact)
    }

    document.body.appendChild(panel)
    applyRestored()

    return {
      state: state,
      sync: sync,
      setSubtitle: setSubtitle,
      destroy: function () {
        if (panel.parentNode) panel.parentNode.removeChild(panel)
      },
    }
  }

  root.WallpaperLayout = {
    MARGIN: MARGIN,
    MIN_SCALE: MIN_SCALE,
    MAX_SCALE: MAX_SCALE,
    MAX_OFFSET: MAX_OFFSET,
    ALIGN_ORDER: ALIGN_ORDER,
    ALIGNMENTS: ALIGNMENTS,
    clampScale: clampScale,
    clampOffset: clampOffset,
    fitFactor: fitFactor,
    anchor: anchor,
    spineCamera: spineCamera,
    measureL2DContent: measureL2DContent,
    scanOpaqueRect: scanOpaqueRect,
    l2dLayout: l2dLayout,
    layoutController: layoutController,
    setupL2DHitAreas: setupL2DHitAreas,
    l2dInteraction: l2dInteraction,
    l2dHitAreaRects: l2dHitAreaRects,
    resetL2DParams: resetL2DParams,
    normalizeL2DMotion: normalizeL2DMotion,
    createHudPanel: createHudPanel,
  }
})(typeof window !== 'undefined' ? window : this)
