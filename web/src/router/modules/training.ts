/**
 * @fileoverview 实训考核域动态路由配置（T-301 / T-502 双系统融合）。
 * @description
 * - 教员端挂 `/admin/training`（复用管理端带侧边栏布局，含 4 主菜单 + 5 隐藏详情页，详情页高亮父菜单）；
 * - 学员端挂 `/training`（独立专注布局，含“我的实训 / 我的考核结果 / 我的复训任务”三个真实子入口，
 *   以及作答页 `sheets/:sheetId`、结果页 `results/:sheetId` 两个隐藏详情页）。
 */
import type { AppRouteRecord } from '@/types/router'

/**
 * @description 教员端实训考核路由树。
 * @type {AppRouteRecord}
 */
export const trainingAdminRoutes: AppRouteRecord = {
  name: 'TrainingAdmin',
  path: '/admin/training',
  component: '/index/index',
  meta: {
    title: 'app.navTraining',
    icon: 'ri:graduation-cap-line',
    roles: ['R_SUPER', 'R_INSTRUCTOR']
  },
  children: [
    {
      path: 'bank/cards',
      name: 'TrainingCards',
      component: '/admin/training/bank/cards',
      meta: {
        title: 'app.navTrainingCards',
        icon: 'ri:file-list-3-line',
        keepAlive: true
      }
    },
    {
      path: 'bank/versions',
      name: 'TrainingVersions',
      component: '/admin/training/bank/versions',
      meta: {
        title: 'app.navTrainingVersions',
        icon: 'ri:git-commit-line',
        keepAlive: true
      }
    },
    {
      path: 'profiles',
      name: 'TrainingProfiles',
      component: '/admin/training/profiles',
      meta: {
        title: 'app.navTrainingProfiles',
        icon: 'ri:settings-3-line',
        keepAlive: true
      }
    },
    {
      path: 'sessions',
      name: 'TrainingSessions',
      component: '/admin/training/sessions',
      meta: {
        title: 'app.navTrainingSessions',
        icon: 'ri:slideshow-3-line',
        keepAlive: false
      }
    },
    {
      path: 'sessions/:sessionId/monitor',
      name: 'TrainingSessionMonitor',
      component: '/admin/training/sessions/monitor',
      meta: {
        title: 'app.navTrainingMonitor',
        icon: 'ri:radar-line',
        isHide: true,
        activePath: '/admin/training/sessions',
        keepAlive: false
      }
    },
    {
      path: 'sheets/:sheetId/review',
      name: 'TrainingSheetReview',
      component: '/admin/training/sheets/review',
      meta: {
        title: 'app.navTrainingReview',
        icon: 'ri:checkbox-multiple-line',
        isHide: true,
        activePath: '/admin/training/sessions',
        keepAlive: false
      }
    },
    {
      path: 'sheets/:sheetId/replay',
      name: 'TrainingSheetReplay',
      component: '/admin/training/sheets/replay',
      meta: {
        title: 'app.navTrainingReplay',
        icon: 'ri:play-circle-line',
        isHide: true,
        activePath: '/admin/training/sessions',
        keepAlive: false
      }
    },
    {
      path: 'retrain',
      name: 'TrainingRetrain',
      component: '/admin/training/retrain',
      meta: {
        title: 'app.navTrainingRetrain',
        icon: 'ri:repeat-2-line',
        isHide: true,
        activePath: '/admin/training/sessions',
        keepAlive: true
      }
    },
    {
      path: 'kpi',
      name: 'TrainingKpi',
      component: '/admin/training/kpi',
      meta: {
        title: 'app.navTrainingKpi',
        icon: 'ri:line-chart-line',
        isHide: true,
        activePath: '/admin/training/sessions',
        keepAlive: false
      }
    }
  ]
}

/**
 * @description 学员端实训大厅路由树（专注布局；3 个可见子入口复用真实任务/成绩/复训视图）。
 * @type {AppRouteRecord}
 */
export const trainingTraineeRoutes: AppRouteRecord = {
  name: 'TrainingTrainee',
  path: '/training',
  component: '/training/layout/index',
  meta: {
    title: 'app.navTrainingLobby',
    icon: 'ri:user-voice-line',
    roles: ['R_TRAINEE', 'R_SUPER', 'R_INSTRUCTOR']
  },
  children: [
    {
      path: 'lobby',
      name: 'TrainingLobby',
      component: '/training/lobby',
      meta: {
        title: 'app.navMyTraining',
        icon: 'ri:task-line',
        keepAlive: false
      }
    },
    {
      path: 'results',
      name: 'TrainingMyResults',
      component: '/training/lobby',
      meta: {
        title: 'app.navMyResults',
        icon: 'ri:award-line',
        lobbyTab: 'results',
        keepAlive: false
      }
    },
    {
      path: 'retrains',
      name: 'TrainingMyRetrains',
      component: '/training/lobby',
      meta: {
        title: 'app.navMyRetrains',
        icon: 'ri:repeat-2-line',
        lobbyTab: 'retrains',
        keepAlive: false
      }
    },
    {
      path: 'sheets/:sheetId',
      name: 'TrainingSheet',
      component: '/training/sheet',
      meta: {
        title: 'app.navTrainingSheet',
        icon: 'ri:mic-line',
        isHide: true,
        activePath: '/training/lobby',
        keepAlive: false
      }
    },
    {
      path: 'results/:sheetId',
      name: 'TrainingResult',
      component: '/training/result',
      meta: {
        title: 'app.navTrainingResult',
        icon: 'ri:file-chart-line',
        isHide: true,
        activePath: '/training/results',
        keepAlive: false
      }
    }
  ]
}
