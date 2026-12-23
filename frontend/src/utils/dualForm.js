// 双形态皮肤分组工具：
// 同一艘船下同时拥有 Live2D 与 Spine 两个形态的皮肤（对应 BWiki「双形态」分类）
// 归并到同一个皮肤切换栏条目，并在控制面板提供一键切换形态。

// 官方/图鉴命名不统一的已知双形态显式映射：painting -> { group, label }
const EXPLICIT_DUAL_GROUPS = {
  // 金鹿号：微笑的白色魅影
  jinluhao_3: { group: 'jinluhao:smile_phantom', label: '微笑的白色魅影' },
  jinluhao_4: { group: 'jinluhao:smile_phantom', label: '微笑的白色魅影' },
  // 腓特烈大帝：红封之礼 / 携心夜烛
  feiteliedadi_4: { group: 'feiteliedadi:red_envelope', label: '红封之礼' },
  feiteliedadi_5: { group: 'feiteliedadi:red_envelope', label: '红封之礼' },
}

export function normalizeDualBaseName(name) {
  return String(name || '')
    .replace(/\s*[（(]\s*(?:动态|L2D|特殊|Spine|Live2D)\s*[)）]\s*$/i, '')
    .trim()
}

export function dualGroupInfo(skin) {
  if (!skin || (skin.type !== 'live2d' && skin.type !== 'spine')) return null
  const p = String(skin.painting || '').toLowerCase()
  if (EXPLICIT_DUAL_GROUPS[p]) return EXPLICIT_DUAL_GROUPS[p]
  const base = normalizeDualBaseName(skin.name)
  if (!base) return null
  return { group: `${skin.ship || ''}:${base}`, label: base }
}

/**
 * 把船的 skins 列表归并为皮肤切换栏条目（不修改原始 skins 顺序与索引）。
 * 返回 [{ key, label, isDual, indices, forms: [{ index, skin, typeLabel }], defaultIndex }]
 */
export function buildSkinBarItems(skins) {
  const list = Array.isArray(skins) ? skins : []
  const groupMap = new Map()
  list.forEach((skin, index) => {
    const info = dualGroupInfo(skin)
    if (!info) return
    if (!groupMap.has(info.group)) groupMap.set(info.group, { label: info.label, members: [] })
    groupMap.get(info.group).members.push({ index, skin })
  })

  // 仅当同一组同时包含 live2d 与 spine 时视为双形态皮肤
  const dualGroups = new Map()
  for (const [gid, entry] of groupMap.entries()) {
    const types = new Set(entry.members.map((m) => m.skin.type))
    if (types.has('live2d') && types.has('spine')) {
      const ordered = [...entry.members].sort((a, b) => {
        if (a.skin.type === b.skin.type) return a.index - b.index
        return a.skin.type === 'live2d' ? -1 : 1
      })
      const preferred =
        ordered.find((m) => m.skin.status === 'downloaded') ||
        ordered.find((m) => m.skin.type === 'live2d') ||
        ordered[0]
      dualGroups.set(gid, {
        label: entry.label,
        forms: ordered.map((m) => ({
          index: m.index,
          skin: m.skin,
          typeLabel: m.skin.type === 'live2d' ? 'Live2D' : 'Spine',
        })),
        defaultIndex: preferred.index,
      })
    }
  }

  const emitted = new Set()
  const out = []
  list.forEach((skin, index) => {
    const info = dualGroupInfo(skin)
    if (info && dualGroups.has(info.group)) {
      if (emitted.has(info.group)) return
      emitted.add(info.group)
      const g = dualGroups.get(info.group)
      out.push({
        key: `dual:${info.group}`,
        label: g.label,
        isDual: true,
        indices: g.forms.map((f) => f.index),
        forms: g.forms,
        defaultIndex: g.defaultIndex,
      })
      return
    }
    out.push({
      key: skin.key,
      label: skin.name,
      isDual: false,
      indices: [index],
      forms: [{
        index,
        skin,
        typeLabel: skin.type === 'live2d' ? 'Live2D' : skin.type === 'spine' ? 'Spine' : '静态',
      }],
      defaultIndex: index,
    })
  })
  return out
}

/** 获取指定皮肤索引所属的双形态列表（非双形态返回 []）。 */
export function getDualFormsAt(skinBarItems, activeIndex) {
  const hit = (skinBarItems || []).find((it) => it.isDual && it.indices.includes(activeIndex))
  return hit ? hit.forms : []
}
