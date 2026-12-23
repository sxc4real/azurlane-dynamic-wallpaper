// 按皮肤（含双形态各自形态）独立记忆预览布局：
// 避免在 Live2D ↔ Spine 之间切换形态时把一方的缩放/偏移误套到另一方。
const STORAGE_KEY = 'azl_skin_layout_v1'
const DEFAULT_LAYOUT = { scale: 100, offsetX: 0, offsetY: 0, alignment: 'center' }

function readAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const obj = raw ? JSON.parse(raw) : {}
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {}
  } catch {
    return {}
  }
}

export function loadSkinLayout(key) {
  if (!key) return { ...DEFAULT_LAYOUT }
  const saved = readAll()[key]
  if (!saved || typeof saved !== 'object') return { ...DEFAULT_LAYOUT }
  const scale = Number.isFinite(Number(saved.scale)) ? Math.min(800, Math.max(20, Math.round(Number(saved.scale)))) : 100
  const offsetX = Number.isFinite(Number(saved.offsetX)) ? Math.min(100, Math.max(-100, Math.round(Number(saved.offsetX)))) : 0
  const offsetY = Number.isFinite(Number(saved.offsetY)) ? Math.min(100, Math.max(-100, Math.round(Number(saved.offsetY)))) : 0
  const alignment = typeof saved.alignment === 'string' && saved.alignment ? saved.alignment : 'center'
  return { scale, offsetX, offsetY, alignment }
}

export function saveSkinLayout(key, layout) {
  if (!key || !layout) return
  try {
    const all = readAll()
    all[key] = {
      scale: Math.min(800, Math.max(20, Math.round(Number(layout.scale) || 100))),
      offsetX: Math.min(100, Math.max(-100, Math.round(Number(layout.offsetX) || 0))),
      offsetY: Math.min(100, Math.max(-100, Math.round(Number(layout.offsetY) || 0))),
      alignment: typeof layout.alignment === 'string' && layout.alignment ? layout.alignment : 'center',
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
  } catch {
    /* localStorage 不可用时忽略 */
  }
}
