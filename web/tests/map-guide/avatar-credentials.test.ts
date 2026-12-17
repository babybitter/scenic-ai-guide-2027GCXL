/**
 * @fileoverview 数字人短期会话凭证隔离与降级规则测试（T-508）。
 * @description 验证前端仅接受服务端下发的短期签名 URL，拒绝长期密钥字段或无效签名地址。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  containsForbiddenLongTermSecret,
  extractServerUrlFromSignedUrl,
  hasShortLivedAvatarBootstrap
} from '../../src/utils/digital-human/avatar-credentials'

const validApiInfo = {
  appId: 'app-id-demo',
  signedUrl:
    'wss://avatar.cn-huadong-1.xf-yun.com/v1/interact?authorization=YXBpX2tleT0idGVzdCIsIGFsZ29yaXRobT0iaG1hYy1zaGEyNTYiLCBzaWduYXR1cmU9ImFiYyJ9&date=Fri&host=avatar.cn-huadong-1.xf-yun.com'
}

test('accepts valid short-lived signedUrl bootstrap without long-term secrets', () => {
  assert.equal(hasShortLivedAvatarBootstrap(validApiInfo), true)
  assert.equal(
    extractServerUrlFromSignedUrl(validApiInfo.signedUrl),
    'wss://avatar.cn-huadong-1.xf-yun.com/v1/interact'
  )
})

test('rejects payload containing forbidden long-term apiKey or apiSecret', () => {
  assert.equal(
    containsForbiddenLongTermSecret({ appId: 'a', apiSecret: 'secret-should-never-be-here' }),
    true
  )
  assert.equal(
    hasShortLivedAvatarBootstrap({
      ...validApiInfo,
      apiSecret: 'secret-should-never-be-here'
    }),
    false
  )
  assert.equal(
    hasShortLivedAvatarBootstrap({
      ...validApiInfo,
      apiKey: 'key-should-never-be-here'
    }),
    false
  )
})

test('rejects missing or unsigned URLs', () => {
  assert.equal(hasShortLivedAvatarBootstrap({ appId: '', signedUrl: validApiInfo.signedUrl }), false)
  assert.equal(
    hasShortLivedAvatarBootstrap({
      appId: 'app-id-demo',
      signedUrl: 'wss://avatar.cn-huadong-1.xf-yun.com/v1/interact'
    }),
    false
  )
  assert.equal(hasShortLivedAvatarBootstrap(null), false)
})
