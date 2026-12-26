import { runQuery } from '../../../src/lib/nlQuery.js'
import { formatNairaWhole } from '../../../src/lib/formatters.js'
import { dayTotals, remaining } from '../../../src/lib/diet/totals.js'

export interface ChatFigure {
  label: string
  value: string
}

export interface LocalAnswerResult {
  matched: boolean
  fn?: string
  title?: string
  text?: string
  spokenText?: string
  figures?: ChatFigure[]
}

export interface EstimatedFoodItem {
  name: string
  grams: number
  calories: number
  protein_g: number
  carbs_g: number
  fat_g: number
  confidence: 'high' | 'medium' | 'low'
  note?: string | null
  quantity?: number
}

export interface LocalCalorieEstimate {
  matched: boolean
  is_food: boolean
  meal_type: string
  items: EstimatedFoodItem[]
  total_calories: number
  protein_g: number
  carbs_g: number
  fat_g: number
  summaryText: string
  spokenText: string
}

interface RefFood {
  keys: string[]
  name: string
  grams: number
  calories: number
  protein_g: number
  carbs_g: number
  fat_g: number
}

const REFERENCE_FOODS: RefFood[] = [
  { keys: ['jollof rice', 'jollof'], name: 'Jollof rice (1 plate)', grams: 300, calories: 470, protein_g: 9, carbs_g: 76, fat_g: 14 },
  { keys: ['fried rice'], name: 'Fried rice (1 plate)', grams: 300, calories: 510, protein_g: 10, carbs_g: 74, fat_g: 18 },
  { keys: ['coconut rice'], name: 'Coconut rice (1 plate)', grams: 300, calories: 520, protein_g: 8, carbs_g: 72, fat_g: 21 },
  { keys: ['ofada'], name: 'Ofada rice & stew (1 serving)', grams: 320, calories: 560, protein_g: 15, carbs_g: 68, fat_g: 24 },
  { keys: ['white rice', 'boiled rice', 'rice'], name: 'Steamed white rice (1 serving)', grams: 250, calories: 325, protein_g: 7, carbs_g: 70, fat_g: 1 },
  { keys: ['pounded yam'], name: 'Pounded yam (1 wrap)', grams: 300, calories: 380, protein_g: 5, carbs_g: 88, fat_g: 1 },
  { keys: ['boiled yam', 'fried yam', 'yam'], name: 'Yam (1 portion)', grams: 220, calories: 290, protein_g: 4, carbs_g: 64, fat_g: 2 },
  { keys: ['amala'], name: 'Amala (1 wrap)', grams: 280, calories: 340, protein_g: 5, carbs_g: 78, fat_g: 1 },
  { keys: ['eba', 'garri'], name: 'Eba / Garri (1 wrap)', grams: 280, calories: 360, protein_g: 3, carbs_g: 86, fat_g: 1 },
  { keys: ['semo', 'semovita'], name: 'Semovita (1 wrap)', grams: 280, calories: 355, protein_g: 9, carbs_g: 76, fat_g: 1 },
  { keys: ['fufu'], name: 'Fufu (1 wrap)', grams: 280, calories: 330, protein_g: 2, carbs_g: 80, fat_g: 1 },
  { keys: ['egusi'], name: 'Egusi soup (1 bowl)', grams: 220, calories: 360, protein_g: 16, carbs_g: 10, fat_g: 28 },
  { keys: ['ogbono'], name: 'Ogbono soup (1 bowl)', grams: 220, calories: 320, protein_g: 13, carbs_g: 12, fat_g: 25 },
  { keys: ['ewedu'], name: 'Ewedu soup (1 bowl)', grams: 160, calories: 75, protein_g: 4, carbs_g: 9, fat_g: 2 },
  { keys: ['efo riro', 'efo', 'spinach'], name: 'Efo riro stew (1 bowl)', grams: 220, calories: 260, protein_g: 14, carbs_g: 10, fat_g: 18 },
  { keys: ['okra', 'okro'], name: 'Okra soup (1 bowl)', grams: 200, calories: 160, protein_g: 8, carbs_g: 12, fat_g: 9 },
  { keys: ['moin moin', 'moi moi'], name: 'Moin moin (1 wrap)', grams: 180, calories: 245, protein_g: 14, carbs_g: 26, fat_g: 9 },
  { keys: ['akara'], name: 'Akara (3 balls)', grams: 140, calories: 290, protein_g: 12, carbs_g: 25, fat_g: 16 },
  { keys: ['beans', 'ewa'], name: 'Stewed beans (1 serving)', grams: 220, calories: 310, protein_g: 17, carbs_g: 42, fat_g: 8 },
  { keys: ['plantain', 'dodo'], name: 'Fried plantain / Dodo (1 serving)', grams: 150, calories: 320, protein_g: 2, carbs_g: 48, fat_g: 14 },
  { keys: ['suya'], name: 'Beef suya (1 skewer portion)', grams: 150, calories: 360, protein_g: 34, carbs_g: 6, fat_g: 22 },
  { keys: ['grilled chicken', 'roast chicken', 'fried chicken', 'chicken'], name: 'Chicken (1 piece)', grams: 140, calories: 280, protein_g: 30, carbs_g: 2, fat_g: 16 },
  { keys: ['catfish', 'tilapia', 'titus', 'grilled fish', 'fried fish', 'fish'], name: 'Fish (1 portion)', grams: 150, calories: 240, protein_g: 29, carbs_g: 1, fat_g: 13 },
  { keys: ['beef', 'goat meat', 'meat'], name: 'Beef / Goat meat (1 portion)', grams: 120, calories: 250, protein_g: 27, carbs_g: 0, fat_g: 15 },
  { keys: ['boiled egg'], name: 'Boiled egg (1 large)', grams: 50, calories: 78, protein_g: 6.3, carbs_g: 0.6, fat_g: 5.3 },
  { keys: ['fried egg', 'omelette', 'scrambled egg'], name: 'Fried egg / Omelette (1 egg)', grams: 60, calories: 120, protein_g: 6.3, carbs_g: 1, fat_g: 10 },
  { keys: ['egg'], name: 'Egg (1 large)', grams: 50, calories: 85, protein_g: 6.3, carbs_g: 0.6, fat_g: 6 },
  { keys: ['agege bread', 'bread'], name: 'Bread (2 slices)', grams: 90, calories: 235, protein_g: 7, carbs_g: 44, fat_g: 3 },
  { keys: ['indomie', 'noodles'], name: 'Instant noodles (1 pack cooked)', grams: 160, calories: 350, protein_g: 7, carbs_g: 48, fat_g: 14 },
  { keys: ['spaghetti', 'pasta'], name: 'Spaghetti / Pasta (1 plate)', grams: 260, calories: 410, protein_g: 12, carbs_g: 64, fat_g: 11 },
  { keys: ['shawarma'], name: 'Chicken/Beef shawarma (1 wrap)', grams: 280, calories: 580, protein_g: 28, carbs_g: 52, fat_g: 28 },
  { keys: ['meat pie'], name: 'Meat pie (1 pastry)', grams: 150, calories: 430, protein_g: 10, carbs_g: 42, fat_g: 24 },
  { keys: ['puff puff'], name: 'Puff puff (4 balls)', grams: 120, calories: 360, protein_g: 6, carbs_g: 50, fat_g: 15 },
  { keys: ['oatmeal', 'oats'], name: 'Oatmeal (1 cooked bowl)', grams: 240, calories: 190, protein_g: 6.5, carbs_g: 33, fat_g: 3.5 },
  { keys: ['pap', 'ogi', 'akamu'], name: 'Pap / Ogi (1 bowl)', grams: 250, calories: 150, protein_g: 2, carbs_g: 34, fat_g: 0.5 },
  { keys: ['banana'], name: 'Banana (1 medium)', grams: 120, calories: 105, protein_g: 1.3, carbs_g: 27, fat_g: 0.4 },
  { keys: ['apple'], name: 'Apple (1 medium)', grams: 180, calories: 95, protein_g: 0.5, carbs_g: 25, fat_g: 0.3 },
  { keys: ['orange'], name: 'Orange (1 medium)', grams: 140, calories: 65, protein_g: 1.2, carbs_g: 16, fat_g: 0.2 },
  { keys: ['salad', 'coleslaw'], name: 'Coleslaw / Salad (1 side)', grams: 140, calories: 180, protein_g: 2, carbs_g: 14, fat_g: 13 },
  { keys: ['smoothie'], name: 'Fruit smoothie (1 glass)', grams: 300, calories: 210, protein_g: 4, carbs_g: 45, fat_g: 1.5 },
  { keys: ['yogurt', 'yoghurt'], name: 'Yogurt (1 cup)', grams: 200, calories: 160, protein_g: 8, carbs_g: 22, fat_g: 4 },
  { keys: ['milk'], name: 'Milk (1 glass)', grams: 240, calories: 150, protein_g: 8, carbs_g: 12, fat_g: 8 },
  { keys: ['malt'], name: 'Malt drink (1 can/bottle)', grams: 330, calories: 195, protein_g: 1, carbs_g: 47, fat_g: 0 },
  { keys: ['coke', 'pepsi', 'fanta', 'sprite', 'soda'], name: 'Soft drink (330 ml)', grams: 330, calories: 140, protein_g: 0, carbs_g: 36, fat_g: 0 },
  { keys: ['pizza'], name: 'Pizza (2 slices)', grams: 220, calories: 540, protein_g: 22, carbs_g: 58, fat_g: 24 },
  { keys: ['burger'], name: 'Burger (1)', grams: 220, calories: 520, protein_g: 26, carbs_g: 44, fat_g: 26 },
  { keys: ['fries', 'chips'], name: 'French fries / Chips (1 portion)', grams: 150, calories: 420, protein_g: 5, carbs_g: 52, fat_g: 21 },
]

export function nairaForSpeech(amount: number | null | undefined): string {
  const n = Math.round(Number(amount) || 0)
  const abs = Math.abs(n).toLocaleString('en-US')
  return n < 0 ? `minus ${abs} naira` : `${abs} naira`
}

function parseQuantity(segment: string): number {
  const lower = segment.toLowerCase()
  if (/\bhalf\b|\b0\.5\b|1\/2/.test(lower)) return 0.5
  if (/\bquarter\b|1\/4/.test(lower)) return 0.25
  if (/\bdouble\b|\btwo\b|\bpair\b/.test(lower)) return 2
  if (/\bthree\b/.test(lower)) return 3
  if (/\bfour\b/.test(lower)) return 4
  const match = lower.match(/\b(\d+(?:\.\d+)?)\s*(?:x|plates?|pieces?|wraps?|slices?|cups?|bowls?|eggs?|packs?|skewers?)?\b/)
  if (match) {
    const val = Number(match[1])
    if (Number.isFinite(val) && val > 0 && val <= 10) return val
  }
  return 1
}

export function estimateCaloriesLocally(
  description: string,
  foodsLibrary: Array<Record<string, any>> = [],
  mealType = 'meal',
): LocalCalorieEstimate {
  const clean = String(description || '').trim()
  if (!clean) {
    return {
      matched: false,
      is_food: false,
      meal_type: mealType,
      items: [],
      total_calories: 0,
      protein_g: 0,
      carbs_g: 0,
      fat_g: 0,
      summaryText: 'Tell me what food is on your plate or tap Camera so I can estimate calories.',
      spokenText: 'Tell me what food is on your plate, or take a photo so I can estimate the calories.',
    }
  }

  const segments = clean
    .split(/\s*(?:,|\+|&|\band\b|\bwith\b|\bplus\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)

  const items: EstimatedFoodItem[] = []
  const seenNames = new Set<string>()

  for (const seg of segments) {
    const segLower = seg.toLowerCase()
    const qty = parseQuantity(seg)

    // 1. Check user's own foods library first
    let foundLib: Record<string, any> | undefined
    for (const f of foodsLibrary || []) {
      const fName = String(f?.name || '').toLowerCase()
      const aliases = Array.isArray(f?.aliases) ? f.aliases.map((a: unknown) => String(a).toLowerCase()) : []
      if ((fName && segLower.includes(fName)) || aliases.some((a: string) => a && segLower.includes(a))) {
        foundLib = f
        break
      }
    }

    if (foundLib) {
      const grams = Math.round((Number(foundLib.default_grams) || 150) * qty)
      const factor = grams / 100
      const item: EstimatedFoodItem = {
        name: String(foundLib.name),
        grams,
        calories: Math.round((Number(foundLib.kcal_per_100g) || 150) * factor),
        protein_g: Math.round((Number(foundLib.protein_per_100g) || 0) * factor * 10) / 10,
        carbs_g: Math.round((Number(foundLib.carbs_per_100g) || 0) * factor * 10) / 10,
        fat_g: Math.round((Number(foundLib.fat_per_100g) || 0) * factor * 10) / 10,
        confidence: 'medium',
        note: 'From your food library (rough portion)',
        quantity: 1,
      }
      if (!seenNames.has(item.name)) {
        seenNames.add(item.name)
        items.push(item)
      }
      continue
    }

    // 2. Match built-in food reference (longest key match first per segment)
    const matches: RefFood[] = []
    let remainder = segLower
    for (const ref of REFERENCE_FOODS) {
      const hitKey = ref.keys.find((k) => remainder.includes(k))
      if (hitKey) {
        matches.push(ref)
        remainder = remainder.replace(hitKey, ' ')
      }
    }

    for (const ref of matches) {
      const itemName = qty !== 1 ? `${ref.name} ×${qty}` : ref.name
      if (seenNames.has(itemName)) continue
      seenNames.add(itemName)
      items.push({
        name: itemName,
        grams: Math.round(ref.grams * qty),
        calories: Math.round(ref.calories * qty),
        protein_g: Math.round(ref.protein_g * qty * 10) / 10,
        carbs_g: Math.round(ref.carbs_g * qty * 10) / 10,
        fat_g: Math.round(ref.fat_g * qty * 10) / 10,
        confidence: 'medium',
        note: 'Rough portion estimate',
        quantity: 1,
      })
    }
  }

  if (items.length === 0) {
    return {
      matched: false,
      is_food: true,
      meal_type: mealType,
      items: [],
      total_calories: 0,
      protein_g: 0,
      carbs_g: 0,
      fat_g: 0,
      summaryText:
        `I could not match "${clean}" locally yet. Sign in to run full AI photo/text vision analysis, or describe common items (e.g. jollof rice, chicken, boiled eggs, bread, beans, plantain).`,
      spokenText:
        'I could not estimate calories offline for that description. Try naming each dish clearly, or sign in for camera photo analysis.',
    }
  }

  const total_calories = items.reduce((s, i) => s + i.calories, 0)
  const protein_g = Math.round(items.reduce((s, i) => s + i.protein_g, 0))
  const carbs_g = Math.round(items.reduce((s, i) => s + i.carbs_g, 0))
  const fat_g = Math.round(items.reduce((s, i) => s + i.fat_g, 0))
  const names = items.map((i) => i.name.replace(/\s*\([^)]*\)/g, '')).join(', ')

  return {
    matched: true,
    is_food: true,
    meal_type: mealType,
    items,
    total_calories,
    protein_g,
    carbs_g,
    fat_g,
    summaryText: `Rough estimate: about ${total_calories} kcal (${protein_g}g protein · ${carbs_g}g carbs · ${fat_g}g fat).`,
    spokenText: `Rough estimate for ${names}: about ${total_calories} calories, with ${protein_g} grams of protein, ${carbs_g} grams of carbs, and ${fat_g} grams of fat.`,
  }
}

export function formatApiAnswerForSpeech(result: Record<string, any>): { text: string; spokenText: string; figures: ChatFigure[] } {
  const figures: ChatFigure[] = []
  const speechParts: string[] = []

  if (typeof result.safeToSpend === 'number') {
    figures.push({ label: 'Safe to spend', value: formatNairaWhole(result.safeToSpend) })
    speechParts.push(`Safe to spend is ${nairaForSpeech(result.safeToSpend)}.`)
  }
  if (typeof result.spent === 'number') {
    figures.push({ label: 'Spent this month', value: formatNairaWhole(result.spent) })
    speechParts.push(`Total spend this month is ${nairaForSpeech(result.spent)}.`)
  }
  if (typeof result.income === 'number') {
    figures.push({ label: 'Income this month', value: formatNairaWhole(result.income) })
    speechParts.push(`Income this month is ${nairaForSpeech(result.income)}.`)
  }
  if (typeof result.category === 'string' && typeof result.total === 'number') {
    figures.push({ label: result.category, value: formatNairaWhole(result.total) })
    speechParts.push(`You spent ${nairaForSpeech(result.total)} on ${result.category} this month.`)
  }
  if (typeof result.netWorth === 'number') {
    figures.push({ label: 'Net worth', value: formatNairaWhole(result.netWorth) })
    speechParts.push(`Your net worth is ${nairaForSpeech(result.netWorth)}.`)
  }
  if (typeof result.netPosition === 'number') {
    figures.push({ label: 'Net position', value: formatNairaWhole(result.netPosition) })
    speechParts.push(`Your net position is ${nairaForSpeech(result.netPosition)}.`)
  }
  if (typeof result.iOwe === 'number') {
    figures.push({ label: 'You owe', value: formatNairaWhole(result.iOwe) })
    speechParts.push(`You currently owe ${nairaForSpeech(result.iOwe)}.`)
  }
  if (typeof result.owedToMe === 'number') {
    figures.push({ label: 'Owed to you', value: formatNairaWhole(result.owedToMe) })
    speechParts.push(`Others owe you ${nairaForSpeech(result.owedToMe)}.`)
  }
  if (typeof result.balance === 'number') {
    figures.push({ label: 'Wallet balance', value: formatNairaWhole(result.balance) })
    speechParts.push(`That wallet balance is ${nairaForSpeech(result.balance)}.`)
  }

  if (figures.length === 0) {
    const entries = Object.entries(result).map(([k, v]) => `${k}: ${String(v)}`)
    const joined = entries.join('. ') || 'Done.'
    return { text: joined, spokenText: joined, figures: [] }
  }

  const text = figures.map((f) => `${f.label}: ${f.value}`).join('\n')
  return { text, spokenText: speechParts.join(' '), figures }
}

export function answerMoneyQuestionLocally(
  question: string,
  opts: {
    ctx: Record<string, any>
    mealLogs?: Array<Record<string, any>>
    dietSettings?: Record<string, any> | null
    today?: string
  },
): LocalAnswerResult {
  const raw = String(question || '').trim()
  const q = raw.toLowerCase()
  if (!q) return { matched: false }

  const ctx = opts.ctx || {}
  const pos = ctx.position || {}

  // 1. Calorie / meal intake questions today
  if (/(calorie|kcal|eat|ate|diet|protein|food intake|meal)/.test(q) && !/spend|spent|cost|price|buy|bought|pay|paid/.test(q)) {
    const todayLogs = (opts.mealLogs || []).filter((m) => !opts.today || m.eaten_on === opts.today)
    const totals = dayTotals(todayLogs as any)
    const left = remaining(totals, (opts.dietSettings ?? null) as any)
    const kcal = Math.round(totals.kcal || 0)
    const protein = Math.round(totals.protein_g || 0)
    const kcalLeft = left?.kcal_left != null ? Math.round(left.kcal_left) : null
    const figures: ChatFigure[] = [
      { label: 'Calories today', value: `${kcal} kcal` },
      { label: 'Protein today', value: `${protein} g` },
    ]
    if (kcalLeft != null) figures.push({ label: 'Remaining', value: `${kcalLeft} kcal` })
    const speech =
      kcalLeft != null
        ? `Today you have logged ${kcal} calories and ${protein} grams of protein, with ${kcalLeft} calories remaining.`
        : `Today you have logged ${kcal} calories and ${protein} grams of protein across ${todayLogs.length} meals.`
    return { matched: true, fn: 'dietToday', title: "Today's Nutrition", text: speech, spokenText: speech, figures }
  }

  // 2. Wallet balance by name ("how much is in GTBank / OPay / Cash?")
  const wallets: Array<{ name?: string }> = ctx.wallets || []
  for (const w of wallets) {
    const wName = String(w?.name || '').trim()
    if (!wName) continue
    if (q.includes(wName.toLowerCase())) {
      const res = runQuery({ function: 'walletBalance', args: { walletName: wName } }, ctx)
      if (res.ok && res.result) {
        const r = res.result as Record<string, any>
        if (r.found) {
          const bal = Number(r.balance) || 0
          return {
            matched: true,
            fn: 'walletBalance',
            title: wName,
            text: `${wName} balance is ${formatNairaWhole(bal)}.`,
            spokenText: `Your ${wName} wallet balance is ${nairaForSpeech(bal)}.`,
            figures: [{ label: wName, value: formatNairaWhole(bal) }],
          }
        }
      }
    }
  }

  // 3. Category spending ("how much did I spend on food / transport / data / bills?")
  const byCategory: Array<{ category?: string; total?: number }> = pos.byCategory || []
  const explicitCatMatch = q.match(/(?:spent?|spending|cost|paid)\s+(?:on|for|under|in)\s+([a-z0-9\s&-]{2,32})/)
  const requestedCat = explicitCatMatch?.[1]?.replace(/\b(this month|today|so far|lately)\b/g, '').trim()

  for (const entry of byCategory) {
    const cat = String(entry?.category || '').trim()
    if (!cat) continue
    if ((requestedCat && cat.toLowerCase() === requestedCat) || q.includes(cat.toLowerCase())) {
      const res = runQuery({ function: 'spendByCategory', args: { category: cat } }, ctx)
      if (res.ok) {
        const r = (res.result || {}) as Record<string, any>
        const total = Number(r.total) || 0
        return {
          matched: true,
          fn: 'spendByCategory',
          title: `${cat} Spend`,
          text: `You spent ${formatNairaWhole(total)} on ${cat} this month.`,
          spokenText: `You spent ${nairaForSpeech(total)} on ${cat} this month.`,
          figures: [{ label: `${cat} (this month)`, value: formatNairaWhole(total) }],
        }
      }
    }
  }
  if (requestedCat) {
    const res = runQuery({ function: 'spendByCategory', args: { category: requestedCat } }, ctx)
    if (res.ok) {
      const r = (res.result || {}) as Record<string, any>
      const total = Number(r.total) || 0
      return {
        matched: true,
        fn: 'spendByCategory',
        title: `${requestedCat} Spend`,
        text: `You spent ${formatNairaWhole(total)} on ${requestedCat} this month.`,
        spokenText: `You spent ${nairaForSpeech(total)} on ${requestedCat} this month.`,
        figures: [{ label: `${requestedCat} (this month)`, value: formatNairaWhole(total) }],
      }
    }
  }

  // 4. Safe to spend / how much is left
  if (/(safe to spend|can i spend|left to spend|how much is left|available balance|money left|budget left)/.test(q)) {
    const res = runQuery({ function: 'safeToSpend', args: {} }, ctx)
    if (res.ok && res.result) {
      const r = res.result as Record<string, any>
      const fmt = formatApiAnswerForSpeech(r)
      return {
        matched: true,
        fn: 'safeToSpend',
        title: 'Safe to Spend',
        text: `Safe to spend right now is ${formatNairaWhole(r.safeToSpend)} out of ${formatNairaWhole(r.liquidBalance)} liquid cash.`,
        spokenText: `You have ${nairaForSpeech(r.safeToSpend)} safe to spend out of ${nairaForSpeech(r.liquidBalance)} liquid balance.`,
        figures: fmt.figures,
      }
    }
  }

  // 5. Total spend this month
  if (/(how much|total).*(spend|spent)|my spending|expenses this month/.test(q)) {
    const res = runQuery({ function: 'spendThisMonth', args: {} }, ctx)
    if (res.ok && res.result) {
      const r = res.result as Record<string, any>
      return {
        matched: true,
        fn: 'spendThisMonth',
        title: 'Monthly Spend',
        text: `Total spend this month is ${formatNairaWhole(r.spent)}.`,
        spokenText: `You have spent ${nairaForSpeech(r.spent)} this month.`,
        figures: [{ label: 'Spent this month', value: formatNairaWhole(r.spent) }],
      }
    }
  }

  // 6. Monthly income
  if (/(income|earn|earned|salary|came in)/.test(q)) {
    const res = runQuery({ function: 'incomeThisMonth', args: {} }, ctx)
    if (res.ok && res.result) {
      const r = res.result as Record<string, any>
      return {
        matched: true,
        fn: 'incomeThisMonth',
        title: 'Monthly Income',
        text: `Income this month is ${formatNairaWhole(r.income)}.`,
        spokenText: `Your income this month is ${nairaForSpeech(r.income)}.`,
        figures: [{ label: 'Income this month', value: formatNairaWhole(r.income) }],
      }
    }
  }

  // 7. Debts ("how much do I owe / owed to me")
  if (/(debt|owe|owed|loan|ajo|repay)/.test(q)) {
    const res = runQuery({ function: 'debtsOutstanding', args: {} }, ctx)
    if (res.ok && res.result) {
      const r = res.result as Record<string, any>
      const iOwe = Number(r.iOwe) || 0
      const owed = Number(r.owedToMe) || 0
      return {
        matched: true,
        fn: 'debtsOutstanding',
        title: 'Debts Summary',
        text: `You owe ${formatNairaWhole(iOwe)}, and others owe you ${formatNairaWhole(owed)}.`,
        spokenText: `You currently owe ${nairaForSpeech(iOwe)}, and people owe you ${nairaForSpeech(owed)}.`,
        figures: [
          { label: 'I owe', value: formatNairaWhole(iOwe) },
          { label: 'Owed to me', value: formatNairaWhole(owed) },
        ],
      }
    }
  }

  // 8. Net worth / wallets / how much do I have
  if (/(net worth|net position|how much do i have|total balance|my money|wallets?)/.test(q)) {
    const res = runQuery({ function: 'netWorth', args: {} }, ctx)
    if (res.ok && res.result) {
      const r = res.result as Record<string, any>
      const fmt = formatApiAnswerForSpeech(r)
      return {
        matched: true,
        fn: 'netWorth',
        title: 'Net Position',
        text: `Net worth is ${formatNairaWhole(r.netWorth)} and net position after debts is ${formatNairaWhole(r.netPosition)}.`,
        spokenText: `Your net worth is ${nairaForSpeech(r.netWorth)}, and your net position after debts is ${nairaForSpeech(r.netPosition)}.`,
        figures: fmt.figures,
      }
    }
  }

  return { matched: false }
}
