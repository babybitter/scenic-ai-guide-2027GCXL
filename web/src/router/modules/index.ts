/**
 * @fileoverview 动态路由模块聚合入口（T-502 双系统分组导航）。
 * @description
 * 按两大业务场景分组组织侧边栏：
 * 1. 景区游客咨询岗实训教评系统（实训考核、实训大厅）
 * 2. 灵山胜境 AI 导览（游客导览、知识库、数字人配置、运营分析、会话与反馈、系统管理、帮助）
 * 分组标题通过 `meta.isGroupHeader` 标记，不注册路由、不参与跳转，空组由 MenuProcessor 自动隐藏。
 */
import { AppRouteRecord } from '@/types/router'
import { guideRoutes } from './guide'
import {
  knowledgeRoutes,
  digitalHumanRoutes,
  analyticsRoutes,
  operationRoutes,
  systemRoutes
} from './admin'
import { helpRoutes } from './help'
import { trainingAdminRoutes, trainingTraineeRoutes } from './training'

const trainingSystemGroupHeader: AppRouteRecord = {
  path: '',
  meta: {
    title: 'app.navGroupTraining',
    isGroupHeader: true
  }
}

const scenicGuideGroupHeader: AppRouteRecord = {
  path: '',
  meta: {
    title: 'app.navGroupGuide',
    isGroupHeader: true
  }
}

/**
 * @description 参与动态注册与侧边栏分组的业务路由列表。
 * @type {AppRouteRecord[]}
 */
export const routeModules: AppRouteRecord[] = [
  trainingSystemGroupHeader,
  trainingAdminRoutes,
  trainingTraineeRoutes,
  scenicGuideGroupHeader,
  guideRoutes,
  knowledgeRoutes,
  digitalHumanRoutes,
  analyticsRoutes,
  operationRoutes,
  systemRoutes,
  ...helpRoutes
]
