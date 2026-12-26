import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { localDay } from '@jare/core/diet/totals.js'
import { monthPosition, netPosition, positionFrom, DEFAULT_BUDGET_TARGET } from '@jare/core/position.js'
import { transactionListColumns, excludeVoided, excludeDrafts } from '@jare/core/queries.js'
import { hasColumn } from '@jare/core/schema.js'
import { getSupabase, isSupabaseConfigured, runStartupSchemaProbe } from '../lib/supabase'
import { cacheGet, cacheRemove, cacheSet, createSqliteOutboxStore, prefGet, prefSet } from '../lib/sqlite'
import { OutboxManager, createUuid, type OutboxRow } from '../lib/outbox'
import { executeOutboxRow, recordTelemetryEvent } from '../lib/broker'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeContext'

export interface Wallet {
  id: string
  name: string
  type: string
  balance: number
  is_active?: boolean
  source_slug?: string | null
  color?: string | null
}

export interface Transaction {
  id: string
  type: 'debit' | 'credit'
  amount: number
  category: string
  description?: string | null
  recipient?: string | null
  note?: string | null
  want_or_need?: string | null
  wallet_id: string
  transaction_date: string
  transaction_time?: string | null
  transaction_id?: string | null
  source?: string | null
  reviewed?: boolean
  voided?: boolean
  debt_id?: string | null
}

export interface Goal {
  id: string
  title: string
  metric?: string | null
  period?: string | null
  target_amount?: number | null
  target_date?: string | null
  completed?: boolean
  plan_status?: string | null
  slot?: number | null
}

export interface Debt {
  id: string
  name: string
  direction: 'i_owe' | 'owed_to_me'
  kind?: string
  principal?: number
  total_amount?: number
  amount_paid?: number
  monthly_payment?: number | null
  due_date?: string | null
  match_payee?: string | null
}

export interface AppDataSnapshot {
  wallets: Wallet[]
  transactions: Transaction[]
  goals: Goal[]
  debts: Debt[]
  projects: any[]
  milestones: any[]
  repairs: any[]
  mealLogs: any[]
  savedMeals: any[]
  weightLogs: any[]
  foods: any[]
  dietSettings: any | null
  learningTopics: any[]
  discoveredAccounts: any[]
  syncRuns: any[]
  budgetTarget: number
}

const EMPTY_SNAPSHOT: AppDataSnapshot = {
  wallets: [],
  transactions: [],
  goals: [],
  debts: [],
  projects: [],
  milestones: [],
  repairs: [],
  mealLogs: [],
  savedMeals: [],
  weightLogs: [],
  foods: [],
  dietSettings: null,
  learningTopics: [],
  discoveredAccounts: [],
  syncRuns: [],
  budgetTarget: DEFAULT_BUDGET_TARGET,
}

interface AppContextValue {
  session: any | null
  previewMode: boolean
  enterPreviewMode: () => void
  authReady: boolean
  biometricLocked: boolean
  setBiometricLocked: (v: boolean) => void
  biometricEnabled: boolean
  setBiometricEnabled: (v: boolean) => Promise<void>
  data: AppDataSnapshot
  today: string
  loading: boolean
  offline: boolean
  schemaBanner: string | null
  outboxRows: OutboxRow[]
  pendingCount: number
  quickLogOpen: boolean
  quickLogPreset: { debt?: Debt | null } | null
  openQuickLog: (preset?: { debt?: Debt | null } | null) => void
  closeQuickLog: () => void
  refresh: () => Promise<void>
  flushOutbox: () => Promise<{ synced: number; retried: number }>
  signIn: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>
  signOut: () => Promise<void>
  queueManualTransaction: (input: {
    walletId: string
    type: 'debit' | 'credit'
    amount: number
    category: string
    note?: string
    wantOrNeed?: 'need' | 'want' | null
    debtId?: string | null
  }) => Promise<void>
  queueWalletTransfer: (input: {
    fromWalletId: string
    toWalletId: string
    amount: number
    note?: string
  }) => Promise<void>
  queueTransactionCorrection: (tx: Transaction, patch: Partial<Transaction>) => Promise<void>
  queueGoalToggle: (goal: Goal) => Promise<void>
  queueMilestoneToggle: (milestone: any) => Promise<void>
  queueRepairStatus: (repair: any, nextStatus: string) => Promise<void>
  queueSavedMealLog: (savedMeal: any, slot: string) => Promise<void>
  queueWeightLog: (weightKg: number, date?: string) => Promise<void>
  queueSmsAlert: (text: string, sender?: string) => Promise<void>
  cashReconciledToday: boolean
  markCashReconciled: () => Promise<void>
  position: ReturnType<typeof monthPosition>
  netWorthSummary: ReturnType<typeof netPosition>
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { setMode } = useTheme()
  const outboxRef = useRef(new OutboxManager(createSqliteOutboxStore()))
  const [session, setSession] = useState<any | null>(null)
  const [previewMode, setPreviewMode] = useState(false)
  const [authReady, setAuthReady] = useState(false)
  const [biometricEnabled, setBiometricEnabledState] = useState(false)
  const [biometricLocked, setBiometricLocked] = useState(false)
  const [data, setData] = useState<AppDataSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(false)
  const [offline, setOffline] = useState(false)
  const [schemaBanner, setSchemaBanner] = useState<string | null>(null)
  const [outboxRows, setOutboxRows] = useState<OutboxRow[]>([])
  const [quickLogOpen, setQuickLogOpen] = useState(false)
  const [quickLogPreset, setQuickLogPreset] = useState<{ debt?: Debt | null } | null>(null)
  const [cashReconciledToday, setCashReconciledToday] = useState(false)
  const sessionRef = useRef<any | null>(null)
  const biometricEnabledRef = useRef(false)
  sessionRef.current = session
  biometricEnabledRef.current = biometricEnabled

  const today = useMemo(() => localDay() || new Date().toISOString().slice(0, 10), [])

  const reloadOutbox = useCallback(async () => {
    const rows = await outboxRef.current.listAll()
    setOutboxRows(rows)
  }, [])

  const flushOutbox = useCallback(async () => {
    const start = Date.now()
    const res = await outboxRef.current.flush(executeOutboxRow)
    await reloadOutbox()
    if (res.synced > 0) {
      await recordTelemetryEvent('outbox_flush', 'ok', Date.now() - start, { synced: res.synced })
    }
    return { synced: res.synced, retried: res.retried }
  }, [reloadOutbox])

  const refresh = useCallback(async () => {
    if (!isSupabaseConfigured || !session) return
    setLoading(true)
    const start = Date.now()
    try {
      const supabase = getSupabase()
      const probe = await runStartupSchemaProbe()
      setSchemaBanner(probe.banner)

      const txCols = transactionListColumns()
      const since = positionFrom(today)
      let txQuery: any = supabase
        .from('transactions')
        .select(txCols)
        .order('transaction_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(500)
      if (since) txQuery = txQuery.gte('transaction_date', since)
      txQuery = excludeVoided(txQuery)

      let goalsQuery: any = supabase.from('goals').select('*').order('created_at', { ascending: true })
      goalsQuery = excludeDrafts(goalsQuery)

      const [
        walletsRes,
        txRes,
        goalsRes,
        debtsRes,
        projectsRes,
        milestonesRes,
        repairsRes,
        mealLogsRes,
        savedMealsRes,
        weightRes,
        foodsRes,
        dietSettingsRes,
        learnRes,
        discRes,
        syncRunsRes,
        settingsRes,
      ] = await Promise.all([
        supabase.from('wallets').select('*').order('created_at', { ascending: true }),
        txQuery,
        goalsQuery,
        supabase.from('debts').select('*').order('created_at', { ascending: true }),
        hasColumn('projects.user_id') ? supabase.from('projects').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
        hasColumn('milestones.user_id') ? supabase.from('milestones').select('*').order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
        hasColumn('repairs.user_id') ? supabase.from('repairs').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
        hasColumn('meal_logs.eaten_on') ? supabase.from('meal_logs').select('*, meal_items(*)').order('eaten_at', { ascending: false }).limit(60) : Promise.resolve({ data: [] }),
        hasColumn('saved_meals.items') ? supabase.from('saved_meals').select('*').order('sort_order', { ascending: true }) : Promise.resolve({ data: [] }),
        hasColumn('weight_logs.weight_kg') ? supabase.from('weight_logs').select('*').order('logged_at', { ascending: false }).limit(30) : Promise.resolve({ data: [] }),
        hasColumn('foods.aliases') ? supabase.from('foods').select('*').order('name', { ascending: true }) : Promise.resolve({ data: [] }),
        hasColumn('diet_settings.meal_split') ? supabase.from('diet_settings').select('*').limit(1).maybeSingle() : Promise.resolve({ data: null }),
        hasColumn('learning_topics.topic_key') ? supabase.from('learning_topics').select('*').order('created_at', { ascending: false }).limit(25) : Promise.resolve({ data: [] }),
        hasColumn('discovered_accounts.status') ? supabase.from('discovered_accounts').select('*').order('first_seen_at', { ascending: false }) : Promise.resolve({ data: [] }),
        hasColumn('sync_runs.job') ? supabase.from('sync_runs').select('*').order('finished_at', { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
        Promise.resolve(supabase.from('user_settings').select('budget_target').limit(1).maybeSingle()).catch(() => ({ data: null })),
      ])

      const fetchedBudget = Number((settingsRes as any)?.data?.budget_target)
      const nextSnapshot: AppDataSnapshot = {
        wallets: (walletsRes.data as unknown as Wallet[]) || [],
        transactions: (txRes.data as unknown as Transaction[]) || [],
        goals: (goalsRes.data as unknown as Goal[]) || [],
        debts: ((debtsRes.data as unknown as Array<Debt & { settled?: boolean }>) || []).filter((d) => !d?.settled),
        projects: (projectsRes.data as any[]) || [],
        milestones: (milestonesRes.data as any[]) || [],
        repairs: (repairsRes.data as any[]) || [],
        mealLogs: (mealLogsRes.data as any[]) || [],
        savedMeals: (savedMealsRes.data as any[]) || [],
        weightLogs: (weightRes.data as any[]) || [],
        foods: (foodsRes.data as any[]) || [],
        dietSettings: dietSettingsRes.data || null,
        learningTopics: (learnRes.data as any[]) || [],
        discoveredAccounts: (discRes.data as any[]) || [],
        syncRuns: (syncRunsRes.data as any[]) || [],
        budgetTarget: Number.isFinite(fetchedBudget) && fetchedBudget > 0 ? fetchedBudget : DEFAULT_BUDGET_TARGET,
      }

      setData(nextSnapshot)
      setOffline(false)
      await cacheSet('snapshot_v1', nextSnapshot)
      await flushOutbox()
      await recordTelemetryEvent('sync_refresh', 'ok', Date.now() - start)
    } catch {
      setOffline(true)
    } finally {
      setLoading(false)
    }
  }, [session, flushOutbox])

  useEffect(() => {
    let mounted = true
    ;(async () => {
      const [cached, bioPref, themePref, cashPref] = await Promise.all([
        cacheGet<AppDataSnapshot>('snapshot_v1'),
        prefGet('biometric_enabled'),
        prefGet('theme_mode'),
        prefGet(`cash_reconciled_${today}`),
      ])
      if (!mounted) return
      if (cached?.data) setData(cached.data)
      if (bioPref === 'true') {
        setBiometricEnabledState(true)
        setBiometricLocked(true)
      }
      if (themePref === 'light' || themePref === 'oled' || themePref === 'dark') {
        setMode(themePref)
      }
      if (cashPref === 'true') setCashReconciledToday(true)
      await outboxRef.current.recoverInflight()
      await reloadOutbox()

      if (isSupabaseConfigured) {
        const { data: sessData } = await getSupabase().auth.getSession()
        if (mounted) {
          setSession(sessData?.session ?? null)
          setAuthReady(true)
        }
      } else {
        setAuthReady(true)
      }
    })()

    if (!isSupabaseConfigured) return () => { mounted = false }

    const { data: authSub } = getSupabase().auth.onAuthStateChange((_evt, newSession) => {
      if (mounted) setSession(newSession ?? null)
    })

    const appStateSub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        flushOutbox().catch(() => {})
      } else if (state === 'background' && biometricEnabledRef.current && sessionRef.current) {
        setBiometricLocked(true)
      }
    })

    return () => {
      mounted = false
      authSub?.subscription?.unsubscribe()
      appStateSub.remove()
    }
  }, [today, reloadOutbox, flushOutbox, setMode])

  useEffect(() => {
    if (session) {
      refresh()
    }
  }, [session, refresh])

  const setBiometricEnabled = useCallback(async (enabled: boolean) => {
    setBiometricEnabledState(enabled)
    await prefSet('biometric_enabled', enabled ? 'true' : 'false')
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    if (!isSupabaseConfigured) {
      return { ok: false, error: 'Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in mobile/.env first.' }
    }
    const { data: res, error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password })
    if (error) return { ok: false, error: error.message }
    setPreviewMode(false)
    setSession(res.session)
    setBiometricLocked(false)
    return { ok: true }
  }, [])

  const signOut = useCallback(async () => {
    if (isSupabaseConfigured && session) {
      await getSupabase().auth.signOut().catch(() => {})
    }
    setSession(null)
    setPreviewMode(false)
    setBiometricLocked(false)
    setData(EMPTY_SNAPSHOT)
    setSchemaBanner(null)
    await cacheRemove('snapshot_v1')
  }, [session])

  const enterPreviewMode = useCallback(() => {
    const sampleSnapshot: AppDataSnapshot = {
      wallets: [
        { id: 'prev-w-gtb', name: 'GTBank', type: 'bank', balance: 385000, is_active: true, source_slug: 'gtbank' },
        { id: 'prev-w-opay', name: 'OPay', type: 'bank', balance: 64500, is_active: true, source_slug: 'opay' },
        { id: 'prev-w-cash', name: 'Cash', type: 'cash', balance: 18000, is_active: true, source_slug: 'cash' },
      ],
      transactions: [
        { id: 'prev-t-1', wallet_id: 'prev-w-gtb', type: 'credit', amount: 420000, category: 'Salary', description: 'Monthly payroll', transaction_date: today, voided: false },
        { id: 'prev-t-2', wallet_id: 'prev-w-opay', type: 'debit', amount: 28500, category: 'Food', description: 'Groceries & lunch', want_or_need: 'need', transaction_date: today, voided: false },
        { id: 'prev-t-3', wallet_id: 'prev-w-opay', type: 'debit', amount: 14000, category: 'Transport', description: 'Uber & fuel', want_or_need: 'need', transaction_date: today, voided: false },
        { id: 'prev-t-4', wallet_id: 'prev-w-gtb', type: 'debit', amount: 18500, category: 'Bills', description: 'Fiber internet & power', want_or_need: 'need', transaction_date: today, voided: false },
      ],
      goals: [
        { id: 'prev-g-1', title: 'Emergency Buffer', metric: 'balance', target_amount: 300000, completed: false },
        { id: 'prev-g-2', title: 'Daily Calories Under 2,200', metric: 'habit', target_amount: 2200, completed: true },
      ],
      debts: [
        { id: 'prev-d-1', name: 'Studio Mic Split', direction: 'i_owe', principal: 90000, amount_paid: 45000, monthly_payment: 22500 },
        { id: 'prev-d-2', name: 'Travel Reimbursement', direction: 'owed_to_me', principal: 35000, amount_paid: 0 },
      ],
      projects: [{ id: 'prev-p-1', title: 'Jare Mainframe Android Launch', status: 'active' }],
      milestones: [{ id: 'prev-m-1', project_id: 'prev-p-1', title: 'Voice & food camera chatbot ready', completed: true }],
      repairs: [{ id: 'prev-r-1', title: 'Service inverter battery', status: 'open', estimated_cost: 25000 }],
      mealLogs: [
        { id: 'prev-meal-1', eaten_on: today, slot: 'breakfast', label: 'Boiled eggs & wheat bread', kcal: 390, protein_g: 20, carbs_g: 46, fat_g: 13, source: 'text' },
        { id: 'prev-meal-2', eaten_on: today, slot: 'lunch', label: 'Jollof rice & grilled chicken', kcal: 750, protein_g: 39, carbs_g: 78, fat_g: 30, source: 'photo' },
      ],
      savedMeals: [
        { id: 'prev-sm-1', name: 'Breakfast Eggs & Oats', items: [{ name: 'Boiled eggs & oats', kcal: 345, protein_g: 19, carbs_g: 34, fat_g: 14 }] },
      ],
      weightLogs: [{ logged_at: today, weight_kg: 76.4 }],
      foods: [],
      dietSettings: { kcal_target: 2200, protein_target_g: 140 },
      learningTopics: [{ id: 'prev-l-1', title: 'Android Kotlin / Expo Bridges', status: 'active' }],
      discoveredAccounts: [],
      syncRuns: [],
      budgetTarget: DEFAULT_BUDGET_TARGET,
    }
    setData(sampleSnapshot)
    setPreviewMode(true)
    setOffline(false)
    setBiometricLocked(false)
  }, [today])

  const queueManualTransaction = useCallback(
    async (input: {
      walletId: string
      type: 'debit' | 'credit'
      amount: number
      category: string
      note?: string
      wantOrNeed?: 'need' | 'want' | null
      debtId?: string | null
    }) => {
      const clientTxId = `MAN-${createUuid()}`
      const payload = {
        p_transaction_id: clientTxId,
        p_wallet_id: input.walletId,
        p_type: input.type,
        p_amount: input.amount,
        p_category: input.category,
        p_note: input.note || null,
        p_want_or_need: input.wantOrNeed || null,
        p_date: today,
        p_time: null,
        p_debt_id: input.debtId || null,
      }

      const optimisticTx: Transaction = {
        id: clientTxId,
        transaction_id: clientTxId,
        wallet_id: input.walletId,
        type: input.type,
        amount: input.amount,
        category: input.category,
        description: input.note || input.category,
        note: input.note || null,
        want_or_need: input.wantOrNeed || null,
        transaction_date: today,
        source: 'manual',
        reviewed: true,
        voided: false,
        debt_id: input.debtId || null,
      }

      setData((prev) => {
        const wallets = prev.wallets.map((w) =>
          w.id === input.walletId
            ? { ...w, balance: Number(w.balance || 0) + (input.type === 'credit' ? input.amount : -input.amount) }
            : w,
        )
        const next = { ...prev, wallets, transactions: [optimisticTx, ...prev.transactions] }
        if (!previewMode) cacheSet('snapshot_v1', next)
        return next
      })

      if (previewMode) {
        haptics.confirm()
        return
      }
      await outboxRef.current.enqueue('rpc:log_manual_transaction', payload, { id: clientTxId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, previewMode, reloadOutbox, flushOutbox],
  )

  const queueWalletTransfer = useCallback(
    async (input: { fromWalletId: string; toWalletId: string; amount: number; note?: string }) => {
      const transferId = `TRF-${createUuid()}`
      const payload = {
        p_transfer_id: transferId,
        p_from_wallet: input.fromWalletId,
        p_to_wallet: input.toWalletId,
        p_amount: input.amount,
        p_debit_category: 'Transfer Out',
        p_credit_category: 'Transfer In',
        p_note: input.note || null,
        p_date: today,
        p_time: null,
      }
      setData((prev) => {
        const wallets = prev.wallets.map((w) => {
          if (w.id === input.fromWalletId) return { ...w, balance: Number(w.balance || 0) - input.amount }
          if (w.id === input.toWalletId) return { ...w, balance: Number(w.balance || 0) + input.amount }
          return w
        })
        const next = { ...prev, wallets }
        if (!previewMode) cacheSet('snapshot_v1', next)
        return next
      })
      if (previewMode) {
        haptics.confirm()
        return
      }
      await outboxRef.current.enqueue('rpc:log_wallet_transfer', payload, { id: transferId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, previewMode, reloadOutbox, flushOutbox],
  )

  const queueTransactionCorrection = useCallback(
    async (tx: Transaction, patch: Partial<Transaction>) => {
      const merged = { ...tx, ...patch }
      setData((prev) => {
        const next = {
          ...prev,
          transactions: prev.transactions.map((t) => (t.id === tx.id ? merged : t)),
        }
        if (!previewMode) cacheSet('snapshot_v1', next)
        return next
      })
      if (previewMode) {
        if (merged.voided) haptics.warn()
        else haptics.confirm()
        return
      }
      await outboxRef.current.enqueue('rpc:correct_transaction', {
        p_id: tx.id,
        p_type: merged.type,
        p_amount: merged.amount,
        p_date: merged.transaction_date,
        p_category: merged.category,
        p_note: merged.note ?? null,
        p_want_or_need: merged.want_or_need ?? null,
        p_voided: Boolean(merged.voided),
      })
      await reloadOutbox()
      if (merged.voided) haptics.warn()
      else haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [previewMode, reloadOutbox, flushOutbox],
  )

  const queueGoalToggle = useCallback(
    async (goal: Goal) => {
      const completed = !goal.completed
      setData((prev) => ({
        ...prev,
        goals: prev.goals.map((g) => (g.id === goal.id ? { ...g, completed } : g)),
      }))
      if (previewMode) {
        haptics.tick()
        return
      }
      await outboxRef.current.enqueue('table:goals_toggle', { id: goal.id, completed })
      await reloadOutbox()
      haptics.tick()
      flushOutbox().catch(() => {})
    },
    [previewMode, reloadOutbox, flushOutbox],
  )

  const queueMilestoneToggle = useCallback(
    async (milestone: any) => {
      const completed = !milestone.completed
      setData((prev) => ({
        ...prev,
        milestones: prev.milestones.map((m) => (m.id === milestone.id ? { ...m, completed } : m)),
      }))
      if (previewMode) {
        haptics.tick()
        return
      }
      await outboxRef.current.enqueue('table:projects_toggle', { id: milestone.id, completed })
      await reloadOutbox()
      haptics.tick()
      flushOutbox().catch(() => {})
    },
    [previewMode, reloadOutbox, flushOutbox],
  )

  const queueRepairStatus = useCallback(
    async (repair: any, nextStatus: string) => {
      setData((prev) => ({
        ...prev,
        repairs: prev.repairs.map((r) => (r.id === repair.id ? { ...r, status: nextStatus } : r)),
      }))
      if (previewMode) {
        haptics.confirm()
        return
      }
      await outboxRef.current.enqueue('table:repairs_status', { id: repair.id, status: nextStatus })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [previewMode, reloadOutbox, flushOutbox],
  )

  const queueSavedMealLog = useCallback(
    async (savedMeal: any, slot: string) => {
      const clientId = `MEAL-${createUuid()}`
      const items = Array.isArray(savedMeal.items) ? savedMeal.items : []
      const sumField = (k: string, alt?: string) =>
        items.reduce((acc: number, it: any) => acc + (Number(it?.[k] ?? (alt ? it?.[alt] : 0)) || 0), 0)
      const kcal = Number(savedMeal.kcal ?? sumField('kcal', 'calories')) || 0
      const protein_g = Number(savedMeal.protein_g ?? sumField('protein_g')) || 0
      const carbs_g = Number(savedMeal.carbs_g ?? sumField('carbs_g')) || 0
      const fat_g = Number(savedMeal.fat_g ?? sumField('fat_g')) || 0
      const optimisticMeal = {
        id: clientId,
        eaten_on: today,
        slot,
        meal_slot: slot,
        label: savedMeal.name || 'Logged Meal',
        kcal,
        protein_g,
        carbs_g,
        fat_g,
        source: savedMeal.source || 'saved',
      }
      setData((prev) => {
        const next = { ...prev, mealLogs: [optimisticMeal, ...prev.mealLogs] }
        if (!previewMode) cacheSet('snapshot_v1', next)
        return next
      })
      if (previewMode) {
        haptics.confirm()
        return
      }
      const payload = {
        p_client_id: clientId,
        p_slot: slot,
        p_source: savedMeal.source || 'saved',
        p_label: savedMeal.name,
        p_items: items,
        p_eaten_on: today,
      }
      await outboxRef.current.enqueue('rpc:log_diet_meal', payload, { id: clientId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, previewMode, reloadOutbox, flushOutbox],
  )

  const queueWeightLog = useCallback(
    async (weightKg: number, date = today) => {
      const payload = {
        user_id: session?.user?.id,
        logged_at: date,
        weight_kg: weightKg,
      }
      setData((prev) => ({
        ...prev,
        weightLogs: [{ logged_at: date, weight_kg: weightKg }, ...prev.weightLogs.filter((w) => w.logged_at !== date)],
      }))
      if (previewMode) {
        haptics.confirm()
        return
      }
      await outboxRef.current.enqueue('table:weight_logs', payload)
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, previewMode, session, reloadOutbox, flushOutbox],
  )

  const queueSmsAlert = useCallback(
    async (text: string, sender = 'mobile') => {
      if (previewMode) {
        haptics.tick()
        return
      }
      await outboxRef.current.enqueue('edge:ingest-mobile-alert', { text, sender })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [previewMode, reloadOutbox, flushOutbox],
  )

  const markCashReconciled = useCallback(async () => {
    setCashReconciledToday(true)
    await prefSet(`cash_reconciled_${today}`, 'true')
    haptics.confirm()
  }, [today])

  const position = useMemo(
    () =>
      monthPosition({
        wallets: data.wallets,
        rows: data.transactions,
        goals: data.goals,
        budgetTarget: data.budgetTarget,
        today,
      }),
    [data.wallets, data.transactions, data.goals, data.budgetTarget, today],
  )

  const netWorthSummary = useMemo(
    () =>
      netPosition({
        netWorth: position.netWorth,
        debts: data.debts,
        linkedRows: data.transactions.filter((t) => Boolean(t.debt_id)),
      }),
    [position.netWorth, data.debts, data.transactions],
  )

  const pendingCount = useMemo(
    () => outboxRows.filter((r) => r.status === 'pending' || r.status === 'inflight' || r.status === 'failed_perm').length,
    [outboxRows],
  )

  const openQuickLog = useCallback((preset?: { debt?: Debt | null } | null) => {
    setQuickLogPreset(preset ?? null)
    setQuickLogOpen(true)
    haptics.tick()
  }, [])

  const closeQuickLog = useCallback(() => {
    setQuickLogOpen(false)
    setQuickLogPreset(null)
  }, [])

  return (
    <AppContext.Provider
      value={{
        session,
        previewMode,
        enterPreviewMode,
        authReady,
        biometricLocked,
        setBiometricLocked,
        biometricEnabled,
        setBiometricEnabled,
        data,
        today,
        loading,
        offline,
        schemaBanner,
        outboxRows,
        pendingCount,
        quickLogOpen,
        quickLogPreset,
        openQuickLog,
        closeQuickLog,
        refresh,
        flushOutbox,
        signIn,
        signOut,
        queueManualTransaction,
        queueWalletTransfer,
        queueTransactionCorrection,
        queueGoalToggle,
        queueMilestoneToggle,
        queueRepairStatus,
        queueSavedMealLog,
        queueWeightLog,
        queueSmsAlert,
        cashReconciledToday,
        markCashReconciled,
        position,
        netWorthSummary,
      }}
    >
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
