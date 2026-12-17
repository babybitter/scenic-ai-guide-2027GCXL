/** 业务路由只包含真实页面，折叠分组由侧栏在权限过滤后构建。 */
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

export const routeModules: AppRouteRecord[] = [
  trainingAdminRoutes,
  trainingTraineeRoutes,
  guideRoutes,
  knowledgeRoutes,
  digitalHumanRoutes,
  analyticsRoutes,
  operationRoutes,
  systemRoutes,
  ...helpRoutes
]
