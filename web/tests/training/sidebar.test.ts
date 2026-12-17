import assert from 'node:assert/strict'
import test from 'node:test'
import { groupSidebarItems } from '../../src/components/core/layouts/art-menus/art-sidebar-menu/groups'
import { RoutePermissionValidator } from '../../src/router/core/RoutePermissionValidator'

const items = (...paths: string[]) => paths.map((path) => ({ path, meta: { title: path } }))

test('sidebar groups only authorized entries and leaves help outside both groups', () => {
  for (const [paths, expected] of [
    [['/admin/training', '/training'], ['system:training']],
    [['/training'], ['system:training']],
    [['/admin/knowledge', '/admin/operation'], ['system:guide']],
    [
      ['/guide', '/help/docs', '/change/log'],
      ['system:guide', '/help/docs', '/change/log']
    ],
    [
      ['/admin/training', '/training', '/guide', '/system', '/help/docs', '/change/log'],
      ['system:training', 'system:guide', '/help/docs', '/change/log']
    ],
    [[], []]
  ]) {
    const original = items(...paths)
    const grouped = groupSidebarItems(original)
    assert.deepEqual(
      grouped.map((item) => item.path),
      expected
    )
    assert.deepEqual(
      grouped.flatMap((item) => item.children || [item]),
      original
    )
  }
})

test('a parent directory does not grant access to a filtered sibling or an arbitrary detail', () => {
  const routes = [
    { ...items('/system')[0], children: items('/system/user') },
    ...items('/training/sheets/:sheetId')
  ]
  assert.equal(RoutePermissionValidator.hasPermission('/system/role', routes), false)
  assert.equal(RoutePermissionValidator.hasPermission('/training/sheets/42', routes), true)
  assert.equal(RoutePermissionValidator.hasPermission('/training/sheets/42/other', routes), false)
})
