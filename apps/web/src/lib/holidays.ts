// The government calendar's files on data.gov.tw, against what is imported
// (ADR-151). Pure, tested with plain node (`pnpm test`).

export interface SourceFile {
  year: number
  url: string
}

export interface ImportedYear {
  year: number
  sourceUrl: string
}

/**
 * Where an imported year stands against the file listed for it: not
 * imported, imported from that file, from an earlier file the government
 * has since replaced, from a file uploaded by hand, or from another address.
 */
export type SourceStatus = 'missing' | 'current' | 'replaced' | 'file' | 'other'

function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function sourceStatus(
  file: SourceFile,
  years: Array<ImportedYear>,
): SourceStatus {
  const imported = years.find((y) => y.year === file.year)
  if (!imported) return 'missing'
  if (imported.sourceUrl === file.url) return 'current'
  if (imported.sourceUrl === '') return 'file'
  return host(imported.sourceUrl) === host(file.url) ? 'replaced' : 'other'
}

export const statusText: Record<SourceStatus, string> = {
  missing: '未匯入',
  current: '已是最新',
  replaced: '有更新的版本',
  file: '從檔案匯入',
  other: '從其他網址匯入',
}

/** What importing the listed file does for a year in that state. */
export const actionText: Record<SourceStatus, string> = {
  missing: '匯入',
  current: '重新匯入',
  replaced: '更新',
  file: '改用這個檔案',
  other: '改用這個檔案',
}

/** The 民國 year of a year. */
export function rocYear(year: number): number {
  return year - 1911
}
