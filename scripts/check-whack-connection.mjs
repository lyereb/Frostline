import assert from 'node:assert/strict'

export async function checkWhackConnection(browser, baseUrl, screenshotsDir) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 360, height: 620 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseUrl).origin })
  const room = { group_id: '0', game_id: '31', chat_room_id: 'G_failure' }
  const roomUrl = `${baseUrl}?${new URLSearchParams(room)}`

  async function checkFailure(page, expectedLog) {
    await page.locator('#whack-root .whack-sdk-screen[data-screen="lobby"]').waitFor()
    const notice = page.getByRole('dialog', { name: '服务器连接失败' })
    await notice.waitFor()
    assert.equal(await page.locator('#frostline').isVisible(), false)
    assert.equal(await page.locator('.whack-sdk > .whack-sdk-header').count(), 0)
    assert.equal(await page.locator('.whack-duel-seat[aria-disabled="false"]').count(), 0)
    assert.equal(await notice.getByRole('button').count(), 1)
    await notice.getByRole('button', { name: '知道了' }).click()
    assert.equal(await page.getByRole('button', { name: '报名', exact: true }).count(), 0)
    const start = page.getByRole('button', { name: '开始对战' })
    if (await start.isVisible()) {
      assert.equal(await start.isDisabled(), true)
      const footer = await start.boundingBox()
      assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= 620)
    }
    assert.equal(await page.getByRole('button', { name: '重新连接' }).isVisible(), false)
    await page.getByRole('button', { name: '调试', exact: true }).click()
    const logDialog = page.locator('.whack-duel-log-dialog[open]')
    await logDialog.waitFor()
    const log = await logDialog.locator('pre').innerText()
    assert.match(log, /服务器连接失败/)
    assert.match(log, expectedLog)
    assert.doesNotMatch(log, /test-http-secret|test-wim-secret|native-wim-secret|fake-url-secret/)
    await logDialog.getByRole('button', { name: '关闭', exact: true }).click()
  }

  async function reconnect(page) {
    await page.getByRole('button', { name: '调试', exact: true }).click()
    await page.getByRole('dialog', { name: '调试' }).getByRole('button', { name: '重新连接' }).click()
  }

  try {
    const page = await context.newPage()
    await page.goto(baseUrl)
    await page.getByRole('dialog', { name: '服务器连接失败' }).waitFor()
    if (screenshotsDir) await page.screenshot({ path: `${screenshotsDir}/whack-connection-failed.png` })
    await checkFailure(page, /缺少 group_id/)
    await page.getByRole('button', { name: '最小化大厅' }).click()
    await page.locator('.whack-duel').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '展开大厅' }).click()
    await page.getByRole('button', { name: '调试', exact: true }).click()
    await page.getByRole('button', { name: '调用 JSQueryInitInfo' }).click()
    assert.match(await page.locator('.whack-duel-log-dialog pre').innerText(), /JSQueryInitInfo 调用失败[\s\S]+bridge_missing/)
    await page.getByRole('button', { name: '扫描原生桥' }).click()
    assert.match(await page.locator('.whack-duel-log-dialog pre').innerText(), /未发现原生桥对象/)
    await page.getByRole('button', { name: '检查 close', exact: true }).click()
    const browserCloseLog = await page.locator('.whack-duel-log-dialog pre').innerText()
    assert.match(browserCloseLog, /关闭接口检查[\s\S]+"selectedBridge": null[\s\S]+"sdkMethod": null/)
    await page.getByRole('dialog', { name: '调试' }).getByRole('button', { name: '关闭', exact: true }).click()
    await page.goto(`${baseUrl}?group_id=wrong&game_id=31&token=fake-url-secret`)
    await checkFailure(page, /无效字段：group_id、chat_room_id/)
    await page.goto(roomUrl)
    await checkFailure(page, /缺少 App 登录信息/)

    // A complete room link still keeps the lobby visible on an API error.
    await context.addInitScript(() => {
      window.initInfoCalls = 0
      window.nativeCloseCalls = []
      window.Android = {
        JSQueryInitInfo() {
          window.initInfoCalls++
          return JSON.stringify({ user: {
            user_id: '20001', nickname: '测试玩家', auth_token: 'test-http-secret', im_token: 'native-wim-secret',
          } })
        },
        close(...args) {
          window.nativeCloseCalls.push(args)
          return true
        },
      }
      Object.defineProperty(window, 'NativeTestBridge', {
        value: { postMessage() { throw new Error('Bridge scan must not call native methods') }, secret: 'test-bridge-secret' },
      })
    })
    let calls = 0
    let roomStatus = 1
    await page.route('**/games/room/info', async route => {
      calls++
      assert.equal(route.request().headers().authorization, 'Bearer test-http-secret')
      if (calls === 1) {
        await route.fulfill({ status: 503, json: { code: 503 } })
        return
      }
      if (roomStatus === 404) {
        await route.fulfill({ status: 404, json: { code: 404, msg: '房间或游戏不存在' } })
        return
      }
      const wim = calls === 2 ? undefined : { token: `test-wim-secret-${calls}`, expires_in: 7200 }
      await route.fulfill({ json: { code: 0, data: {
        ...room, status: roomStatus, locked: roomStatus !== 1, creator: { user_id: 20001 }, user: { user_id: 20001, wim },
        players: [{ index: 1, status: 1, user: { user_id: 20001 } }],
      } } })
    })
    let connections = 0
    let currentSocket
    let notifySilentConnection
    await page.routeWebSocket('**/ws?*', socket => {
      connections++
      currentSocket = socket
      assert.equal(new URL(socket.url()).searchParams.get('token'), `test-wim-secret-${calls}`)
      if (connections === 1) {
        socket.close({ code: 1011 })
        return
      }
      if (connections === 3) {
        notifySilentConnection()
        return
      }
      socket.onMessage(raw => {
        if (JSON.parse(raw).type !== 'room.join') return
        socket.send(JSON.stringify({ type: 'room.joined', payload: { room_id: room.chat_room_id } }))
      })
      socket.send(JSON.stringify({ type: 'connection.ready', payload: { user_id: 20001 } }))
    })
    await page.goto(roomUrl)
    await checkFailure(page, /HTTP 503/)
    await page.getByRole('button', { name: '调试', exact: true }).click()
    await page.getByRole('button', { name: '调用 JSQueryInitInfo' }).click()
    const debugLog = await page.locator('.whack-duel-log-dialog pre').innerText()
    const requestId = debugLog.match(/HTTP 发送 #(\d+)/)?.[1]
    assert.ok(requestId)
    assert.match(debugLog, new RegExp(`HTTP 响应 #${requestId}`))
    assert.match(debugLog, /"Authorization": "\[已隐藏\]"/)
    assert.match(debugLog, /"status": 503/)
    assert.match(debugLog, /JSQueryInitInfo 调用成功[\s\S]+"bridge": "window.Android"[\s\S]+"id": "20001"[\s\S]+"hasHttpCredential": true/)
    assert.doesNotMatch(debugLog, /test-http-secret|test-wim-secret|native-wim-secret/)
    assert.equal(await page.evaluate(() => window.initInfoCalls), 2)
    await page.getByRole('button', { name: '扫描原生桥' }).click()
    const bridgeLog = await page.locator('.whack-duel-log-dialog pre').innerText()
    assert.match(bridgeLog, /原生桥扫描结果[\s\S]+window\.Android[\s\S]+JSQueryInitInfo[\s\S]+window\.NativeTestBridge[\s\S]+postMessage/)
    assert.doesNotMatch(bridgeLog, /test-http-secret|test-wim-secret|native-wim-secret|test-bridge-secret/)
    await page.getByRole('button', { name: '检查 close', exact: true }).click()
    const closeLog = await page.locator('.whack-duel-log-dialog pre').innerText()
    const closeReport = JSON.parse(closeLog.split('关闭接口检查\n').at(-1))
    assert.equal(closeReport.selectedBridge, 'window.Android')
    assert.deepEqual(closeReport.bridges.find(({ path }) => path === 'window.Android'), {
      path: 'window.Android', present: true, closeType: 'function', callHandlerType: 'undefined', jsFunctionLength: 0,
    })
    assert.equal(closeReport.sdkMethod, 'window.Android.close')
    assert.equal(closeReport.gameId, room.game_id)
    assert.equal(closeReport.gameIdType, 'string')
    assert.deepEqual(await page.evaluate(() => window.nativeCloseCalls), [])
    assert.equal(await page.evaluate(() => window.initInfoCalls), 2)
    if (screenshotsDir) await page.screenshot({ path: `${screenshotsDir}/whack-app-debug.png` })
    const panel = page.getByRole('dialog', { name: '调试' })
    const copy = panel.getByRole('button', { name: '复制日志', exact: true })
    const fullLog = await panel.locator('pre').evaluate(log => {
      log.scrollTop = 0
      return log.textContent
    })
    const normalizeNewlines = text => text.replace(/\r\n/g, '\n')
    await copy.click()
    await panel.getByText('日志已复制', { exact: true }).waitFor()
    assert.equal(normalizeNewlines(await page.evaluate(() => navigator.clipboard.readText())), fullLog)
    assert.doesNotMatch(fullLog, /test-http-secret|test-wim-secret|native-wim-secret|test-bridge-secret/)

    await page.evaluate(async () => {
      window.testClipboard = navigator.clipboard
      await window.testClipboard.writeText('clipboard sentinel')
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    })
    await copy.click()
    assert.equal(normalizeNewlines(await page.evaluate(() => window.testClipboard.readText())), fullLog)
    await page.evaluate(() => {
      delete navigator.clipboard
      delete window.testClipboard
    })

    await panel.getByRole('button', { name: '清空日志', exact: true }).click()
    await copy.click()
    await panel.getByText('暂无日志可复制', { exact: true }).waitFor()
    assert.equal(normalizeNewlines(await page.evaluate(() => navigator.clipboard.readText())), fullLog)
    await panel.getByRole('button', { name: '关闭', exact: true }).click()
    await reconnect(page)
    await checkFailure(page, /房间信息缺少 WIM 登录凭证/)
    assert.equal(connections, 0)
    await reconnect(page)
    await checkFailure(page, /WIM WebSocket 连接已断开/)
    await reconnect(page)
    await page.locator('.whack-sdk-status[data-connection="open"]').waitFor({ state: 'attached' })
    assert.equal(calls, 4)
    assert.equal(connections, 2)
    await page.getByRole('button', { name: '调试', exact: true }).click()
    const wimLog = await page.locator('.whack-duel-log-dialog pre').innerText()
    assert.match(wimLog, /"wim": \{\s+"token": "\[已隐藏\]"/)
    assert.doesNotMatch(wimLog, /test-wim-secret|native-wim-secret/)
    await page.getByRole('dialog', { name: '调试' }).getByRole('button', { name: '关闭', exact: true }).click()

    await page.clock.install()
    const socketCreated = new Promise(resolve => { notifySilentConnection = resolve })
    await page.goto(roomUrl)
    await socketCreated
    await page.clock.fastForward(11_000)
    await checkFailure(page, /WIM 加入聊天室超时/)
    assert.deepEqual(await page.evaluate(() => window.nativeCloseCalls), [])

    for (const signal of ['event', 254, 404]) {
      roomStatus = 1
      await page.goto(roomUrl)
      await page.locator('.whack-sdk-status[data-connection="open"]').waitFor({ state: 'attached' })
      const callsBeforeRelease = calls
      if (signal === 'event') {
        currentSocket.send(JSON.stringify({ type: 'room.released', payload: { room_id: room.chat_room_id } }))
      } else {
        roomStatus = signal
        currentSocket.close({ code: 1000 })
      }
      const released = page.getByRole('dialog', { name: '房间已经被释放' })
      await released.waitFor()
      assert.equal(calls, callsBeforeRelease + (signal === 'event' ? 0 : 1))
      assert.equal(await page.getByRole('dialog', { name: '服务器连接失败' }).count(), 0)
      assert.equal(await page.locator('.whack-duel-seat[aria-disabled="false"]').count(), 0)
      await released.getByRole('button', { name: '确定', exact: true }).click()
      assert.deepEqual(await page.evaluate(() => window.nativeCloseCalls), [[room.game_id]])
      await page.getByRole('button', { name: '调试', exact: true }).click()
      const debug = page.getByRole('dialog', { name: '调试' })
      assert.equal(await debug.getByRole('button', { name: '重新连接' }).isVisible(), false)
      assert.doesNotMatch(await debug.locator('pre').innerText(), /服务器连接失败/)
      await debug.getByRole('button', { name: '关闭', exact: true }).click()
    }
    roomStatus = 255
    const socketsBefore = connections
    await page.goto(roomUrl)
    await page.getByRole('dialog', { name: '房间已经被释放' }).getByRole('button', { name: '确定', exact: true }).click()
    assert.equal(connections, socketsBefore)
    assert.deepEqual(await page.evaluate(() => window.nativeCloseCalls), [[room.game_id]])

    await page.route('**/sdk.config.json', route => route.fulfill({ status: 404 }))
    await page.goto(roomUrl)
    await page.getByRole('dialog', { name: '服务器连接失败' }).waitFor()
    assert.equal(await page.getByRole('button', { name: '调试', exact: true }).count(), 0)
    assert.equal(await page.locator('.whack-sdk > .whack-sdk-header').count(), 0)
    assert.equal(await page.locator('#whack-root .whack-sdk-screen[data-screen="lobby"]').isVisible(), true)
    console.log('smoke: SDK lobby distinguishes released rooms from HTTP and WebSocket failures')
  } finally {
    await context.close()
  }
}
