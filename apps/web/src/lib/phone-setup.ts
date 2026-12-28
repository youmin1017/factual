// How a phone is set up to send its notifications (ADR-242), as the 手機通知
// page says it on the desktop and on the phone: MacroDroid on Android, the
// Shortcuts app on an iPhone, which tells an automation of other apps'
// notifications since iOS 27. Pure, tested with node.

export type PhoneSystem = 'android' | 'iphone'

export const phoneSystems: Array<{ value: PhoneSystem; label: string }> = [
  { value: 'android', label: 'Android' },
  { value: 'iphone', label: 'iPhone' },
]

export interface SetupStep {
  /** The part of the automation it is about. */
  label: string
  text: string
  /** Something to paste there, and what it is called. */
  copy?: { text: string; what: string }
  /** Fields to add there: the name typed, and what goes in as its value. */
  fields?: Array<{ name: string; value: string }>
}

/** Where a phone sends its notifications on this site. */
export function phoneUrl(origin: string): string {
  return `${origin}/api/phone-notifications`
}

/**
 * The body MacroDroid sends: the app, the title and the text, a line each.
 * As text/plain: MacroDroid does not escape what it puts in, so a quote or
 * a line break in a notification would break JSON. Shortcuts does escape,
 * and sends JSON.
 */
export const macroDroidBody = '{not_app_name}\n{not_title}\n{notification}'

const header: SetupStep = {
  label: '標頭',
  text: '加一個 Authorization，值是在下面新增權杖時複製的那一串（Bearer 開頭）。',
}

/** The steps to set a phone up, in order. */
export function phoneSetup(
  system: PhoneSystem,
  origin: string,
): Array<SetupStep> {
  const url = { text: phoneUrl(origin), what: '網址' }
  if (system === 'android')
    return [
      {
        label: '觸發條件',
        text: '在 MacroDroid 新增巨集，選「通知」（Notification），只勾銀行、信用卡和付款的 App；內容排除「驗證碼」，免得把驗證碼也傳進來。',
      },
      {
        label: '動作',
        text: '選 HTTP Request，方法 POST，網址貼上：',
        copy: url,
      },
      header,
      {
        label: '內容',
        text: '內容類型選 text/plain，貼上這三行：',
        copy: { text: macroDroidBody, what: '內容' },
      },
    ]
  return [
    {
      label: '觸發條件',
      text: '要 iOS 27 以上。在「捷徑」新增自動化，選「通知」，只加會發刷卡通知的銀行和付款 App；它們的其他通知也會傳進來，記帳時略過就好。',
    },
    {
      label: '動作',
      text: '加入「取得 URL 內容」，方法選 POST，網址貼上：',
      copy: url,
    },
    header,
    {
      label: '內容',
      text: '「要求內文」選 JSON，加三個文字欄位，值選通知的變數：',
      fields: [
        { name: 'app', value: 'App' },
        { name: 'title', value: '標題' },
        { name: 'text', value: '內文' },
      ],
    },
    {
      label: '執行',
      text: '關掉執行前的詢問，並允許在鎖定時執行；不然要你按過才會傳。',
    },
  ]
}

/** The system of the phone the page is open on; Android where it is not an iPhone. */
export function phoneSystemOf(userAgent: string): PhoneSystem {
  return /iPhone|iPod/.test(userAgent) ? 'iphone' : 'android'
}
