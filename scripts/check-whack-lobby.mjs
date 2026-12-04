import assert from 'node:assert/strict'
import { checkDistanceMatch } from './check-distance-match.mjs'

// Exercise the shipped SDK with two isolated browser sessions and the documented wire protocol.
export async function checkWhackLobby(browser, baseUrl, screenshotsDir) {
  const room = { group_id: 0, game_id: 31, chat_room_id: 'G_frostline' }
  const rule = { rule_code: 'DISTANCE', result_direction: 2, priority_weight: 1, rule_config: '{"unit":"centimeter"}' }
  const players = [{ index: 1, status: 1, user: { user_id: 20001, nick_name: '滑手一' } }]
  const sockets = new Set()
  const scores = new Map()
  const contexts = []
  let status = 1

  function broadcast(event, data) {
    for (const socket of sockets) {
      socket.send(JSON.stringify({
        type: 'message.created',
        payload: { message: { room_id: room.chat_room_id, content: JSON.stringify({ event, data: JSON.stringify(data) }) } },
      }))
    }
  }

  async function checkButtonSound(page, activate) {
    const before = await page.evaluate(() => window.sdkButtonToneStarts)
    await activate()
    await page.waitForFunction(count => window.sdkButtonToneStarts > count, before)
    assert.equal(await page.evaluate(() => window.sdkButtonToneStarts), before + 1)
  }

  async function open(userId, viewport, nativeWindow = false) {
    const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', viewport })
    contexts.push(context)
    await context.addInitScript(({ id, nativeWindow }) => {
      window.sdkButtonToneStarts = 0
      const startTone = OscillatorNode.prototype.start
      OscillatorNode.prototype.start = function (...args) {
        startTone.apply(this, args)
        if (this.context !== window.__game?.game.audio.ctx) window.sdkButtonToneStarts++
      }
      if (nativeWindow === 'ios') {
        window.webkit = { messageHandlers: { iOS_Native_InjectJavascript: {
          postMessage() {
            setTimeout(() => {
              const bridge = { callHandler(method, data, reply) {
                if (method !== 'JSQueryInitInfo' || data !== null) throw new Error('Unexpected iOS login request')
                reply({ user: { user_id: id, auth_token: `http-${id}` } })
              } }
              window.WKWebViewJavascriptBridge = bridge
              const callbacks = window.WKWVJBCallbacks
              delete window.WKWVJBCallbacks
              callbacks.forEach(ready => ready(bridge))
            }, 0)
          },
        } } }
        return
      }
      window.Android = {
        JSQueryInitInfo: () => JSON.stringify({ user: {
          user_id: String(id), auth_token: `http-${id}`,
        } }),
      }
      if (!nativeWindow) return
      window.nativeWindowCalls = []
      window.Android.hide = function (...args) {
        window.nativeWindowCalls.push(['hide', ...args])
        return this === window.Android
      }
      window.Android.close = function (...args) {
        window.nativeWindowCalls.push(['close', ...args])
        if (window.throwNativeClose) throw new Error('Error invoking close: Method not found')
        return this === window.Android && !window.rejectNativeClose
      }
      window.Android.exit = () => window.nativeWindowCalls.push(['exit'])
      window.WKWebViewJavascriptBridge = { close: () => window.nativeWindowCalls.push(['wrongBridge']) }
    }, { id: userId, nativeWindow })
    const page = await context.newPage()
    await page.routeWebSocket('**/ws?*', socket => {
      socket.onMessage(raw => {
        const message = JSON.parse(raw)
        if (message.type !== 'room.join') return
        assert.equal(message.payload.room_id, room.chat_room_id)
        sockets.add(socket)
        socket.send(JSON.stringify({ type: 'room.joined', payload: { room_id: room.chat_room_id } }))
      })
      socket.onClose(() => sockets.delete(socket))
      assert.equal(new URL(socket.url()).searchParams.get('token'), `wim-${userId}`)
      socket.send(JSON.stringify({ type: 'connection.ready', payload: { user_id: userId } }))
    })
    await page.route('**/games/room/*', async route => {
      const request = route.request()
      const params = new URLSearchParams(request.postData())
      assert.equal(request.method(), 'POST')
      assert.equal(request.headers().authorization, `Bearer http-${userId}`)
      for (const [key, value] of Object.entries(room)) assert.equal(params.get(key), String(value))
      const path = new URL(request.url()).pathname
      const respond = data => route.fulfill({ json: { code: 0, data } })
      switch (path) {
        case '/games/room/info':
          await respond({ ...room, result_rules: [rule], status, locked: false, creator: { user_id: 20001 },
            user: { user_id: userId, wim: { token: `wim-${userId}` } }, players,
            game_rule: Array(userId === 20001 ? 4 : 12).fill('滑行距离最远者获胜。').join('\n') })
          break
        case '/games/room/apply': {
          const user = { user_id: userId, nick_name: '滑手二' }
          const applyStatus = params.get('status')
          assert.equal(params.get('index'), '2')
          assert.equal(params.get('user_id'), String(userId))
          if (applyStatus === '1') {
            players.push({ index: 2, status: 1, user })
            await respond(null)
            broadcast('game_room_apply', { user, index: 2 })
          } else {
            assert.equal(applyStatus, '0')
            const seat = players.findIndex(player => player.user?.user_id === userId)
            assert.notEqual(seat, -1)
            players.splice(seat, 1)
            await respond(null)
            broadcast('game_room_unapply', { user, index: 2 })
          }
          break
        }
        case '/games/room/start':
          assert.equal(userId, 20001)
          assert.equal(players.length, 2)
          status = 3
          await respond({})
          broadcast('game_start', { ...room, status })
          break
        case '/games/room/result': {
          assert.equal(params.get('completed'), 'true')
          assert.equal(params.has('user_id'), false)
          const submitted = JSON.parse(params.get('scores'))
          assert.equal(submitted.length, 1)
          assert.deepEqual(Object.keys(submitted[0]).sort(), ['score', 'type'])
          assert.equal(submitted[0].type, rule.rule_code)
          assert.ok(Number.isInteger(submitted[0].score) && submitted[0].score > 0)
          assert.equal(scores.has(userId), false)
          scores.set(userId, submitted[0].score)
          await respond({})
          if (scores.size === 2) {
            status = 250
            broadcast('whackgroup:game_pk_result', {
              status,
              winner_user_ids: [20001],
              players: [
                { user_id: 20001, scores: [{ type: rule.rule_code, score: scores.get(20001) }] },
                { user_id: 20002, scores: [] },
              ],
            })
          }
          break
        }
        default:
          throw new Error(`Unexpected community endpoint ${path}`)
      }
    })

    await page.goto(`${baseUrl}?${new URLSearchParams(room)}`)
    await page.locator('.whack-sdk-status[data-connection="open"]').waitFor({ state: 'attached' })
    assert.equal(await page.locator('#frostline').isVisible(), false)
    await page.clock.install()
    return page
  }

  try {
    const mobile = { width: 360, height: 620 }
    const host = await open(20001, mobile, 'ios')
    const guest = await open(20002, mobile, true)
    const spectator = await open(20003, { width: 390, height: 844 })
    assert.equal(await guest.getByRole('button', { name: '报名', exact: true }).count(), 0)
    const emptySeat = guest.getByRole('button', { name: '加入红方' })
    const start = host.getByRole('button', { name: '开始对战' })
    for (const button of [emptySeat, start]) {
      const bounds = await button.boundingBox()
      assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= mobile.height)
    }
    const versus = await host.locator('.whack-duel-versus').boundingBox()
    const seat = await host.locator('.whack-duel-seat[data-slot="0"]').boundingBox()
    const hero = await host.locator('.whack-duel-hero').boundingBox()
    const roster = await host.locator('.whack-duel-roster').boundingBox()
    const rules = await host.locator('.whack-duel-rules').boundingBox()
    assert.ok(versus && seat && hero && roster && rules)
    const centerY = versus.y + versus.height / 2
    assert.ok(Math.abs(centerY - (seat.y + seat.height / 2)) < 1)
    assert.ok(hero.y + hero.height <= seat.y)
    assert.ok(seat.y + seat.height <= roster.y)
    assert.ok(roster.y + roster.height <= rules.y)
    const minimize = host.getByRole('button', { name: '最小化大厅' })
    const close = host.getByRole('button', { name: '关闭游戏' })
    const left = await minimize.boundingBox()
    const right = await close.boundingBox()
    const debug = await host.getByRole('button', { name: '调试', exact: true }).boundingBox()
    assert.ok(left && left.x <= 12 && left.y < 20)
    assert.ok(right && right.y < 20 && mobile.width - (right.x + right.width) <= 12)
    assert.ok(debug && debug.y >= right.y + right.height && mobile.width - (debug.x + debug.width) <= 12)
    const insets = await guest.locator('.whack-sdk').evaluate(shell => {
      const root = shell.parentElement
      const override = '--whack-lobby-top-inset'
      const simulatedInset = '--whack-safe-area-top'
      const toolbar = shell.querySelector('.whack-duel-toolbar')
      const appOverride = root.style.getPropertyValue(override)
      shell.style.setProperty(simulatedInset, '32px')
      const appTop = toolbar.getBoundingClientRect().top
      const appPadding = getComputedStyle(shell).paddingTop
      root.style.removeProperty(override)
      const defaultTop = toolbar.getBoundingClientRect().top
      const defaultPadding = getComputedStyle(shell).paddingTop
      root.style.setProperty(override, appOverride)
      shell.style.removeProperty(simulatedInset)
      return { appTop, appPadding, defaultTop, defaultPadding }
    })
    assert.deepEqual(insets, { appTop: 8, appPadding: '0px', defaultTop: 40, defaultPadding: '32px' })
    const spectatorToast = spectator.locator('.whack-sdk-toast[data-visible]')
    await spectator.getByRole('button', { name: '最小化大厅' }).click()
    assert.equal(await spectatorToast.innerText(), '宿主未提供最小化接口')
    await spectator.locator('.whack-duel').waitFor()
    await spectator.getByRole('button', { name: '关闭游戏' }).click()
    const spectatorConfirm = spectator.getByRole('dialog', { name: '确认关闭游戏' })
    await spectatorConfirm.waitFor()
    assert.equal(await spectatorConfirm.locator('.whack-duel-confirm-message').innerText(), '确定要退出当前游戏吗？')
    await spectatorConfirm.getByRole('button', { name: '取消', exact: true }).click()
    await spectatorConfirm.waitFor({ state: 'hidden' })
    await spectator.getByRole('button', { name: '关闭游戏' }).click()
    await spectatorConfirm.getByRole('button', { name: '确认', exact: true }).click()
    assert.equal(await spectatorToast.innerText(), '宿主未提供关闭游戏接口')
    await start.click({ force: true })
    assert.equal(await host.locator('.whack-sdk-toast[data-visible]').innerText(), '等待玩家加入')
    assert.equal(status, 1)
    assert.ok(await host.locator('.whack-duel-rules-text').evaluate(el =>
      el.scrollHeight <= el.clientHeight &&
      Math.abs(el.getBoundingClientRect().height - 4 * parseFloat(getComputedStyle(el).lineHeight)) < 1))
    assert.equal((await guest.locator('.whack-duel-rules').boundingBox())?.height,
      (await host.locator('.whack-duel-rules').boundingBox())?.height)
    assert.ok(await guest.locator('.whack-duel-rules-text').evaluate(el => el.scrollHeight > el.clientHeight))
    if (screenshotsDir) await guest.screenshot({ path: `${screenshotsDir}/whack-mobile-lobby.png` })
    const guestMinimize = guest.getByRole('button', { name: '最小化大厅' })
    const guestClose = guest.getByRole('button', { name: '关闭游戏' })
    assert.equal(await guest.evaluate(() => window.sdkButtonToneStarts), 0)
    await checkButtonSound(guest, () => guestMinimize.press('Enter'))
    await checkButtonSound(guest, () => emptySeat.click())
    await guest.getByRole('button', { name: '取消报名', exact: true }).waitFor()
    await guestMinimize.click()
    const guestConfirm = guest.getByRole('dialog', { name: '确认关闭游戏' })
    await guest.evaluate(() => { window.rejectNativeClose = true })
    await guestClose.click()
    await guestConfirm.waitFor()
    assert.equal(
      await guestConfirm.locator('.whack-duel-confirm-message').innerText(),
      '退出前将自动取消报名，确定要关闭游戏吗？',
    )
    await guestConfirm.getByRole('button', { name: '确认', exact: true }).click()
    assert.equal(await guest.locator('.whack-sdk-toast[data-visible]').innerText(), '当前无法关闭游戏')
    await emptySeat.waitFor()
    await guest.evaluate(() => {
      window.rejectNativeClose = false
      window.throwNativeClose = true
    })
    await guestClose.click()
    await guestConfirm.waitFor()
    assert.equal(await guestConfirm.locator('.whack-duel-confirm-message').innerText(), '确定要退出当前游戏吗？')
    await guestConfirm.getByRole('button', { name: '确认', exact: true }).click()
    assert.equal(await guest.locator('.whack-sdk-toast[data-visible]').innerText(), '关闭游戏失败，请重试')
    await checkButtonSound(guest, () => guest.getByRole('button', { name: '调试', exact: true }).click())
    const closeDebug = guest.getByRole('dialog', { name: '调试' })
    const closeLog = await closeDebug.locator('pre').innerText()
    assert.match(closeLog, /关闭游戏被宿主拒绝[\s\S]+"returnValue": false/)
    const closeFailure = JSON.parse(closeLog.split('关闭游戏调用失败\n').at(-1))
    assert.deepEqual(closeFailure, {
      source: 'lobby', method: 'window.Android.close', gameId: '31', gameIdType: 'string',
      message: 'Error invoking close: Method not found',
    })
    await checkButtonSound(guest, () => closeDebug.getByRole('button', { name: '关闭', exact: true }).click())
    await guest.evaluate(() => { window.throwNativeClose = false })
    assert.deepEqual(await guest.evaluate(() => window.nativeWindowCalls), [
      ['hide', '31', 0], ['hide', '31', 1], ['close', '31'], ['close', '31'],
    ])
    await emptySeat.click()
    await guest.getByRole('button', { name: '取消报名', exact: true }).waitFor()
    for (const page of [host, guest]) {
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 5000))
    }
    await start.click({ force: true })
    for (const page of [host, guest]) {
      const surface = page.locator('.whack-sdk-game #frostline')
      const countdown = page.locator('.whack-sdk-countdown-number')
      await countdown.waitFor({ state: 'attached' })
      const startZ = await page.evaluate(() => window.__game.game.sim.p.z)
      for (const digit of ['3', '2', '1']) {
        assert.equal(await countdown.innerText(), digit)
        assert.equal(await surface.locator('canvas').isVisible(), true)
        assert.equal(await surface.evaluate(el => el.inert), true)
        assert.equal(await surface.locator('[data-hud="time"]').innerText(), '60 秒')
        assert.equal(await surface.locator('[data-hud="distance"]').innerText(), '0 米')
        assert.deepEqual(await page.evaluate(() => {
          const { game } = window.__game
          return { z: game.sim.p.z, racing: Boolean(game.distanceMatch) }
        }), { z: startZ, racing: false })
        if (screenshotsDir && page === host && digit === '3') {
          await page.screenshot({ path: `${screenshotsDir}/19-whack-race-countdown.png` })
        }
        await page.clock.fastForward(1000)
      }
      assert.equal(await countdown.count(), 0)
      assert.equal(await surface.evaluate(el => el.inert), false)
      await page.clock.resume()
      await page.waitForFunction(() => window.__game.game.hud().distanceMeters > 3)
      assert.equal(await page.locator('.whack-duel-notice-dialog[open]').count(), 0)
    }
    const notice = spectator.getByRole('dialog', { name: '游戏已开始' })
    await notice.waitFor()
    if (screenshotsDir) await spectator.screenshot({ path: `${screenshotsDir}/13-whack-started-notice.png` })
    await notice.getByRole('heading', { name: '游戏已开始' }).click()
    assert.equal(await notice.isVisible(), true)
    await spectator.mouse.click(5, 5)
    await notice.waitFor({ state: 'hidden' })
    const statusLabel = spectator.locator('.whack-duel-match-status')
    assert.equal(await statusLabel.innerText(), '游戏已开始')
    assert.equal(await statusLabel.isVisible(), true)
    assert.equal(await spectator.locator('#frostline').isVisible(), false)
    assert.equal(await spectator.locator('.whack-duel-seat[aria-disabled="false"]').count(), 0)
    if (screenshotsDir) await spectator.screenshot({ path: `${screenshotsDir}/14-whack-started-lobby.png` })

    const lateSpectator = await open(20004)
    assert.equal(await lateSpectator.locator('.whack-duel-match-status').isVisible(), true)
    assert.equal(await lateSpectator.locator('.whack-duel-notice-dialog[open]').count(), 0)

    const hostPeak = await checkDistanceMatch(host)
    await Promise.all([
      host.waitForResponse(response => new URL(response.url()).pathname === '/games/room/result'),
      host.clock.fastForward(2000),
    ])
    await host.locator('.whack-settlement[data-status="waiting"]').waitFor()
    assert.equal(scores.get(20001), hostPeak * 100)
    assert.equal(await host.locator('.whack-settlement-score dd').innerText(), `${hostPeak} 米`)
    assert.equal(await host.getByRole('button', { name: '上传排行榜' }).count(), 0)
    await host.getByRole('button', { name: '调试', exact: true }).click()
    const settlementDebug = host.getByRole('dialog', { name: '调试' })
    assert.match(await settlementDebug.locator('pre').innerText(), /\/games\/room\/result/)
    await guest.clock.fastForward(60_000)
    await host.locator('.whack-settlement[data-status="finished"]').waitFor({ state: 'attached' })
    assert.equal(await host.locator('.whack-settlement-score dd').last().innerText(), '—')
    assert.deepEqual(await host.locator('.whack-settlement-badge').allInnerTexts(), ['胜', '负'])
    broadcast('whackgroup:game_pk_result', {
      status,
      players: [...scores].map(([id, score]) => ({
        user_id: id,
        user: { user_id: id, nick_name: `结算滑手${id}` },
        scores: [{ user_id: id, type: rule.rule_code, score }],
      })),
    })
    await settlementDebug.getByRole('button', { name: '调用 JSQueryInitInfo' }).click()
    assert.match(await settlementDebug.locator('pre').innerText(), /JSQueryInitInfo 调用成功[\s\S]+"bridge": "window\.WKWebViewJavascriptBridge"[\s\S]+"id": "20001"/)
    await settlementDebug.getByRole('button', { name: '关闭', exact: true }).click()
    for (const [playerId, opponentId, page] of [[20001, 20002, host], [20002, 20001, guest]]) {
      await page.locator('.whack-settlement[data-status="finished"]').waitFor()
      assert.equal(await page.getByRole('button', { name: '调试', exact: true }).isVisible(), true)
      const scoreLabels = page.locator('.whack-settlement-score dd')
      const opponentScore = `${scores.get(opponentId) / 100} 米`
      await scoreLabels.last().filter({ hasText: opponentScore }).waitFor()
      assert.deepEqual(await scoreLabels.allInnerTexts(), [`${scores.get(playerId) / 100} 米`, opponentScore])
      assert.equal(await page.locator('.whack-settlement-status').innerText(), '本局平局')
      assert.deepEqual(await page.locator('.whack-settlement-badge').allInnerTexts(), ['平', '平'])
      assert.deepEqual(await page.locator('.whack-settlement-player-id').allInnerTexts(), [
        `结算滑手${playerId}`, `结算滑手${opponentId}`,
      ])
      assert.equal(await page.locator('#frostline').isVisible(), false)
      assert.equal(await page.evaluate(() => window.__game.game.mode), 'attract')
      assert.equal(await page.getByRole('button', { name: '上传排行榜' }).count(), 0)
    }
    await statusLabel.waitFor({ state: 'hidden' })
    assert.equal(scores.size, 2)
    await checkButtonSound(guest, () => guest.getByRole('button', { name: '退出游戏' }).click())
    assert.deepEqual(await guest.evaluate(() => window.nativeWindowCalls), [
      ['hide', '31', 0], ['hide', '31', 1], ['close', '31'], ['close', '31'], ['close', '31'],
    ])
    console.log('smoke: the race stayed at 60 seconds and 0 metres until the 3-2-1 countdown ended')
    console.log('smoke: a later WIM result omitted the winner and displayed a draw with both scores')
    console.log('smoke: spectator dismissed the start notice from outside and stayed in the lobby')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
}
