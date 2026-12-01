import { createAppBridge, createGameSdkFromConfig, RESULT_RULE_CODES } from 'whack-game-sdk'
import 'whack-game-sdk/styles.css'
import type { FrostlineGame } from './main'

export async function startWhackLobby(root: HTMLElement, surface: HTMLElement, ready: Promise<FrostlineGame>): Promise<void> {
  const appBridge = createAppBridge()
  function useAppLobbyInset() {
    const { Android } = window as Window & { Android?: { JSQueryInitInfo?: unknown } }
    if (typeof Android?.JSQueryInitInfo === 'function') {
      root.style.setProperty('--whack-lobby-top-inset', '0px')
    }
  }
  useAppLobbyInset()
  let activeGame: FrostlineGame | undefined
  const sdk = await createGameSdkFromConfig({
    root,
    appBridge,
    requireCommunityRoom: true,
    title: '霜线·零点',
    onAppUser: useAppLobbyInset,
    game: {
      async prepare({ container, signal }) {
        const game = await ready
        if (signal.aborted) return
        activeGame = game
        container.append(surface)
        surface.hidden = false
        surface.inert = true
        game.prepareDistanceMatch()
      },
      async start({ payload, signal, finish }) {
        if (!activeGame) throw new Error('Distance match was not prepared')
        surface.inert = false
        const { distanceMeters } = await activeGame.playDistanceMatch(signal)
        if (signal.aborted) return
        const codes = payload.resultRules.length ? payload.resultRules.map(rule => rule?.rule_code) : [RESULT_RULE_CODES.DISTANCE]
        const scores = []
        if (codes.includes(RESULT_RULE_CODES.DISTANCE)) {
          scores.push({ type: RESULT_RULE_CODES.DISTANCE, score: distanceMeters * 100 })
        }
        if (codes.includes('MAX_SCORE')) scores.push({ type: 'MAX_SCORE', score: distanceMeters })
        finish({ scores })
      },
      stop() {
        surface.hidden = true
        surface.inert = false
        document.body.insertBefore(surface, root)
        activeGame?.stop()
        activeGame = undefined
      },
    },
    onError: (error, operation) => console.error(`WhackGameSDK: ${operation}`, error),
  }).catch(error => {
    appBridge.destroy()
    throw error
  })

  sdk.start()
  window.addEventListener('pagehide', event => {
    if (event.persisted) return
    sdk.destroy()
    appBridge.destroy()
  })
}
