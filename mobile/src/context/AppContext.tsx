import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { localDay } from '@jare/core/diet/totals.js'
import { monthPosition, netPosition, DEFAULT_BUDGET_TARGET } from '@jare/core/position.js'
import { transactionListColumns, excludeVoided, excludeDrafts } from '@jare/core/queries.js'
import { hasColumn } from '@jare/core/schema.js'
import { getSupabase, isSupabaseConfigured, runStartupSchemaProbe } from '../lib/supabase'
import { cacheGet, cacheSet, createSqliteOutboxStore, prefGet, prefSet } from '../lib/sqlite'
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
      let txQuery: any = supabase
        .from('transactions')
        .select(txCols)
        .order('transaction_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200)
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
      ])

      const nextSnapshot: AppDataSnapshot = {
        wallets: (walletsRes.data as unknown as Wallet[]) || [],
        transactions: (txRes.data as unknown as Transaction[]) || [],
        goals: (goalsRes.data as unknown as Goal[]) || [],
        debts: (debtsRes.data as unknown as Debt[]) || [],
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
        budgetTarget: DEFAULT_BUDGET_TARGET,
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
    setSession(res.session)
    setBiometricLocked(false)
    return { ok: true }
  }, [])

  const signOut = useCallback(async () => {
    if (isSupabaseConfigured) {
      await getSupabase().auth.signOut().catch(() => {})
    }
    setSession(null)
    setBiometricLocked(false)
  }, [])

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
        cacheSet('snapshot_v1', next)
        return next
      })

      await outboxRef.current.enqueue('rpc:log_manual_transaction', payload, { id: clientTxId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, reloadOutbox, flushOutbox],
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
        cacheSet('snapshot_v1', next)
        return next
      })
      await outboxRef.current.enqueue('rpc:log_wallet_transfer', payload, { id: transferId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, reloadOutbox, flushOutbox],
  )

  const queueTransactionCorrection = useCallback(
    async (tx: Transaction, patch: Partial<Transaction>) => {
      const merged = { ...tx, ...patch }
      setData((prev) => {
        const next = {
          ...prev,
          transactions: prev.transactions.map((t) => (t.id === tx.id ? merged : t)),
        }
        cacheSet('snapshot_v1', next)
        return next
      })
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
    [reloadOutbox, flushOutbox],
  )

  const queueGoalToggle = useCallback(
    async (goal: Goal) => {
      const completed = !goal.completed
      setData((prev) => ({
        ...prev,
        goals: prev.goals.map((g) => (g.id === goal.id ? { ...g, completed } : g)),
      }))
      await outboxRef.current.enqueue('table:goals_toggle', { id: goal.id, completed })
      await reloadOutbox()
      haptics.tick()
      flushOutbox().catch(() => {})
    },
    [reloadOutbox, flushOutbox],
  )

  const queueMilestoneToggle = useCallback(
    async (milestone: any) => {
      const completed = !milestone.completed
      setData((prev) => ({
        ...prev,
        milestones: prev.milestones.map((m) => (m.id === milestone.id ? { ...m, completed } : m)),
      }))
      await outboxRef.current.enqueue('table:projects_toggle', { id: milestone.id, completed })
      await reloadOutbox()
      haptics.tick()
      flushOutbox().catch(() => {})
    },
    [reloadOutbox, flushOutbox],
  )

  const queueRepairStatus = useCallback(
    async (repair: any, nextStatus: string) => {
      setData((prev) => ({
        ...prev,
        repairs: prev.repairs.map((r) => (r.id === repair.id ? { ...r, status: nextStatus } : r)),
      }))
      await outboxRef.current.enqueue('table:repairs_status', { id: repair.id, status: nextStatus })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [reloadOutbox, flushOutbox],
  )

  const queueSavedMealLog = useCallback(
    async (savedMeal: any, slot: string) => {
      const clientId = `MEAL-${createUuid()}`
      const payload = {
        p_client_id: clientId,
        p_slot: slot,
        p_source: 'saved',
        p_label: savedMeal.name,
        p_items: savedMeal.items || [],
        p_eaten_on: today,
      }
      await outboxRef.current.enqueue('rpc:log_diet_meal', payload, { id: clientId })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, reloadOutbox, flushOutbox],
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
      await outboxRef.current.enqueue('table:weight_logs', payload)
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [today, session, reloadOutbox, flushOutbox],
  )

  const queueSmsAlert = useCallback(
    async (text: string, sender = 'mobile') => {
      await outboxRef.current.enqueue('edge:ingest-mobile-alert', { text, sender })
      await reloadOutbox()
      haptics.confirm()
      flushOutbox().catch(() => {})
    },
    [reloadOutbox, flushOutbox],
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
