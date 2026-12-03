import { Link } from '@tanstack/react-router'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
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
      ['Ctrl-d Ctrl-u', '往下、往上半頁'],
      ['Ctrl-f Ctrl-b', '往下、往上一頁'],
      ['5j', '數字加移動：往下 5 列'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      ['i a Enter', '編輯這一格'],
      ['c s', '清空這一格再編輯'],
      ['o O', '在下面、上面新增一筆'],
      ['x', '核對 / 取消核對'],
      ['dd', '刪除並放進暫存，p 可以貼上（再按一次取消刪除）；3dd 刪三筆'],
      ['yy p P', '複製，貼在下面、上面'],
      ['u Ctrl-r', '復原、重做'],
      ['.', '重複上一個動作'],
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
    title: '餘額',
    entries: [
      [
        '期初餘額',
        '開戶那天開始時的餘額：補記更早的交易不會改變它，它的金額由系統算；改它的金額就是改那天的餘額',
      ],
      [
        ':balance 12/15 12500',
        '餘額調整：讓那天結束時的餘額是 12500（不寫日期是今天），之後補記更早的交易也不會改變它；:w 儲存',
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
      ['?  ~', '排程用估計金額記的交易；改金額或 :review 確認'],
      [':review', '確認游標或選取的交易金額沒問題'],
      [':schedule', '用這筆交易建立每月的排程（從下個月的同一天開始）'],
    ],
  },
  {
    title: '信用卡帳單',
    entries: [
      ['狀態列', '游標所在的刷卡交易列在哪一期帳單'],
      [
        ':defer',
        '把最近一期帳單的交易移到下一期（銀行晚入帳時）；再按一次放回（V 選取可以一次多筆）',
      ],
      [
        ':installment 12',
        '分期：這筆改成第一期（餘數放這期），其餘建成每月的排程；已經過的期數當作繳過',
      ],
      [
        '自動扣繳',
        '在帳單設定選扣繳帳戶；結帳後截止日的繳款以預定列出現，到期自動記下還沒繳的',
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
      ['Ctrl-d Ctrl-u', '往下、往上半頁'],
      ['5j', '數字加移動：往下 5 個'],
      ['gt gT', '往後、往前一個月'],
    ],
  },
  {
    title: '分配和改名',
    entries: [
      ['i a Enter', '在分配欄：修改本月分配；在名稱欄：改名'],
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
      [':', ':archive、:share 作用在選取的類別'],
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
      ['Ctrl-d Ctrl-u', '往下、往上半頁'],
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
        '有鎖頭的是信用卡自動扣款和貸款還款：金額入帳時才算，在卡片或貸款的設定裡改（gx）',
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
    title: '週期編輯器',
    entries: [
      ['j k', '下一個、上一個欄位（Tab 也可以）'],
      ['h l', '選項：換一個；數字和日期：左右移動游標；星期：左右移動'],
      ['Ctrl-a Ctrl-x', '加一、減一；日期改游標所在的年、月或日'],
      ['0-9', '打在游標的位置（還沒移動游標時整個換掉）；選項用數字挑第幾個'],
      ['x Backspace', '刪除游標後、游標前的字；^ $ 到開頭、結尾'],
      ['1-7 x', '星期：切換週一到週日、切換游標上的那天'],
      ['i Enter', '在週期欄打開週期編輯器（新的排程直接打開）；c 從每月重來'],
      ['Enter Esc', '完成，週期欄顯示成「每月 5 日」這種說法'],
      ['Ctrl-c', '取消'],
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
      ['Ctrl-d Ctrl-u', '往下、往上半頁'],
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
      ['gx', '打開這位朋友或這個群組的分帳'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      ['i a Enter', '名稱直接改；成員一位一位加；新的一列可以把類型改成群組'],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增（跟游標這一列同類型）'],
      ['x', '封存或取消封存群組（封存前要先結清）'],
      [
        '設定為 i',
        '還沒有帳號的朋友其實是誰：輸入 @帳號，或選你的另一位朋友合成一位；:w 後分帳移過去（不能復原），清空取消',
      ],
      ['dd', '刪除沒有分帳的朋友或群組（:w 才刪；再 dd 取消）'],
      ['V d', '選取幾列一起刪除'],
      ['u Ctrl-r', '復原、重做'],
    ],
  },
  {
    title: '成員（在群組的成員欄按 i）',
    entries: [
      ['打字', '找朋友；沒有這個名字就會出現「新增朋友」'],
      ['Ctrl-n Ctrl-p ↑↓', '在清單裡上下選'],
      ['Enter', '加入選到的朋友（什麼都沒打時就是完成）'],
      ['Backspace', '沒打字時拿掉最後一位（有分帳的成員不能拿掉）'],
      ['Tab Esc', '完成'],
      ['Ctrl-c', '放棄這次的修改'],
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
      ['Ctrl-d Ctrl-u', '往下、往上半頁'],
      ['Ctrl-o Ctrl-i', '回到上一頁、再往前（例如 gx 打開後回來）'],
    ],
  },
  {
    title: '修改',
    entries: [
      [
        'i a Enter',
        '修改這一格；誰付・怎麼分從清單選，打字篩選（我的份、往來是算出來的）',
      ],
      ['c s', '清空再輸入'],
      ['o O', '在下面、上面新增一筆（帳戶和類別跟著游標這一筆）'],
      ['dd', '刪除（:w 才刪；再 dd 取消）；3dd 三筆'],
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
      ['gv', '選回上一次的範圍'],
    ],
  },
  {
    title: '每個人的分攤（這一筆底下的成員列）',
    entries: [
      ['za zo zc', '展開、收合這一筆底下每個人的那一列（或按項目前的箭頭）'],
      ['j k', '走進成員列（群組最後一列是合計：還差多少、多了多少）'],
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
      ['Enter Esc', '完成這一格'],
      ['Tab Shift-Tab', '完成，到下一格、上一格'],
      ['Ctrl-n Ctrl-p', '選建議'],
      ['t -1 11/5', '日期欄：今天、昨天、11 月 5 日'],
      ['Ctrl-c', '放棄這次輸入'],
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
      ['dd', '刪除沒有交易的帳戶（:w 才刪；再 dd 取消）'],
      [
        'Alt-j Alt-k',
        '調整順序：往下、往上搬一個（3 Alt-j 搬三個；V 選取幾個一起搬）',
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
  main: '其他頁面',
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
}: {
  open: boolean
  onClose: () => void
  keymap: Keymap
  groups?: Array<KeyGroup>
}) {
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
        className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl"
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
            和 Vim 一樣，數字可以放在動作前面。按 ? 或 Esc 關閉。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {groups.map((g) => (
            <section key={g.title}>
              <h3 className="mb-1.5 text-sm font-semibold">{g.title}</h3>
              <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
                {g.entries.map(([keys, does]) => (
                  <div key={keys} className="contents">
                    <dt className="font-mono text-kraft">{keys}</dt>
                    <dd className="text-muted-foreground">{does}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <section className="sm:col-span-2">
            <h3 className="mb-1.5 text-sm font-semibold">你的自訂快捷鍵</h3>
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
                    <span className="font-mono text-kraft">{m.lhs}</span>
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
              className="mt-2 inline-block text-sm text-kraft underline-offset-4 hover:underline"
            >
              編輯自訂快捷鍵
            </Link>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
