declare module 'whack-game-sdk' {
  interface RoundContext {
    container: HTMLElement
    payload: { resultRules: { rule_code: string }[] }
    signal: AbortSignal
    finish(data: { scores: { type: string; score: number }[] }): boolean
  }

  interface AppBridge {
    readonly available: boolean
    call(method: string, params: unknown): Promise<unknown>
    destroy(): void
  }

  export function createAppBridge(): AppBridge
  export const RESULT_RULE_CODES: Readonly<{ DISTANCE: 'DISTANCE'; SCORE: 'SCORE'; TIME: 'TIME' }>

  export function createGameSdkFromConfig(options: {
    root: HTMLElement
    appBridge: AppBridge
    requireCommunityRoom: boolean
    title: string
    onAppUser?(): void
    game: {
      start(context: RoundContext): Promise<void>
      stop(): void
    }
    onError(error: unknown, operation: string): void
  }): Promise<{ start(): void; destroy(): void }>
}
