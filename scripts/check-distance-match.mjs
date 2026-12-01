import assert from 'node:assert/strict'

// Run on a Chinese page after the SDK starts the race.
export async function checkDistanceMatch(page) {
  assert.equal(await page.locator('.hud-pause').isVisible(), false)
  await page.keyboard.press('Escape')
  await page.keyboard.press('KeyR')
  assert.equal(await page.locator('[data-screen="hud"].is-active').count(), 1)
  // Drop the rider below the track and step through the real checkpoint respawn.
  await page.evaluate(() => {
    const { game } = window.__game
    game.sim.cp = 1
    game.retryCheckpoint()
    const checkpoint = game.level.checkpoints[1]
    const checkpointScore = Math.floor(checkpoint.z - game.level.checkpoints[0].z)
    for (let i = 0; i < 12; i++) game.step(1 / 60)
    if (game.hud().distanceMeters <= checkpointScore) throw new Error('Expected progress beyond the checkpoint')
    game.sim.p.y -= 60
    game.step(1 / 60)
    if (game.mode !== 'dying') throw new Error('Expected fall')
    if (game.hud().distanceMeters !== checkpointScore) throw new Error('Crash did not roll back the score')
    for (let i = 0; i < 50 && game.mode === 'dying'; i++) game.step(1 / 60)
    if (game.sim.p.z !== checkpoint.z || game.hud().distanceMeters !== checkpointScore) throw new Error('Respawn changed checkpoint score')
    for (let i = 0; i < 12; i++) game.step(1 / 60)
    if (game.hud().distanceMeters !== Math.floor(game.sim.p.z - game.level.checkpoints[0].z)) throw new Error('Replayed distance was counted twice')
  })
  const secondsLeft = await page.evaluate(() => window.__game.game.hud().time)
  await page.clock.fastForward(Math.floor(secondsLeft * 1000) - 1500)
  assert.equal(await page.locator('[data-screen="hud"].is-active').count(), 1)
  assert.match(await page.locator('[data-hud="time"]').innerText(), /^[12] 秒$/)

  // End the match during another crash, with visible progress back at the checkpoint.
  return page.evaluate(() => {
    const { game } = window.__game
    game.sim.cp = 1
    game.retryCheckpoint()
    for (let i = 0; i < 30; i++) game.step(1 / 60)
    if (game.mode !== 'playing') throw new Error('Expected rider to reach the final crash position')
    game.sim.p.y -= 60
    game.step(1 / 60)
    const start = game.level.checkpoints[0].z
    const peak = Math.floor(game.sim.p.z - start)
    const checkpoint = Math.floor(game.level.checkpoints[1].z - start)
    if (game.mode !== 'dying' || game.hud().distanceMeters !== checkpoint || peak <= checkpoint) {
      throw new Error('Expected visible progress below the distance reached at the crash')
    }
    return peak
  })
}
