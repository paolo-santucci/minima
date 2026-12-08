/* SPDX-License-Identifier: MPL-2.0 */
import { DEFAULT_WORDS_PER_MINUTE } from './reading-time';

export interface ReadingPoint { section: number; word: number; at: number }
const MIN_SPEED = 60;
const MAX_SPEED = 800;
const MIN_SECONDS = 8;
const MAX_SECONDS = 180;
const MIN_WORDS = 30;
const MAX_WORDS = 1200;
const WEIGHT = 0.2;

function validSpeed(speed: number) {
  return Number.isFinite(speed) && speed >= MIN_SPEED && speed <= MAX_SPEED;
}

export class ReadingPace {
  private previous: ReadingPoint | null = null;
  private estimate: number;
  constructor(saved: number = DEFAULT_WORDS_PER_MINUTE) {
    this.estimate = validSpeed(saved) ? saved : DEFAULT_WORDS_PER_MINUTE;
  }
  get speed() { return this.estimate; }
  reset() { this.previous = null; }
  observe(point: ReadingPoint, forwardPageTurn: boolean): number {
    const previous = this.previous;
    this.previous = point;
    if (!previous || !forwardPageTurn || previous.section !== point.section) return this.speed;
    const seconds = (point.at - previous.at) / 1000;
    const words = point.word - previous.word;
    if (seconds < MIN_SECONDS || seconds > MAX_SECONDS || words < MIN_WORDS || words > MAX_WORDS) return this.speed;
    const sample = words * 60 / seconds;
    if (validSpeed(sample)) this.estimate = Math.round(this.estimate * (1 - WEIGHT) + sample * WEIGHT);
    return this.speed;
  }
}
