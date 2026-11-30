// The notifications' bell (M15). Pure, tested with node.

/** When a notification came, as people say it: 剛剛, 5 分鐘前, 昨天 21:05, 11/20. */
export function whenText(iso: string, now: Date): string {
  const d = new Date(iso)
  const minutes = Math.floor((now.getTime() - d.getTime()) / 60000)
  if (minutes < 1) return '剛剛'
  if (minutes < 60) return `${minutes} 分鐘前`
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(now) - day(d)) / 86400000)
  if (days === 0) return time
  if (days === 1) return `昨天 ${time}`
  return `${d.getMonth() + 1}/${d.getDate()}`
}
