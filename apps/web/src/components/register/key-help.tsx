import { Link } from '@tanstack/react-router'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { keyParts } from '#/lib/hints'
import type { Keymap, KeymapMode, Pane } from '#/lib/keymap'

/** One line of the reference: the keys, and what they do. */
type Entry = [keys: string, does: string]

export type KeyGroup = { title: string; entries: Array<Entry> }

/** The account register and its split window. */
export const registerKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['h j k l', '左、下、上、右（方向鍵也可以）'],
      ['w b  Tab', '下一欄、上一欄'],
      ['0 $', '第一欄、最後一欄'],
      ['gg G', '第一列、最後一列；5G 到第 5 列'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['5j', '數字加移動：往下 5 列'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
      [
        'K',
        '在發票欄，有多張發票時：彈出所有號碼（按任何鍵或移動滑鼠關閉）；其他欄：在下方看這一格的全文（太長被截掉的備註）',
      ],
    ],
  },
  {
    title: '修改',
    entries: [
      ['i a Enter', '編輯這一格'],
      ['c s', '清空這一格再編輯'],
      ['o O', '在下面、上面新增一筆'],
      ['x', '核對 / 取消核對'],
      [
        'A',
        '確認標著 ? 的交易（同那一列的「確認」），立刻生效；是你付的錢還沒選帳戶時先選帳戶，:w 儲存並確認。V 選取可以一次多筆',
      ],
      [
        'dd',
        '刪除並放進暫存，p 把同一筆放回游標下面（ddp 往下移、ddkP 往上移；再按一次 p 才是貼上複本；dd 再按一次取消刪除）；3dd 刪三筆',
      ],
      ['yy p P', '複製，貼在下面、上面'],
      ['u Ctrl-r', '復原、重做'],
      ['.', '重複上一個動作'],
      [
        'Alt-j Alt-k',
        '同一天的交易調整順序：往下（較早）、往上（較晚）搬一列（V 選取幾筆一起搬；:w 儲存）；換到別天請改日期',
      ],
      [
        'za zo zc',
        '展開、收起交易底下的帳戶和分期；zo 展開並移到那一行，h l 在帳戶、期數、年利率之間移動。帳戶：i 從清單換（記錯帳戶時用，:w 後移過去）；期數、年利率：i 直接打，Enter 在狀態列預覽每一期，:w 才建立（u 可復原）；期數清空就取消；:w 時期初餘額之後已到期的期數會入帳，改過的分期會把已入帳的期數照新計畫重新入帳；已分期的交易改「支出」是改總額',
      ],
    ],
  },
  {
    title: '選取多列',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['o', '跳到選取的另一端'],
      ['d y x', '刪除（也可以 p 貼上）、複製、核對選取的交易'],
      ['c', '修改選取交易的這一欄'],
      ['gv', '選回上一次的範圍'],
      ['Esc', '取消選取'],
    ],
  },
  {
    title: '編輯中',
    entries: [
      ['Tab Shift-Tab', '存下這一格，到下一格、上一格'],
      ['↓ ↑', '在建議清單裡移動'],
      ['Ctrl-n Ctrl-p', '同上；Chrome 不讓網頁用 Ctrl-n，可以對應成別的鍵'],
      ['Enter', '採用建議的項目'],
      ['Esc', '回到一般模式；剛新增的空白交易會留著，可以先改日期'],
      ['Ctrl-c', '放棄這一格的修改；剛新增的空白交易就不新增了'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w  Ctrl-s', '儲存'],
      [':q  :wq', '離開、儲存後離開'],
      [':e!', '放棄所有未儲存的變更'],
      [':sp', '把這筆交易拆分成多個類別'],
      [':12', '跳到第 12 列'],
    ],
  },
  {
    title: '篩選',
    entries: [
      [
        '/',
        '到上面的篩選列：打條件，Enter 套用，Esc 回到明細；網址會記住，可以加書籤',
      ],
      [
        'Tab ↓ ↑',
        '篩選列會列出欄位、類別、帳戶、對象、標籤和日期：Tab 或 ↓ ↑ 選，Enter 採用（只剩一個時 Tab 直接採用）',
      ],
      [':filter cat:飲食 date:thismonth', '篩選交易（同 /）'],
      [':nofilter', '取消篩選'],
      [
        'cat:飲食 label:車',
        '類別（寫路徑或名稱，含子類別）、標籤、kind:expense 或 kind:income（所有支出或收入類別）；帳戶 acct:台新、對象 payee:全聯、備註 note:晚餐',
      ],
      [
        'date:2026-11',
        '日、月、季（2026Q3）、年，或範圍 2026-01..2026-03（含結尾）、2026-11..；也可以寫 today yesterday thismonth lastmonth thisyear lastyear',
      ],
      ['is:review', '待確認的交易（別人記的分帳、估計金額的排程）'],
      [
        'amt:>500',
        '金額：> >= < <= =；不寫正負號比大小，寫了才比正負（amt:<0 是支出）',
      ],
      [
        'inv:XY12345678',
        '發票號碼（寫一部分也可以）；inv:none 是沒有發票號碼的交易，inv:any 是有的',
      ],
      [
        '-cat:轉帳  全聯',
        '前面加 - 是排除；沒有欄位的字找對象、備註、類別和帳戶。同一個欄位寫兩次是「或」，不同欄位要同時符合',
      ],
      [
        '累計',
        '篩選時最後一欄是篩出來的交易由舊到新的累計；上方的合計只算符合條件的分錄（cat: 時就是那個類別的花費）。篩選時不能調整順序和餘額',
      ],
    ],
  },
  {
    title: '餘額',
    entries: [
      [
        '期初餘額',
        '開戶那天開始時的餘額：補記更早的交易不會改變它，它的金額由系統算；改它的金額就是改那天的餘額。在它之前的交易已含在期初餘額裡，不從預算扣（類別顯示成淡色）',
      ],
      [
        ':balance 12/15 12500',
        '餘額調整：讓那天結束時的餘額是 12500（不寫日期是今天），之後補記更早的交易也不會改變它；:w 儲存',
      ],
      [
        '類別選「餘額調整」',
        '把這一筆變成餘額調整：金額就是調多少（支出是調少、收入是調多），之後固定那天結束時的餘額；:w 儲存',
      ],
    ],
  },
  {
    title: '排程',
    entries: [
      [
        '淡色列',
        '接下來 30 天還沒入帳的排程（預定）；直接改再 :w，就照改過的入帳',
      ],
      [':post', '預定列照原樣立刻入帳（V 選取可以一次多筆）'],
      [':skip', '略過這一期（到排程頁 :unskip 可以取消）'],
      ['~', '用估計金額記的：入帳後 A 確認，或直接改成實際金額'],
      [':schedule', '用這筆交易建立每月的排程（從下個月的同一天開始）'],
    ],
  },
  {
    title: '待確認',
    entries: [
      [
        '列首的 ?',
        '等你看過的交易：別人記的分帳（已經算進預算）、排程用估計金額記的。篩選 is:review 列出全部',
      ],
      ['A', '沒問題，確認（V 選取可以一次多筆）；篩選時接著到下一筆'],
      [
        '選付款帳戶',
        '別人記、你付錢的分帳先記在「待確認付款」：A 或在帳戶欄 i 選是哪個帳戶，:w 儲存並確認；選了帳戶才算確認',
      ],
      [':review', '同 A'],
      [':w', '改過類別、備註或金額的，儲存時就一起確認'],
    ],
  },
  {
    title: '信用卡帳單',
    entries: [
      ['狀態列', '游標所在的刷卡交易列在哪一期帳單'],
      [
        ':pay',
        '新增一筆卡費繳款：金額是最近一期帳單還沒繳的部分，日期今天；在信用卡明細從自動扣繳帳戶轉入，在銀行明細 :pay 台新（只有一張卡時直接 :pay）；類別欄會顯示「繳卡費」',
      ],
      [
        ':defer',
        '把最近一期帳單的交易移到下一期（銀行晚入帳時）；再按一次放回（V 選取可以一次多筆）',
      ],
      [
        ':installment 12',
        '分期：這筆改成第一期（餘數放這期），其餘建成每月的排程；期初餘額之前的期數當作繳過，之後已經過的會補記',
      ],
      [
        '自動扣繳',
        '在帳單設定選扣繳帳戶；結帳後截止日的繳款以預定列出現，到期自動記下還沒繳的；同一個額度群組、從同一個帳戶、同一天扣的卡合成一筆',
      ],
    ],
  },
  {
    title: '拆分視窗',
    entries: [
      ['o O', '新增一行（帶入還沒分的金額）'],
      ['dd', '刪除這一行'],
      ['q Esc', '完成，回到明細'],
    ],
  },
  {
    title: '側欄',
    entries: [
      ['j k', '下一個、上一個帳戶'],
      ['gg G', '第一個、最後一個'],
      ['Enter', '打開'],
    ],
  },
]

/** The budget page (M6). */
export const budgetKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個類別（方向鍵也可以）'],
      ['h l', '名稱欄、各月的分配欄之間移動（0 到名稱欄，$ 到最後一個月）'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['5j', '數字加移動：往下 5 個'],
      ['gt gT', '往後、往前一個月'],
      [
        'gx',
        '看游標那個月這個類別（含子類別）或標籤的交易：打開預算內帳戶的明細並篩選（Ctrl-o 回來）；點花費的金額也可以',
      ],
    ],
  },
  {
    title: '分配和改名',
    entries: [
      ['i a Enter', '在分配欄：修改本月分配；在名稱欄：改名；在設定上：修改'],
      ['c s', '清空再輸入'],
      ['u Ctrl-r', '復原、重做（類別的修改也算）'],
    ],
  },
  {
    title: '類別',
    entries: [
      ['o O', '在下面、上面新增同一層的類別'],
      ['A', '新增子類別（最多三層）'],
      ['J K', '和下面、上面的類別交換位置'],
      ['>> <<', '放進上面那個類別底下、移出一層；3>> 三行'],
    ],
  },
  {
    title: '設定和標籤',
    entries: [
      [
        'za zo zc',
        '展開、收起類別的設定（標籤、每月基本額、子類別共用預算、封存）；zo 展開並停在第一個；j k 上下、h l 在同一行的兩個設定之間移動，i 修改或切換',
      ],
      [
        '標籤',
        '支出類別可以有好幾個標籤（例如「車」），上層的標籤也算在子類別；只是用來加總，記帳不用選',
      ],
      [
        '選標籤時',
        '打字找已經用過的標籤，Enter 加入，清單沒有的會新增；Backspace 拿掉最後一個；Tab 或 Esc 完成',
      ],
      [
        '標籤區',
        '收入下面每個標籤一行：花費是有這個標籤的類別的花費，分配和餘額只算各自有預算的；標籤會重疊，不加總',
      ],
    ],
  },
  {
    title: '複製、刪除、貼上',
    entries: [
      ['yy', '複製這一行：類別連同子類別，和游標那個月的分配；3yy 三行'],
      [
        'dd',
        '分配欄：清除分配；名稱欄：刪除類別（連同子類別，有交易或預算的留著）',
      ],
      [
        'p P',
        '分配欄：金額從游標往下貼到各個預算；名稱欄：類別連同分配貼在下面、上面',
      ],
      ['dd 再 p', '分配：把錢搬到別的預算；類別：把類別搬到游標的位置'],
    ],
  },
  {
    title: '選取多行',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['o', '跳到選取的另一端'],
      ['y d p', '複製、刪除、貼上選取的行'],
      ['c', '分配欄：選取的預算都改成同一個金額'],
      ['> <', '選取的類別放進上面的類別、移出一層'],
      [':', ':archive、:share、:labels 作用在選取的類別'],
      ['gv', '選回上一次的範圍'],
      ['Esc', '取消選取'],
    ],
  },
  {
    title: '輸入中',
    entries: [
      ['Enter Esc', '完成'],
      ['Enter', '新增類別時：完成，接著新增下一個'],
      ['Tab Shift-Tab', '完成，到下一個、上一個預算'],
      ['Ctrl-c', '放棄這次輸入'],
      ['120*3', '可以打算式'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存所有變更（分配、類別、基本額）；Ctrl-s 也可以'],
      [':e!', '放棄所有未儲存的變更'],
      [':fund 3000', '從資金池再撥 3000 給這個預算；負數是退回'],
      [':copylast', '本月還沒分配、也沒有目標的預算，照上個月的金額分配'],
      [
        ':fill',
        '有目標的預算照目標分配（V 選取時只改選取的）；目標 ＝ 基本額 ＋ 涵蓋的排程 ＋ 儲蓄目標。先填基本額和排程，再照目標頁的優先序填儲蓄目標，資金池用完就停',
      ],
      [':fill!', '不管資金池夠不夠，全部照目標分配'],
      [':base 1000', '這個預算每個月的基本額；:base 0 移除，:base 看目前的'],
      [
        ':labels 車 稅',
        '這個類別（或選取的類別）的標籤改成這幾個；:labels 清除標籤',
      ],
      [
        '●',
        '分配和目標不同（金色是還不夠）；游標停在上面，狀態列列出目標的組成',
      ],
      [
        '鎖',
        '餘額裡有為排程和目標保留的錢；狀態列顯示可動用（紅色是不夠付已保留的）',
      ],
      [':move 500 飲食', '從這個預算移 500 到「飲食」（這個月）'],
      [':cover 飲食', '用「飲食」的錢補這個預算的超支；:cover 從資金池補'],
      [':share', '切換子類別共用上層的預算，或各自有預算'],
      [':archive', '封存、取消封存這個類別'],
      [':archived', '顯示、隱藏已封存的類別'],
      [':months 3', '一次顯示 1 到 3 個月'],
      [':12', '跳到第 12 行'],
    ],
  },
  {
    title: '側欄',
    entries: [
      ['j k', '下一個、上一個帳戶'],
      ['gg G', '第一個、最後一個'],
      ['Enter', '打開'],
    ],
  },
]

/** The schedules page (ADR-084). */
export const scheduleKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個排程（方向鍵也可以）'],
      ['h l', '左右一欄（0 到最左，$ 到最右）'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      [
        'gx',
        '打開這個排程的帳戶明細；信用卡自動扣款、貸款還款打開那張卡、那筆貸款',
      ],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        '唯讀',
        '有鎖頭的是信用卡自動扣款、貸款還款和分期：自動扣款和貸款在卡片或貸款的設定裡改，分期在那筆刷卡交易的「分期」改（gx 打開帳戶）',
      ],
      ['i a Enter', '修改這一格'],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增排程'],
      ['dd', '刪除（標記，:w 才刪；已入帳的交易會保留）；3dd 三個'],
      ['yy p P', '複製、貼在下面、上面'],
      ['u Ctrl-r', '復原、重做'],
      ['.', '重複上一個 dd 或 p'],
    ],
  },
  {
    title: '選取多個',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['y d', '複製、刪除選取的排程'],
      ['c', '選取的排程這一欄都改成同一個值'],
      [':', ':pause、:resume 作用在選取的排程'],
      ['gv', '選回上一次的範圍'],
    ],
  },
  {
    title: '週期的設定行',
    entries: [
      ['za zo zc', '展開、收合排程底下週期的設定行（點週期欄的箭頭也可以）'],
      ['i Enter', '在週期欄：展開並修改第一行（新的排程直接打開）'],
      ['j k', '在設定行之間移動，和一般的列一樣'],
      ['i a', '修改這一行：選項從清單選（Ctrl-n Ctrl-p），數字和日期直接打'],
      ['一、三、五', '星期幾直接打，或從清單選週一到週五、週末'],
      ['Tab Shift-Tab', '存好這一行，改下一行、上一行'],
      ['Enter Esc', '存好這一行，週期欄顯示成「每月 5 日」這種說法'],
      ['Ctrl-c', '放棄這一行'],
    ],
  },
  {
    title: '輸入中',
    entries: [
      ['Enter Esc', '完成這一格'],
      ['Tab Shift-Tab', '完成，到下一格、上一格'],
      ['Ctrl-n Ctrl-p', '選建議'],
      [
        '預估',
        '在預估欄按 i、Enter 或雙擊打勾：金額是預估的，入帳後要確認（V 選取可以一次多個）',
      ],
      ['Ctrl-c', '放棄這次輸入'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存；已經到期的會馬上入帳'],
      [':skip', '略過這個排程的下一期'],
      [':unskip 12/5', '恢復略過的一期（不寫日期就是最後略過的）'],
      [':pause :resume', '暫停、恢復排程'],
      [':e!', '放棄所有未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** The goals page (ADR-094); the line order is the priority. */
export const goalKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個目標（方向鍵也可以）'],
      ['h l', '左右一欄（0 到最左，$ 到最右）'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
    ],
  },
  {
    title: '修改',
    entries: [
      ['i a Enter', '修改這一格（已存、本月、預計完成、狀態是算出來的）'],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增目標'],
      ['dd', '刪除（移到最下面標記，:w 才刪；再 dd 取消）；3dd 三個'],
      ['dd p', '貼到別處：調整優先序（ddp 往下一個，ddkP 往上一個）'],
      ['yy p P', '複製成新的目標、貼在下面、上面'],
      ['u Ctrl-r', '復原、重做'],
      ['.', '重複上一個 dd 或 p'],
      ['gx', '打開這個目標的連結'],
    ],
  },
  {
    title: '選取多個',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['y d', '複製、刪除選取的目標'],
      ['c', '選取的目標這一欄都改成同一個值'],
      [':', ':done、:archive、:wait 作用在選取的目標'],
      ['gv', '選回上一次的範圍'],
    ],
  },
  {
    title: '類型',
    entries: [
      ['目標金額', '存到一個金額；填「每月」就每月最多存那麼多，不填只看進度'],
      ['期限前存到', '期限前存到金額：每月要的是還差的錢除以剩下的月數'],
      ['維持水位', '目標填幾個月：維持那麼多個月的平均支出（備用金）'],
      ['每月固定', '每月存固定金額，沒有終點'],
    ],
  },
  {
    title: '輸入中',
    entries: [
      ['Enter Esc', '完成這一格'],
      ['Tab Shift-Tab', '完成，到下一格、上一格'],
      ['Ctrl-n Ctrl-p', '選建議'],
      ['+30', '日期欄：今天起第幾天'],
      ['Ctrl-c', '放棄這次輸入'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':done :undone', '標記達成（買了或不再需要）：不再分到預算的錢；取消'],
      [':archive :unarchive', '封存、取消封存'],
      [':wait 30', '考慮 30 天：存滿了也先顯示冷靜中；:wait 0 取消'],
      [':open', '打開連結'],
      [':e!', '放棄所有未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** The 分帳 page: groups and friends (ADR-116). */
export const splittingKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一列、上一列（群組在上，朋友在下）'],
      ['h l', '左右一欄'],
      ['gg G', '第一列、最後一列'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['gx', '打開這位朋友或這個群組的分帳'],
      ['za zo zc', '展開、收合群組的成員（每位成員一列）'],
      ['zR zM', '展開、收合所有群組'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      ['i a Enter', '名稱直接改；成員一位一位加；新的一列可以把類型改成群組'],
      [
        '成員列的類型 i',
        '成員或朋友：改成朋友就能直接分帳（還是同一個人），改回成員就只留在群組',
      ],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增（跟游標這一列同類型；在成員列上是新增成員）'],
      ['x', '封存或取消封存群組（封存前要先結清）'],
      [
        '設定為 i',
        '還沒有帳號的朋友其實是誰：輸入 @帳號，或選你的另一位朋友合成一位；:w 後分帳移過去（不能復原），清空取消',
      ],
      [
        'dd',
        '刪除沒有分帳的朋友或群組（:w 才刪；再 dd 取消）；還在群組裡的朋友會留在群組',
      ],
      ['V d', '選取幾列一起刪除'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '成員（在群組的成員欄按 i）',
    entries: [
      [
        '打字',
        '找朋友或群組裡的人；沒有這個名字就會出現「新增成員」（只在群組裡，不是朋友）',
      ],
      ['Ctrl-n Ctrl-p ↑↓', '在清單裡上下選'],
      ['Enter', '加入選到的朋友（什麼都沒打時就是完成）'],
      ['Backspace', '沒打字時拿掉最後一位（有分帳的成員不能拿掉）'],
      ['Tab Esc', '完成；剛新增的空白行會留著（:w 時沒填的不會存）'],
      ['Ctrl-c', '放棄這次的修改；剛新增的空白行就不新增了'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':open', '打開分帳（同 gx）'],
      [':archive :unarchive', '封存、取消封存群組'],
      [
        ':invite',
        '給還沒帳號的朋友一條邀請連結，用它註冊就是這位朋友（:w 後產生並複製；已有連結時複製）',
      ],
      [':uninvite', '作廢邀請連結'],
      [':accept', '接受收到的朋友邀請（dd 拒絕；自己發的 dd 收回）'],
      [
        ':share',
        '產生唯讀的分享連結，拿到的人看得到這個群組或朋友的分帳（:w 後產生並複製；已有時複製）',
      ],
      [':unshare', '停止分享'],
      [':e!', '放棄所有未儲存的變更'],
    ],
  },
]

/** The shared expenses with a friend or in a group (M12, M13). */
export const friendKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一筆、上一筆（方向鍵也可以）'],
      ['h l', '左右一欄（0 到最左，$ 到最右）'],
      ['gg G', '第一筆、最後一筆'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'i a Enter',
        '修改這一格；誰付・怎麼分從清單選，打字篩選（我的份、還欠是算出來的）',
      ],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增一筆（帳戶和類別跟著游標這一筆）'],
      [
        'dd',
        '刪除（:w 才刪；再 dd 取消，p 放回游標這裡，不會多一筆）；3dd 三筆',
      ],
      ['yy p P', '複製成新的一筆、貼在下面、上面'],
      ['u Ctrl-r', '復原、重做'],
      ['.', '重複上一個 dd 或 p'],
    ],
  },
  {
    title: '選取多筆',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['y d', '複製、刪除選取的分帳'],
      ['c', '選取的分帳這一欄都改成同一個值'],
      [
        '成員列上 V',
        '選取成員列（可跨好幾筆展開的分帳），c 把這一欄（帳戶、日期、還欠、金額、誰付・怎麼分）一起改；平分的輸入「分」或「不分」',
      ],
      ['gv', '選回上一次的範圍'],
    ],
  },
  {
    title: '每個人的分攤（這一筆底下的成員列）',
    entries: [
      [
        'za zo zc',
        '展開、收合這一筆底下每個人的那一列（或按收付款對象前的箭頭）',
      ],
      [
        'j k',
        '走進成員列（群組最後一列是合計：對得上顯示總和，- 是還差、+ 是多了）',
      ],
      [
        '≠ 金額 i',
        '金額和每個人填的對不上時：清單裡有總和，Ctrl-n 選了按 Enter（或 :sum）',
      ],
      [
        '誰付・怎麼分欄 i',
        '平分：切換分不分；指定金額、比例、份數：輸入他的份',
      ],
      [
        '金額欄 i',
        '這個人付了多少（多人付，或指定金額、比例、份數時）；付了全額的就是付款人',
      ],
      [
        '還欠欄 i',
        '這個人這一筆已還多少：先帶入他欠的，Enter 就加入一筆還款（日期今天）；清空就移除',
      ],
      ['帳戶欄 i、日期欄 i', '那筆還款進出我的哪個帳戶、哪一天還的'],
      [
        '誰付・怎麼分',
        '例如 我付・平分、小明付・全算我、指定金額、比例、份數、小明還我；指定金額、比例、份數沿用原本誰付，要逐人填時自動展開',
      ],
      [
        '指定金額（群組）',
        '金額空著就是每個人的份加起來；有填金額時 :w 會檢查，對不上用 :sum',
      ],
    ],
  },
  {
    title: '輸入中',
    entries: [
      ['Enter Esc', '完成這一格；剛新增的空白分帳會留著，可以先改日期'],
      ['Tab Shift-Tab', '完成，到下一格、上一格'],
      ['Ctrl-n Ctrl-p', '選建議'],
      ['t -1 11/5', '日期欄：今天、昨天、11 月 5 日'],
      ['Ctrl-c', '放棄這次輸入；剛新增的空白分帳就不新增了'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [
        ':settle',
        '新增還款把帳結清：和朋友是一筆目前的往來餘額；群組是建議的誰還誰',
      ],
      [':sum', '把這一筆的金額改成每個人填的總和（群組的指定金額、多人付）'],
      [':e!', '放棄所有未儲存的變更'],
      [':q', '回到分帳列表'],
    ],
  },
]

/** The accounts page (ADR-108). */
export const accountKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個帳戶（方向鍵也可以）'],
      ['h l', '左右一欄'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['gx', '打開這個帳戶的明細'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'i a Enter',
        '直接在格子裡改：名稱、新帳戶的類型（從清單選）和餘額（欠款打欠多少）；新帳戶的預算欄是勾選，按一下切換；帳單欄展開信用卡的帳單設定',
      ],
      ['o O', '在下面、上面新增帳戶；Tab 從名稱到類型、餘額'],
      ['x', '關閉或重新開啟（餘額要是 0 才能關閉）'],
      [
        'za',
        '展開或收起貸款條件、信用卡的帳單設定、新帳戶的餘額日期（新信用卡還有本期帳單和未出帳金額；箭頭也可以），zo 展開並移到第一條；它們也是一列一列，j k 移動、i 修改',
      ],
      ['o dd', '在貸款條件上：加一段利率調整、刪掉這段利率調整'],
      [
        '額度群組',
        '帳單設定裡：同一家銀行的卡共用一個信用額度；從清單選一組，或打新的名字再選「新增群組」「改名」；信用額度和名字改了整組一起變',
      ],
      ['dd', '刪除沒有交易的帳戶（:w 才刪；再 dd 取消）'],
      [
        'Alt-j Alt-k',
        '調整順序：往下、往上搬一個（3 Alt-j 搬三個；V 選取幾個一起搬）；共用額度的卡排在一起，搬出群組就整組一起走',
      ],
      ['dd p', '也可以剪下再貼到別處調整順序（ddp 往下一個，ddkP 往上一個）'],
      ['yy p', '複製設定成新帳戶'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '編輯格子',
    entries: [
      ['Tab', '下一格'],
      ['Ctrl-n Ctrl-p', '在清單裡選下一個、上一個'],
      ['金額、日期', '金額可以寫算式（1200*3）；日期可以寫 11/5、t、-1'],
      ['Enter Esc', '套用'],
      ['Ctrl-c', '放棄'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':close :reopen', '關閉、重新開啟（選取時作用在選取的帳戶）'],
      [':m 3', '搬到第 3 個；:m 0 最上面、:m $ 最下面（選取時搬選取的帳戶）'],
      [':loan', '展開貸款條件並移到第一條（同 zo）'],
      [':open', '打開帳戶明細'],
      [':e!', '放棄所有未儲存的變更'],
    ],
  },
]

/** The users page (ADR-131, ADR-132). */
export const userKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一列、上一列（使用者在上，連結在下）'],
      ['h l', '左右一欄'],
      ['gg G', '第一列、最後一列'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'i a Enter',
        '改角色（從清單選）；自己的帳號、顯示名稱；新的邀請連結填備註',
      ],
      [
        'za',
        '自己那一列底下：展開或收起「密碼」「第三方帳號」（zo 兩個都展開）',
      ],
      ['x', '停用或啟用使用者（停用的會被登出、不能登入；不能停用自己）'],
      ['o O', '新增一條邀請連結（:w 儲存後複製）'],
      ['dd', '作廢連結（:w 才作廢；再 dd 取消）'],
      ['yy', '複製連結（滑鼠點「複製連結」也可以）；連結用過一次就失效'],
      ['V x d', '選取幾列一起停用、作廢'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '密碼和第三方帳號（自己那一列底下）',
    entries: [
      ['i', '輸入密碼（不會顯示、不存草稿）；Tab 到下一格'],
      ['dd', '清掉輸入的密碼；在已連結的帳號上：標記解除（:w 才解除）'],
      ['i Enter', '在還沒連結的帳號上：前往連結（要先 :w 或 :e!）'],
    ],
  },
  {
    title: '指令',
    entries: [
      [
        ':w',
        '儲存（帳號名稱、密碼、解除連結、使用者和連結）；新的連結第一條自動複製',
      ],
      [':invite 備註', '新增一條邀請連結'],
      [':reset', '新增一條重設游標所在使用者密碼的連結'],
      [
        ':set invite / :set noinvite',
        '讓一般使用者也能（或不能）產生邀請連結（管理員；:w 儲存）',
      ],
      [
        ':approve email 備註',
        '預先核准一個 email：用信任 email 的第三方帳號以它登入就會建立帳號（管理員；dd 刪除）',
      ],
      [':e!', '放棄所有未儲存的變更'],
    ],
  },
]

/** The identity providers page (ADR-126). */
export const providerKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一列、上一列；展開的設定也是一列一列'],
      ['h l', '左右一欄（0 到最左，$ 到最右）'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'o O',
        '在下面、上面新增：先選範本（Google、GitHub、Discord、自架的 OIDC）',
      ],
      ['i a Enter', '修改這一格；類型、圖示從清單選（打字找）'],
      ['c s', '清空再輸入'],
      [
        'za',
        '展開或收起 Client ID、Client Secret、網址、Scopes、備註（箭頭也可以），zo 展開並移到第一條',
      ],
      ['x', '啟用或停用（停用的不出現在登入頁）'],
      ['dd', '刪除（:w 才刪，已連結的帳號也一起解除；再 dd 取消）'],
      ['Alt-j Alt-k', '調整登入按鈕的順序（V 選取幾個一起搬）'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: 'Scopes（在 Scopes 那一條按 i）',
    entries: [
      ['打字', '找常用的 scope；清單沒有的也可以直接加'],
      ['Ctrl-n Ctrl-p ↑↓', '在清單裡上下選'],
      ['Enter', '加入選到的（什麼都沒打時就是完成）'],
      ['Backspace', '沒打字時拿掉最後一個（OIDC 的 openid 不能拿掉）'],
      ['Tab Esc', '完成'],
      ['Ctrl-c', '放棄這次的修改'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':m 3', '搬到第 3 個；:m 0 最上面、:m $ 最下面'],
      [':e!', '放棄所有未儲存的變更'],
    ],
  },
]

// ---------- standard mode (ADR-155): the clicks and ordinary keys, the
// same on every grid, and what each page adds

/** The mouse in Vim mode, the same on every grid (ADR-254). */
const vimMouse: KeyGroup = {
  title: '滑鼠',
  entries: [
    ['點一下', '游標移到那一格；正在編輯的格子先收好'],
    ['雙擊', '編輯那一格，游標在點的位置（不能編輯的列則是打開它）'],
    ['點打勾欄', '直接打勾或取消'],
    ['拖曳', '選取經過的列（同 V），拖到邊緣會繼續捲動'],
    ['Shift-點', '從游標選取到這一列'],
    ['右鍵', '這一列（或選取的列）能做的事'],
    ['點下方的按鍵', '等於按那個鍵；有未儲存的變更時，右下角可以復原和儲存'],
  ],
}
/** On a page that only shows. */
const vimMouseReading: KeyGroup = {
  title: '滑鼠',
  entries: [
    ['點一下', '游標移到那一格'],
    ['雙擊', '打開那一格'],
    ['右鍵', '這一列能做的事'],
    ['點下方的按鍵', '等於按那個鍵'],
  ],
}

/** Standard mode's clicks and keys, the same on every grid. */
const standardBasics: Array<KeyGroup> = [
  {
    title: '滑鼠',
    entries: [
      ['點一下格子', '直接編輯，游標在點的位置'],
      ['點清單的選項', '選它，馬上存'],
      ['點最左邊', '勾選這一列'],
      ['Shift-點', '勾選從上次勾的到這一列'],
      ['Ctrl-點', '加勾或取消這一列'],
      ['右鍵', '這一列（或勾選的列）能做的事'],
      ['點旁邊空白處', '存好正在編輯的格子'],
    ],
  },
  {
    title: '移動',
    entries: [
      ['↑ ↓ ← →', '移動格子'],
      ['Shift-↑ / Shift-↓', '一邊移動一邊勾選'],
      ['Tab / Shift-Tab', '下一格 / 上一格'],
      ['Home / End', '這一列的第一格 / 最後一格'],
      ['Ctrl-Home / Ctrl-End', '第一列 / 最後一列'],
      ['PageUp / PageDown', '捲一頁'],
    ],
  },
  {
    title: '編輯',
    entries: [
      ['直接打字', '從游標所在的格子開始編輯'],
      ['Enter / F2', '編輯這一格'],
      ['編輯中 Enter', '存這一格，到下一列'],
      ['編輯中 Tab', '存這一格，到下一格'],
      ['編輯中 ↑ ↓', '在清單裡選；沒有清單就存好到上一列 / 下一列'],
      ['編輯中 Esc', '放棄這一格改的'],
      ['空白鍵', '勾選或取消這一列'],
      ['Esc', '取消所有勾選'],
    ],
  },
  {
    title: '其他',
    entries: [
      ['Ctrl-Z / Ctrl-Y', '復原 / 重做（存了也可以）'],
      ['Ctrl-C / Ctrl-V', '複製 / 貼上勾選的列，可以和 Excel 互貼'],
      ['Ctrl-A', '全部勾選'],
      ['Ctrl-S', '馬上儲存（平常改完一格就會自動儲存）'],
      [':', '打開指令列，指令列在下面「指令」'],
    ],
  },
]

/** Standard mode on a page that only shows (the reports): nothing to edit or tick. */
const readingBasics: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['↑ ↓ ← →', '移動格子'],
      ['Tab / Shift-Tab', '下一格 / 上一格'],
      ['Home / End', '這一列的第一格 / 最後一格'],
      ['Ctrl-Home / Ctrl-End', '第一列 / 最後一列'],
      ['PageUp / PageDown', '捲一頁'],
      [':', '打開指令列，指令列在下面「指令」'],
    ],
  },
]

/** What the register adds in standard mode. */
export const registerStandard: Array<Entry> = [
  ['右鍵 → 新增卡費繳款', '金額帶入最近一期帳單還沒繳的部分，可以再改'],
  [
    '點 ▸',
    '在交易底下展開帳戶和分期：點帳戶換帳戶（存檔後移過去），點期數或年利率直接修改',
  ],
  ['Delete', '刪除勾選的交易（或游標那一筆）'],
  ['Ctrl-D', '複製成新交易'],
  ['Alt-↑ Alt-↓', '同一天的交易調整順序（勾選幾筆一起搬）'],
  ['點「核對」欄', '核對或取消核對'],
]

/** What the budget page adds in standard mode. */
export const budgetStandard: Array<Entry> = [
  ['點分配', '改游標那個月的分配'],
  ['點花費', '看那個月這個類別（或標籤、整個支出或收入）的交易'],
  ['點類別名稱', '改名'],
  [
    '點 ▸',
    '展開類別的設定：標籤、每月基本額、子類別共用預算、封存；點值就能改',
  ],
  [
    'Delete',
    '清除勾選的預算（或游標那一行）這個月的分配；在標籤或基本額上：清除它',
  ],
  ['Ctrl-V', '依類別名稱貼到游標所在的月份'],
  ['右鍵', '新增、移動、共用預算、封存、刪除類別'],
]

/** What the schedules page adds in standard mode. */
export const scheduleStandard: Array<Entry> = [
  ['Delete', '刪除勾選的排程（已入帳的交易會保留）'],
  ['Ctrl-D', '複製成新排程（從下一期開始）'],
  ['點「週期」', '展開或收合週期的設定行；點設定的值就能改'],
  ['點「預估」', '切換是不是預估金額'],
  ['右鍵', '暫停、略過下一期、打開帳戶'],
]

/** What the goals page adds in standard mode. */
export const goalStandard: Array<Entry> = [
  ['Delete', '刪除勾選的目標'],
  ['Ctrl-D', '複製成新目標'],
  ['Alt-↑ / Alt-↓', '調整優先序（上面的優先）'],
  ['右鍵', '標記達成、封存、冷靜期、打開連結'],
]

/** The MCP page (ADR-190): tokens and connections. */
export const connectorKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個'],
      ['h l', '左右一欄'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['V', '選取幾個（x、d 一起改）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'o O',
        '新增一個權杖：填名稱，:w 後產生，Claude Code 的連線指令自動複製（權杖只顯示這一次）',
      ],
      ['i c Enter', '改名稱；在「可以記帳」上按 Enter 是切換'],
      ['x', '允許記帳或改成只能讀取（新的權杖預設可以記帳）'],
      [
        'dd',
        '撤銷（:w 才撤銷；再 dd 取消）；從 claude.ai 來的連線也是這樣撤銷',
      ],
      ['yy', '在剛建立的權杖上：再複製一次 Claude Code 的連線指令'],
      ['u Ctrl-r', '復原、重做（撤銷後的權杖不能復原）'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':write / :readonly', '允許記帳、改成只能讀取（游標那一個或選取的）'],
      [':e!', '放棄未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** What the MCP page adds in standard mode. */
export const connectorStandard: Array<Entry> = [
  ['點名稱', '改名稱'],
  ['點「可以記帳」', '切換成只能讀取，再點一次允許記帳'],
  ['Delete', '撤銷勾選的權杖或連線'],
  ['右鍵', '新增權杖、複製連線指令'],
]

/** 設定 → 手機通知 (ADR-241): the phones' tokens. */
export const phoneTokenKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個'],
      ['h l', '左右一欄'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['V', '選取幾個（d 一起撤銷）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'o O',
        '新增一個權杖：填手機的名稱，:w 後產生，標頭的值自動複製（只顯示這一次）',
      ],
      ['i c Enter', '改名稱'],
      ['dd', '撤銷（:w 才撤銷；再 dd 取消）'],
      ['yy', '在剛建立的權杖上：再複製一次標頭的值'],
      ['u Ctrl-r', '復原、重做（撤銷後的權杖不能復原）'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':e!', '放棄未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** What 設定 → 手機通知 adds in standard mode. */
export const phoneTokenStandard: Array<Entry> = [
  ['點名稱', '改名稱'],
  ['Delete', '撤銷勾選的權杖'],
  ['右鍵', '新增權杖、複製標頭的值'],
]

/** The 手機通知 page (ADR-243): what the phone sent. */
export const notificationKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一則、上一則；游標那則的全文在清單下方'],
      ['gg G', '最新的、最早的'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['V', '選取幾則（d 一起刪除；o 到另一端）'],
      [
        '/',
        '篩選：App、標題、內容或記成的對象；is:todo 待記帳、is:done 已記帳、is:deleted 已刪除的（平常不顯示），date:today',
      ],
    ],
  },
  {
    title: '記帳',
    entries: [
      [
        'dd x',
        '刪除（不用記帳的），再按一次恢復；:w 後不再顯示，90 天內用 is:deleted 找得回來',
      ],
      ['gx Enter', '開啟記成的那筆交易'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':delete', '刪除或恢復（游標那則或選取的）'],
      [':unlink', '取消記帳：變回待記帳，交易留著（游標那則或選取的）'],
      [':e', '重新讀取（開著時每分鐘自己讀一次）'],
      [':e!', '放棄未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** What the 手機通知 page adds in standard mode. */
export const notificationStandard: Array<Entry> = [
  ['Delete', '刪除勾選的；已刪除的（is:deleted）則是恢復'],
  ['Enter', '開啟記成的那筆交易（雙擊也可以）'],
  ['點一則', '全文在清單下方，文字可以選取'],
  ['Ctrl-F', '篩選'],
  ['右鍵', '刪除、取消記帳、開啟交易'],
]

/** The 發票 page (ADR-212). */
export const invoiceKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一張、上一張；游標那張的品項和記錄在清單下方'],
      ['h l', '左右一欄'],
      ['gg G', '第一張、最後一張'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['[ ]', '上一期、下一期（兩個月一期）'],
      ['V', '選取幾張（A、x、d 一起改）'],
      [
        '/',
        '篩選：品牌、公司、品項或號碼；is:todo 待處理、is:done 已記錄、is:ignored 已忽略，cat: acct: amt: date:',
      ],
    ],
  },
  {
    title: '記錄',
    entries: [
      [
        'A',
        '採用建議：有相符交易就記到那筆（幾張合計相符的一起），沒有就用帳戶、類別新增交易',
      ],
      [
        'Enter i',
        '在「交易」上：從候選交易、新增交易、不記錄裡選；前後三天內金額不同的交易排在最後（用了折價券、服務費另開發票時手動選）',
      ],
      [
        'Enter i c',
        '在「品牌」上：打店家的品牌（果果迪），這家公司以後的發票都用它當收付款對象',
      ],
      ['c', '在帳戶、類別上：重打，這張發票就改成新增交易'],
      [
        'Enter i c',
        '在「帳戶」上，交易是「待確認付款」的分帳（別人記、你付的）：打實際付款的帳戶，:w 時一起確認；清空就維持待確認',
      ],
      [
        'Enter i c',
        '在「分帳」上：選朋友或群組，改成新增分帳（你從帳戶付、平分，類別是你那一份的）；清空就是你自己的交易',
      ],
      [
        'Enter',
        '在「品項→備註」上：切換是否用品項取代交易的備註（新交易、沒有備註的交易預設勾選）',
      ],
      ['x', '不記錄（忽略），再按一次恢復'],
      ['dd', '拿回選擇；已記錄的會在 :w 時從交易拿掉號碼（交易留著）'],
      ['gx', '開啟交易所在帳戶的明細，篩選到那筆'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':accept :ignore', '採用建議、不記錄（游標那張或選取的）'],
      [':items', '品項寫進備註（游標那張或選取的；再一次取消）'],
      [
        ':period 11510',
        '到某一期（也可以打 2026-09）；只打 :period 回到這一期',
      ],
      [
        ':carrier 玉山卡',
        '這張發票的載具從那個帳戶付款（悠遊卡、會員卡）；只打 :carrier 表示不是付款方式',
      ],
      [':sync', '立刻向發票存摺取這一期的發票（開啟太久沒取的一期時會自己取）'],
      [':carriers', '載具清單：每個載具從哪個帳戶付款'],
      [':e!', '放棄未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

export const carrierKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一個、上一個載具'],
      ['h l', '左右一欄'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['V', '選取幾個（d 一起清除）'],
    ],
  },
  {
    title: '編輯',
    entries: [
      [
        'Enter i c',
        '在「付款帳戶」上：選這個載具從哪個帳戶付款（悠遊卡、會員卡）；以後它的發票猜這個帳戶',
      ],
      ['dd', '清除付款帳戶：不是付款方式（手機條碼通常是）'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存'],
      [':invoices', '回到發票'],
      [':e!', '放棄未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** The 收付款對象 page (ADR-225). */
export const payeeKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一行、上一行（方向鍵也可以）'],
      ['h l', '左右一欄（0 到最左，$ 到最右）'],
      ['gg G', '第一個、最後一個'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['/', '篩選：名稱、發票公司或統編，payee: 名稱，cat: 上次的分類'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'i a Enter',
        '在「名稱」改名；在「類型」選使用者或店家（自動：照自動判斷，灰色的是猜的）；在「合併到」打要併入的名稱',
      ],
      ['c s', '清空再輸入（清空「合併到」就不合併）'],
      [
        'dd',
        '刪除沒有交易的對象（:w 才刪；再 dd 取消）；在發票公司那一行：這家公司的發票不再猜這個名稱',
      ],
      ['za zo zc', '展開、收合發票公司（zR 全部展開，zM 全部收合）'],
      ['u Ctrl-r', '復原、重做'],
      ['gx', '看這個對象的交易（所有帳戶）'],
    ],
  },
  {
    title: '選取多個',
    entries: [
      ['V', '開始選取（Shift-點擊也可以）'],
      ['d', '刪除選取的對象'],
      ['c', '在「類型」或「合併到」：選取的都改成同一個'],
      [':', ':merge 作用在選取的對象'],
    ],
  },
  {
    title: '輸入中',
    entries: [
      ['Enter Esc', '完成這一格'],
      ['Tab Shift-Tab', '完成，到下一格、上一格'],
      ['Ctrl-n Ctrl-p', '選建議'],
      ['Ctrl-c', '放棄這次輸入'],
    ],
  },
  {
    title: '指令',
    entries: [
      [':w', '儲存：改名、合併、刪除一起存'],
      [
        ':merge :merge 全聯',
        '選取的對象合併成一個：留下交易最多的那個，或留下指定的名稱',
      ],
      [':e!', '放棄所有未儲存的變更'],
      [':q', '離開'],
    ],
  },
]

/** What the 收付款對象 page adds in standard mode. */
export const payeeStandard: Array<Entry> = [
  ['點「名稱」', '改名'],
  ['點「類型」', '選使用者或店家；灰色的是自動猜的'],
  ['點「合併到」', '選要併入的名稱：交易、排程和發票公司都移過去'],
  ['點左邊的箭頭', '展開這個名稱學到的發票公司'],
  ['Delete', '刪除勾選的對象（沒有交易的才能刪），或讓勾選的發票公司不再對應'],
  ['右鍵', '合併勾選的、看交易、展開發票公司'],
]

/** The 報表 page (ADR-238). */
export const reportKeys: Array<KeyGroup> = [
  {
    title: '移動',
    entries: [
      ['j k', '下一行、上一行（方向鍵也可以）；上面的圖畫游標所在的那一行'],
      ['h l', '前一期、後一期（0 到名稱，$ 到最右邊）'],
      ['gg G', '第一行、最後一行'],
      ['Ctrl-d Ctrl-u', '往下、往上半頁（Ctrl-f Ctrl-b 一頁）'],
      ['Ctrl-e Ctrl-y', '畫面往下、往上捲一行，游標留在畫面裡'],
      ['gt gT', '下一個、上一個報表'],
    ],
  },
  {
    title: '看細節',
    entries: [
      [
        'gx Enter',
        '看這個數字的交易：這一行、這一期，並保留篩選（Ctrl-o 回來）；在名稱、平均、合計欄是整段期間',
      ],
      [
        'za zo zc',
        '展開、收合子類別或整個區塊；在子類別上 zc 收合上一層（zR 全部展開，zM 只留最上層）',
      ],
      [
        '/',
        '篩選，和帳戶明細一樣：cat: label: acct: payee: amt: 和文字；date: 是報表的期間',
      ],
    ],
  },
  {
    title: '指令',
    entries: [
      [':activity', '收支'],
      [':networth', '淨值：每一期結束時所有帳戶的餘額'],
      [':budget', '預算與實際：分配了多少、花了多少'],
      [':month :quarter :year', '一欄是一個月、一季、一年'],
      [
        ':by category :by label :by payee :by account',
        '收支的一行是一個類別、標籤、收付款對象或帳戶',
      ],
      [':filter cat:飲食 date:thisyear', '篩選；不寫就跳到篩選列'],
      [':nofilter', '取消篩選，期間留著'],
      [':q', '離開'],
    ],
  },
]

/** What the 報表 page adds in standard mode. */
export const reportStandard: Array<Entry> = [
  ['點一格', '上面的圖換成那一行，左上角是那一期的數字'],
  ['連點兩下、Enter', '看那個數字的交易'],
  ['點左邊的箭頭、空白鍵', '展開或收合子類別'],
  ['右鍵', '看交易、展開、收合'],
  ['Ctrl-F', '篩選；date: 是報表的期間'],
]

/** What the 發票 page adds in standard mode. */
export const invoiceStandard: Array<Entry> = [
  ['點一張', '品項明細和記到哪筆在清單下方，文字可以選取'],
  ['點「交易」', '從候選交易、新增交易、不記錄裡選；金額不同的交易排在最後'],
  ['點「品牌」', '打店家的品牌，這家公司以後的發票都用它'],
  [
    '點帳戶、類別',
    '改了就新增交易；交易是待確認付款的分帳時，帳戶是實際付款的帳戶',
  ],
  ['點分帳', '選朋友或群組，改成新增分帳（你付、平分）'],
  ['點「品項→備註」', '切換是否用品項取代交易的備註'],
  ['Delete', '拿回勾選的選擇，已記錄的拿掉號碼'],
  ['右鍵', '採用建議、不記錄、品項寫進備註、開啟交易、載具的付款帳戶'],
  ['Ctrl-F', '篩選發票（is:todo 只看待處理）'],
]

/** What the 載具 list adds in standard mode. */
export const carrierStandard: Array<Entry> = [
  ['點「付款帳戶」', '選這個載具從哪個帳戶付款'],
  ['Delete', '清除勾選載具的付款帳戶'],
]

/** What the 分帳 page adds in standard mode. */
export const splittingStandard: Array<Entry> = [
  ['Delete', '刪除勾選的朋友或群組'],
  ['Ctrl-D', '複製成新群組（成員相同）'],
  ['右鍵', '邀請、分享、設定為、封存'],
  ['點群組名稱前的箭頭', '展開或收合成員'],
  ['點成員列的「類型」', '設為朋友，或改回只是成員'],
]

/** What a friend's or group's page adds in standard mode. */
export const friendStandard: Array<Entry> = [
  ['Delete', '刪除勾選的分帳'],
  ['Ctrl-D', '複製成新分帳'],
  ['點「誰付・怎麼分」', '從清單選分法'],
  ['點收付款對象前的箭頭', '展開或收合每個人的分攤'],
  ['點成員列的「還欠」', '填這個人這一筆已還多少（加入一筆還款）'],
  ['點成員列的「帳戶」「日期」', '那筆還款進出我的哪個帳戶、哪一天還的'],
]

/** What the accounts page adds in standard mode. */
export const accountStandard: Array<Entry> = [
  ['Delete', '刪除勾選的帳戶'],
  ['Ctrl-D', '複製成新帳戶'],
  ['Alt-↑ / Alt-↓', '調整順序；共用額度的卡搬出群組就整組一起走'],
  ['點名稱前的箭頭', '展開或收合貸款、信用卡的設定'],
  ['點「預算內」', '切換在預算內或預算外'],
]

/** What the users page adds in standard mode. */
export const userStandard: Array<Entry> = [
  ['Delete', '作廢勾選的連結、移除核准的 email'],
  ['點「啟用」', '停用或啟用使用者'],
  ['點「密碼」前的箭頭', '展開密碼和第三方帳號'],
  ['右鍵', '邀請、重設密碼的連結、核准 email'],
]

/** What the identity providers page adds in standard mode. */
export const providerStandard: Array<Entry> = [
  ['Delete', '刪除勾選的登入方式'],
  ['Alt-↑ / Alt-↓', '調整順序'],
  ['點名稱前的箭頭', '展開或收合 Client ID 等設定'],
  ['點「啟用」', '啟用或停用'],
]

const modeNames: Record<KeymapMode, string> = {
  normal: '一般',
  visual: '選取',
  insert: '插入',
}

const paneNames: Record<Pane, string> = {
  sidebar: '側欄',
  register: '明細',
  split: '拆分視窗',
  budget: '預算頁',
  schedules: '排程',
  goals: '目標',
  friends: '分帳',
  accounts: '帳戶',
  providers: '第三方登入',
  users: '使用者',
  connector: 'MCP',
  phone: '手機通知的設定',
  notifications: '手機通知',
  invoices: '發票',
  carriers: '載具',
  payees: '收付款對象',
  reports: '報表',
  main: '其他頁面',
}

const keyCap =
  'inline-block rounded-sm border border-rule bg-card px-1.5 font-mono text-xs leading-5 text-foreground'

/** An entry's keys, each a cap of its own; a command is one, words are none. */
function Keys({ keys }: { keys: string }) {
  const parts = keyParts(keys)
  if (!parts) return <span className="font-medium">{keys}</span>
  return parts.map((k, i) => (
    <kbd key={i} className={keyCap}>
      {k}
    </kbd>
  ))
}

/**
 * Every key of an editor (`?`): the register and its split window, or the
 * budget page, with the user's own mappings, so the status line only needs
 * the basics.
 */
export function KeyHelp({
  open,
  onClose,
  keymap,
  groups = registerKeys,
  standard = false,
  extra = [],
  reading = false,
}: {
  open: boolean
  onClose: () => void
  keymap: Keymap
  /** The page's Vim keys; their `:` commands are listed in standard mode too. */
  groups?: Array<KeyGroup>
  /** Standard mode (ADR-155): its clicks and keys instead of Vim's. */
  standard?: boolean
  /** What the page adds in standard mode. */
  extra?: Array<Entry>
  /** The page only shows: its keys say nothing of editing. */
  reading?: boolean
}) {
  // The page's commands, typed the same in both modes (ADR-155 (7)).
  const commands = groups
    .flatMap((g) => g.entries)
    // `:` alone is how visual mode opens it, not a command.
    .filter(([keys]) => keys.startsWith(':') && keys.length > 1)
  const shown: Array<KeyGroup> = standard
    ? [
        ...(extra.length > 0 ? [{ title: '這一頁', entries: extra }] : []),
        ...(reading ? readingBasics : standardBasics),
        ...(commands.length > 0 ? [{ title: '指令', entries: commands }] : []),
      ]
    : [...groups, reading ? vimMouseReading : vimMouse]
  const mappings = (Object.keys(modeNames) as Array<KeymapMode>).flatMap(
    (mode) =>
      keymap[mode].map((m) => ({
        mode,
        pane: m.pane,
        lhs: m.lhs.join(''),
        rhs: m.rhs.join(''),
      })),
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl lg:max-w-5xl"
        onKeyDown={(e) => {
          // `?` and `q` close it again, as Esc does.
          if (e.key === '?' || e.key === 'q') {
            e.preventDefault()
            onClose()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>快捷鍵</DialogTitle>
          <DialogDescription>
            {standard
              ? `一般模式的滑鼠和按鍵${reading ? '' : '；改完一格就自動儲存'}。按 Esc 關閉。`
              : '和 Vim 一樣，數字可以放在動作前面。按 ? 或 Esc 關閉。'}
          </DialogDescription>
        </DialogHeader>
        {/* Columns, not a grid: a short group leaves no hole under it. */}
        <div className="gap-x-10 sm:columns-2">
          {shown.map((g) => (
            <section key={g.title} className="mb-6">
              <h3 className="mb-2 break-after-avoid border-b border-rule pb-1 text-sm font-semibold">
                {g.title}
              </h3>
              <dl className="flex flex-col gap-1.5 text-sm">
                {g.entries.map(([keys, does]) => (
                  <div
                    key={keys}
                    className="grid break-inside-avoid grid-cols-[8.5rem_1fr] gap-x-3"
                  >
                    <dt className="flex flex-wrap items-start gap-1">
                      <Keys keys={keys} />
                    </dt>
                    <dd className="text-muted-foreground">{does}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {standard ? (
            <section className="mb-6 break-inside-avoid">
              <p className="text-sm text-muted-foreground">
                自訂快捷鍵是 Vim 模式的設定，一般模式不會用到。
              </p>
              <Link
                to="/settings/editor"
                className="mt-2 inline-block text-sm text-kraft-ink underline-offset-4 hover:underline"
              >
                換編輯方式（Vim／一般）
              </Link>
            </section>
          ) : (
            <section className="mb-6 break-inside-avoid">
              <h3 className="mb-2 border-b border-rule pb-1 text-sm font-semibold">
                你的自訂快捷鍵
              </h3>
              {mappings.length > 0 ? (
                <div className="grid grid-cols-[auto_minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
                  {mappings.map((m) => (
                    <div
                      key={`${m.mode}:${m.pane ?? ''}:${m.lhs}`}
                      className="contents"
                    >
                      <span className="text-muted-foreground">
                        {modeNames[m.mode]}
                        {m.pane && `（${paneNames[m.pane]}）`}
                      </span>
                      <span>
                        <kbd className={keyCap}>{m.lhs}</kbd>
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {m.rhs}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  還沒有設定。可以在「設定 → 編輯器」用 vimrc 的寫法加上，例如{' '}
                  <code className="font-mono">inoremap jk &lt;Esc&gt;</code>。
                </p>
              )}
              <Link
                to="/settings/editor"
                className="mt-2 inline-block text-sm text-kraft-ink underline-offset-4 hover:underline"
              >
                編輯自訂快捷鍵
              </Link>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
