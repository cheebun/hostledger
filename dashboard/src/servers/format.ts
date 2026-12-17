import { strings } from '@/strings'
import { fromMb } from './form'

const S = strings.servers

/** A size in whole MB, in the largest 1024-based unit that shows it exactly (`1536` → "1.5 GB"). */
export function sizeText(mb: number): string {
  const { value, unit } = fromMb(mb)
  return `${value} ${unit}`
}

/** A port speed in Mbit/s, shown in Gbit/s from 1000 (network units are 1000-based). */
export const portText = (mbps: number) => (mbps < 1000 ? S.mbits(mbps) : S.gbits(mbps / 1000))

/** The core's `initial_change_bp` as "+12 % since purchase" (basis points: 1200 = 12 %). */
export function changeText(bp: number): string {
  // Whole basis points over 100 print as exact decimals.
  return bp === 0 ? S.unchangedSincePurchase : S.sincePurchase(`${bp > 0 ? '+' : '−'}${Math.abs(bp) / 100}`)
}
