import type { AppRouteRecord } from '@/types/router'

const sections = [
  { key: 'training', title: 'app.navGroupTraining', paths: ['/admin/training', '/training'] },
  {
    key: 'guide',
    title: 'app.navGroupGuide',
    paths: [
      '/guide',
      '/admin/knowledge',
      '/admin/digital-human',
      '/admin/analytics',
      '/admin/operation',
      '/system'
    ]
  }
]

// 只组合已授权、可见的菜单。合成索引只交给 ElSubMenu，不进入路由、面包屑或首页解析。
export function groupSidebarItems(items: AppRouteRecord[]): AppRouteRecord[] {
  const result: AppRouteRecord[] = []
  const remaining = new Set(items)
  for (const { key, title, paths } of sections) {
    const children = items.filter((item) => paths.includes(item.path))
    if (!children.length) continue
    children.forEach((item) => remaining.delete(item))
    result.push({ path: 'system:' + key, meta: { title, isGroupHeader: true }, children })
  }
  return [...result, ...remaining]
}
