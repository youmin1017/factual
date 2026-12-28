import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { PageHeader, Section } from '#/components/section'
import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { $api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { panes, parseKeymap } from '#/lib/keymap'
import { formatAmount } from '#/lib/money'
import { preferencesQuery } from '#/lib/preferences'
import { cn } from '#/lib/utils'
import type { Pane } from '#/lib/keymap'
import type { EditorMode } from '#/lib/preferences'

export const Route = createFileRoute('/_app/settings/editor')({
  staticData: { crumb: '編輯器', section: '設定' },
  component: EditorSettingsPage,
})

// Settings of the Vim-style editors (ADR-070): the register grid now, the
// CodeMirror slash blocks later. They are the user's own, on every device.

function EditorSettingsPage() {
  return (
    <div>
      <PageHeader title="編輯器" />
      <EditingMode />
      <AmountFormat />
      <KeymapForm />
      <Section
        title="寫法"
        description="和 Vim 一樣；右邊的按鍵不會再被對應（全部視為 noremap）。"
        stacked
      >
        <dl className="grid gap-x-10 gap-y-1 text-sm leading-relaxed md:grid-cols-[auto_1fr] md:gap-y-3">
          {reference.map(([code, text]) => (
            <div key={code} className="contents">
              <dt>
                <code className="font-mono">{code}</code>
              </dt>
              <dd className="mb-2 text-muted-foreground md:mb-0">{text}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  )
}

// What each pane of `autocmd FileType` is (ADR-075); typed by `Pane`, so a
// new pane cannot be left out here.
const paneNames: Record<Pane, string> = {
  sidebar: '側欄',
  register: '明細',
  split: '拆分視窗',
  budget: '預算頁',
  schedules: '排程',
  goals: '目標',
  friends: '朋友和群組的分帳',
  accounts: '帳戶',
  providers: '登入方式',
  users: '使用者',
  connector: 'MCP',
  phone: '手機通知的設定',
  notifications: '手機通知',
  invoices: '發票',
  carriers: '載具',
  payees: '收付款對象',
  reports: '報表',
  main: '分帳頁和其他頁面',
}

const reference: Array<[string, string]> = [
  ['nnoremap H 0', '一般模式：按 H 等於按 0'],
  [
    'inoremap jk <Esc>',
    '插入模式：連按 jk 回到一般模式（兩鍵要在 timeoutlen 內，預設 1 秒）',
  ],
  [
    'set timeoutlen=500',
    '多鍵對應等下一個鍵的時間（毫秒，100 到 5000，預設 1000）；越短，只打 j 之後越快出現建議清單',
  ],
  [
    'inoremap <C-j> <C-n>',
    '插入模式：Ctrl-j 選下一個建議。Chrome 不讓網頁攔下 Ctrl-n（會開新視窗），可以這樣換成別的鍵',
  ],
  [
    'vnoremap D d',
    '選取模式（V 選取多列）：按 D 等於按 d；noremap 同時用在一般和選取模式',
  ],
  ['let mapleader = " "', '之後的 <Leader> 代表空白鍵（預設是反斜線 \\）'],
  ['nnoremap <Leader>w :w<CR>', '空白鍵再按 w：儲存'],
  [
    'nnoremap <C-h> <C-w>h',
    'Ctrl-h 移到左邊的窗格（側欄）；<C-w>j、<C-w>k、<C-w>l 是下、上、右。瀏覽器的 Ctrl-w 會關掉分頁，所以要這樣對應才能用',
  ],
  [
    'autocmd FileType sidebar nnoremap l <CR>',
    `只在某個窗格有效：在側欄按 l 打開帳戶。窗格有 ${panes.map((p) => `${p}（${paneNames[p]}）`).join('、')}，可用逗號列出多個`,
  ],
  ['<Esc> <CR> <Tab> <BS>', 'Esc、Enter、Tab、Backspace'],
  ['<C-d> <S-Tab> <Up>', 'Ctrl-d、Shift-Tab、方向鍵'],
  ['" 註解', '以雙引號開頭的行會被略過'],
]

const keymapExample = `" 例如：在插入模式快速按 jk 回到一般模式
inoremap jk <Esc>
let mapleader = " "
nnoremap <Leader>w :w<CR>
" Ctrl-h/j/k/l 在側欄、明細和拆分視窗之間移動
nnoremap <C-h> <C-w>h
nnoremap <C-j> <C-w>j
nnoremap <C-k> <C-w>k
nnoremap <C-l> <C-w>l
" 在側欄按 l 打開帳戶
autocmd FileType sidebar nnoremap l <CR>`

/**
 * How the grids are edited (ADR-154): Vim keys, standard (an action bar,
 * taps and ordinary keys), or by device.
 */
function EditingMode() {
  const queryClient = useQueryClient()
  const prefs = useQuery(preferencesQuery())
  const chosen = prefs.data?.editorMode ?? 'auto'
  const save = $api.useMutation('patch', '/me/preferences', {
    onSuccess: (data) => {
      queryClient.setQueryData(preferencesQuery().queryKey, data)
      toast.success('編輯方式已儲存')
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  })
  const options: Array<{ value: EditorMode; label: string }> = [
    { value: 'auto', label: '依裝置' },
    { value: 'vim', label: 'Vim' },
    { value: 'standard', label: '一般' },
  ]
  return (
    <Section
      title="編輯方式"
      brief
      description="Vim：用按鍵編輯，:w 儲存。一般：點格子打字、右鍵看動作，改完自動儲存。依裝置：有滑鼠用 Vim，觸控用一般。"
    >
      <div
        role="group"
        aria-label="編輯方式"
        className="flex w-fit items-center rounded-md border border-rule text-sm"
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={chosen === o.value}
            disabled={prefs.isPending || save.isPending}
            onClick={() =>
              chosen !== o.value &&
              save.mutate({ body: { editorMode: o.value } })
            }
            className={cn(
              'flex h-9 items-center px-3 text-muted-foreground first:rounded-l-md last:rounded-r-md hover:text-foreground disabled:opacity-60',
              chosen === o.value && 'bg-accent text-foreground',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </Section>
  )
}

/**
 * How amounts group their digits (ADR-122): by three (1,000,000) or by four
 * (100,0000, as 萬 counts them), shown everywhere and put in while typing.
 */
function AmountFormat() {
  const queryClient = useQueryClient()
  const prefs = useQuery(preferencesQuery())
  const chosen = prefs.data?.amountGrouping ?? 3
  const save = $api.useMutation('patch', '/me/preferences', {
    onSuccess: (data) => {
      queryClient.setQueryData(preferencesQuery().queryKey, data)
      toast.success('金額格式已儲存')
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  })
  const options: Array<{ value: 3 | 4; label: string; sample: string }> = [
    { value: 3, label: '每三位', sample: formatAmount(123456789, 0, 3) },
    { value: 4, label: '每四位（萬）', sample: formatAmount(123456789, 0, 4) },
  ]
  return (
    <Section
      title="金額格式"
      brief
      description="金額的逗號怎麼分：顯示時，以及在格子裡輸入金額時自動加上。"
    >
      <div
        role="group"
        aria-label="金額的分位"
        className="flex w-fit items-center rounded-md border border-rule text-sm"
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={chosen === o.value}
            disabled={prefs.isPending || save.isPending}
            onClick={() =>
              chosen !== o.value &&
              save.mutate({ body: { amountGrouping: o.value } })
            }
            className={cn(
              'flex h-9 items-center gap-x-3 px-3 whitespace-nowrap text-muted-foreground max-md:h-auto max-md:flex-col max-md:py-1.5 first:rounded-l-md last:rounded-r-md hover:text-foreground disabled:opacity-60',
              chosen === o.value && 'bg-accent text-foreground',
            )}
          >
            {o.label}
            <span className="amount">{o.sample}</span>
          </button>
        ))}
      </div>
    </Section>
  )
}

/** The editors' key mappings, written like a vimrc (ADR-070). */
function KeymapForm() {
  const queryClient = useQueryClient()
  const prefs = useQuery(preferencesQuery())
  const [draft, setDraft] = useState<string | null>(null)
  // The version of the mappings the draft was written from: saving is
  // refused when they were changed elsewhere since (ADR-205, ADR-206), e.g.
  // by the connector.
  const [base, setBase] = useState<string | null>(null)
  const [error, setError] = useState('')

  const saved = prefs.data?.editorKeymap ?? ''
  const version = prefs.data?.editorKeymapVersion
  const text = draft ?? saved
  const { keymap, errors } = parseKeymap(text)
  const count =
    keymap.normal.length + keymap.visual.length + keymap.insert.length

  const save = $api.useMutation('patch', '/me/preferences', {
    onSuccess: (data) => {
      queryClient.setQueryData(preferencesQuery().queryKey, data)
      setDraft(null)
      setBase(null)
      toast.success('自訂快捷鍵已儲存')
    },
    onError: async (e) => {
      setError(apiErrorMessage(e))
      if ((e as { code?: string }).code === 'keymap_changed') {
        // Show the new version under 捨棄修改; saving again replaces it.
        const fresh = await queryClient.fetchQuery({
          ...preferencesQuery(),
          staleTime: 0,
        })
        setBase(fresh.editorKeymapVersion)
      }
    },
  })

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    save.mutate({
      body: { editorKeymap: text, editorKeymapVersion: base ?? version },
    })
  }

  function discard() {
    setDraft(null)
    setBase(null)
    setError('')
  }

  return (
    <Section
      title="自訂快捷鍵"
      brief
      description={
        <>
          用 vimrc 的寫法設定快捷鍵：
          <code className="font-mono">nnoremap</code>、
          <code className="font-mono">inoremap</code> 和{' '}
          <code className="font-mono">let mapleader</code>
          。每個表格和側欄都用這份設定。
        </>
      }
    >
      <form className="w-full max-w-2xl space-y-3" onSubmit={onSubmit}>
        <Textarea
          aria-label="自訂快捷鍵"
          value={text}
          placeholder={keymapExample}
          rows={8}
          spellCheck={false}
          maxLength={8000}
          className="font-mono text-sm"
          onChange={(e) => {
            if (draft === null) setBase(version ?? null)
            setDraft(e.target.value)
          }}
          disabled={prefs.isPending}
        />
        {errors.length > 0 ? (
          <ul className="space-y-1 text-sm text-destructive" role="alert">
            {errors.map((e) => (
              <li key={e.line}>
                第 {e.line} 行：{e.message}（這行會被略過）
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {count > 0 ? `${count} 個自訂快捷鍵` : '目前沒有自訂快捷鍵'}
          </p>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={save.isPending || draft === null || draft === saved}
          >
            {save.isPending ? '儲存中…' : '儲存'}
          </Button>
          {draft !== null && draft !== saved && (
            <Button type="button" variant="outline" onClick={discard}>
              捨棄修改
            </Button>
          )}
          {!text.trim() && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (draft === null) setBase(version ?? null)
                setDraft(keymapExample)
              }}
            >
              填入範例
            </Button>
          )}
        </div>
      </form>
    </Section>
  )
}
