export const MATCH_DURATION_MS = 60_000

export class DistanceMatch {
  readonly deadline = performance.now() + MATCH_DURATION_MS
  private completedLaps = 0
  private lapMeters = 0
  private bestMeters = 0

  constructor(private readonly startZ: number, private readonly finishZ: number) {}

  get secondsLeft(): number {
    return Math.max(0, this.deadline - performance.now()) / 1000
  }

  get distanceMeters(): number {
    return Math.floor(this.completedLaps * (this.finishZ - this.startZ) + this.lapMeters)
  }

  get bestDistanceMeters(): number {
    return this.bestMeters
  }

  recordPosition(z: number): void {
    this.lapMeters = Math.max(0, Math.min(z, this.finishZ) - this.startZ)
    this.bestMeters = Math.max(this.bestMeters, this.distanceMeters)
  }

  completeLap(): void {
    this.completedLaps += 1
    this.recordPosition(this.startZ)
  }
}
