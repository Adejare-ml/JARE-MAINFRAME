import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import * as ImagePicker from 'expo-image-picker'
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator'
import * as Speech from 'expo-speech'
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition'
import { askContext } from '@jare/core/nlQuery.js'
import { localHour, slotForHour } from '@jare/core/diet/totals.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { callAnalyzeMeal, callAskQuestion } from '../lib/broker'
import {
  answerMoneyQuestionLocally,
  estimateCaloriesLocally,
  formatApiAnswerForSpeech,
  nairaForSpeech,
  type ChatFigure,
  type EstimatedFoodItem,
} from '../lib/chatbot'
import { haptics } from '../lib/haptics'
import { Button } from '../components/ui/Button'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  spokenText?: string
  title?: string
  imageUri?: string
  figures?: ChatFigure[]
  mealEstimate?: {
    label: string
    slot: string
    totalCalories: number
    proteinG: number
    carbsG: number
    fatG: number
    items: EstimatedFoodItem[]
    logged?: boolean
  }
}

const QUICK_PROMPTS = [
  { id: 'safe', label: 'Safe to spend?' },
  { id: 'food-spend', label: 'Spent on food?' },
  { id: 'debts', label: 'My debts?' },
  { id: 'calories', label: 'Calories today?' },
  { id: 'jollof', label: 'Calories in jollof rice & chicken' },
]

export function AskScreen() {
  const { palette } = useTheme()
  const { data, today, session, previewMode, queueSavedMealLog } = useApp()
  const listRef = useRef<FlatList<ChatMessage>>(null)

  const [input, setInput] = useState('')
  const inputRef = useRef('')
  inputRef.current = input
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [narrationOn, setNarrationOn] = useState(true)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [pendingPhotoNote, setPendingPhotoNote] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome-1',
      role: 'assistant',
      title: 'Voice & Meal Assistant',
      text: 'Ask any money question by typing or tapping Mic ("How much did I spend on food?", "What is safe to spend?"), or tap Camera / Gallery to show what you are eating for a rough calorie estimate.',
      spokenText: 'Ready. Ask a money question or show me your meal to estimate calories.',
    },
  ])

  const ctx = useMemo(
    () =>
      askContext({
        wallets: data.wallets,
        transactions: data.transactions,
        goals: data.goals,
        debts: data.debts,
        linkedRows: data.transactions.filter((t) => Boolean(t.debt_id)),
        budgetTarget: data.budgetTarget,
        today,
      }),
    [data.wallets, data.transactions, data.goals, data.debts, data.budgetTarget, today],
  )

  const currentSlot = slotForHour(localHour())

  const speakOut = useCallback(
    async (text?: string) => {
      if (!narrationOn || !text) return
      try {
        await Speech.stop()
        Speech.speak(text, {
          language: 'en-NG',
          rate: 0.98,
          onStart: () => setIsSpeaking(true),
          onDone: () => setIsSpeaking(false),
          onStopped: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        })
      } catch {
        setIsSpeaking(false)
      }
    },
    [narrationOn],
  )

  const stopSpeaking = useCallback(async () => {
    await Speech.stop().catch(() => {})
    setIsSpeaking(false)
  }, [])

  useEffect(() => {
    return () => {
      Speech.stop().catch(() => {})
      try {
        ExpoSpeechRecognitionModule.abort()
      } catch {
        // Ignore cleanup errors when native speech recognizer is idle
      }
    }
  }, [])

  const appendMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg])
  }, [])

  const runCalorieEstimateFromText = useCallback(
    (description: string, imageUri?: string) => {
      const est = estimateCaloriesLocally(description, data.foods, currentSlot)
      if (est.matched) {
        setPendingPhotoNote(false)
        const reply: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          title: 'Rough Calorie Estimate',
          text: est.summaryText,
          spokenText: est.spokenText,
          imageUri,
          mealEstimate: {
            label: description.trim().slice(0, 48),
            slot: currentSlot,
            totalCalories: est.total_calories,
            proteinG: est.protein_g,
            carbsG: est.carbs_g,
            fatG: est.fat_g,
            items: est.items,
            logged: false,
          },
        }
        appendMessage(reply)
        haptics.confirm()
        speakOut(est.spokenText)
        return
      }
      const fallback: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        title: 'Calorie Estimate',
        text: est.summaryText,
        spokenText: est.spokenText,
      }
      appendMessage(fallback)
      speakOut(est.spokenText)
    },
    [data.foods, currentSlot, appendMessage, speakOut],
  )

  const sendQuestion = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim()
      if (!trimmed || busy) return
      setInput('')
      appendMessage({ id: `u-${Date.now()}`, role: 'user', text: trimmed })

      const lower = trimmed.toLowerCase()
      const looksLikeMealEstimate =
        pendingPhotoNote ||
        /(calorie|calories|kcal|estimate|what am i eating|how many cal|i am eating|i'm eating|i just ate|eating\b|plate of)/.test(
          lower,
        )

      if (looksLikeMealEstimate && !/(how many calories today|calories today|calories left|how much.*spend|spent)/.test(lower)) {
        const cleaned = trimmed.replace(/^(calories in|estimate calories in|estimate|i am eating|i'm eating|i ate|for)\s+/i, '')
        runCalorieEstimateFromText(cleaned || trimmed)
        return
      }

      // 1. Instant local @jare/core answer first
      const local = answerMoneyQuestionLocally(trimmed, {
        ctx,
        mealLogs: data.mealLogs,
        dietSettings: data.dietSettings,
        today,
      })
      if (local.matched && local.text) {
        const reply: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          title: local.title,
          text: local.text,
          spokenText: local.spokenText,
          figures: local.figures,
        }
        appendMessage(reply)
        haptics.confirm()
        speakOut(local.spokenText)
        return
      }

      // 2. Fall back to ask-question Edge Function when signed in online
      if (!session || previewMode) {
        const hintMsg =
          'Try asking "How much did I spend on food?", "Safe to spend?", "My debts?", or "Calories in 2 boiled eggs and bread". Full open-ended cloud Q&A requires signing into Supabase.'
        appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Offline Assistant', text: hintMsg, spokenText: hintMsg })
        speakOut(hintMsg)
        return
      }

      setBusy(true)
      const res = await callAskQuestion(trimmed, { today })
      setBusy(false)

      if (res.ok && res.data) {
        const payload = ((res.data as any).result ?? (res.data as any)) as Record<string, any>
        if (typeof payload.answer === 'string') {
          appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Mainframe Answer', text: payload.answer, spokenText: payload.answer })
          speakOut(payload.answer)
        } else {
          const formatted = formatApiAnswerForSpeech(payload)
          appendMessage({
            id: `a-${Date.now()}`,
            role: 'assistant',
            title: 'Mainframe Answer',
            text: formatted.text,
            spokenText: formatted.spokenText,
            figures: formatted.figures,
          })
          speakOut(formatted.spokenText)
        }
      } else {
        const errMsg = res.reason || 'Could not reach the cloud question service right now.'
        appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Unavailable', text: errMsg, spokenText: errMsg })
        speakOut(errMsg)
      }
    },
    [busy, pendingPhotoNote, ctx, data.mealLogs, data.dietSettings, today, session, previewMode, appendMessage, runCalorieEstimateFromText, speakOut],
  )

  useSpeechRecognitionEvent('start', () => setListening(true))
  useSpeechRecognitionEvent('end', () => setListening(false))
  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results?.[0]?.transcript || ''
    if (transcript) setInput(transcript)
    if (event.isFinal && transcript.trim()) {
      setListening(false)
      sendQuestion(transcript)
    }
  })
  useSpeechRecognitionEvent('error', (event) => {
    setListening(false)
    if (event.error === 'aborted') return
    if (event.error === 'no-speech') {
      appendMessage({
        id: `a-${Date.now()}`,
        role: 'assistant',
        title: 'No Speech Heard',
        text: 'Nothing came through the microphone. Tap Mic again when ready, or type below.',
      })
      return
    }
    const msg =
      event.error === 'service-not-allowed'
        ? 'Speech recognition service is not available on this Android device or emulator. Type your question below instead.'
        : `Voice input stopped: ${event.message || event.error}`
    appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Voice Input', text: msg, spokenText: msg })
  })

  const toggleVoiceInput = async () => {
    haptics.tick()
    if (listening) {
      ExpoSpeechRecognitionModule.stop()
      setListening(false)
      return
    }
    await stopSpeaking()
    try {
      const available = ExpoSpeechRecognitionModule.isRecognitionAvailable()
      if (!available) {
        const msg = 'No speech recognition service found on this Android device/emulator. Install Google App or type below.'
        appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Voice Unavailable', text: msg, spokenText: msg })
        speakOut(msg)
        return
      }
      const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync()
      if (!perm.granted) {
        appendMessage({
          id: `a-${Date.now()}`,
          role: 'assistant',
          title: 'Microphone Permission',
          text: 'Allow microphone permission in Android settings to ask questions by voice.',
        })
        return
      }
      ExpoSpeechRecognitionModule.start({
        lang: 'en-NG',
        interimResults: true,
        continuous: false,
      })
    } catch (err: any) {
      setListening(false)
      appendMessage({
        id: `a-${Date.now()}`,
        role: 'assistant',
        title: 'Voice Input',
        text: err?.message || 'Could not start speech recognizer on this device.',
      })
    }
  }

  const analyzeMealAsset = useCallback(
    async (asset: ImagePicker.ImagePickerAsset) => {
      const note = inputRef.current.trim()
      if (note) setInput('')

      appendMessage({
        id: `u-img-${Date.now()}`,
        role: 'user',
        text: note || 'What am I eating? Estimate the calories.',
        imageUri: asset.uri,
      })

      if (session && !previewMode && (asset.uri || asset.base64)) {
        setBusy(true)
        const now = new Date()
        const localTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
        let imageMain = asset.base64 || ''
        let imageSmall: string | undefined
        if (asset.uri) {
          try {
            const [fullResized, thumbResized] = await Promise.all([
              manipulateAsync(asset.uri, [{ resize: { width: 1024 } }], {
                compress: 0.72,
                format: SaveFormat.JPEG,
                base64: true,
              }),
              manipulateAsync(asset.uri, [{ resize: { width: 640 } }], {
                compress: 0.6,
                format: SaveFormat.JPEG,
                base64: true,
              }),
            ])
            if (fullResized.base64) imageMain = fullResized.base64
            if (thumbResized.base64) imageSmall = thumbResized.base64
          } catch {
            // Fall back to original asset.base64 if manipulator fails on unsupported URI
          }
        }
        const res = await callAnalyzeMeal({
          image: imageMain,
          imageSmall,
          mime: 'image/jpeg',
          text: note || undefined,
          mealType: currentSlot === 'snacks' ? 'snack' : currentSlot,
          localTime,
        })
        setBusy(false)

        if (res.ok && res.data?.analysis) {
          const analysis = res.data.analysis
          const items: EstimatedFoodItem[] = (analysis.items || []).map((i) => ({
            name: i.name,
            grams: Number(i.grams || 100),
            calories: Math.round(Number(i.calories || 0)),
            protein_g: Number(i.protein_g || 0),
            carbs_g: Number(i.carbs_g || 0),
            fat_g: Number(i.fat_g || 0),
            confidence: (i.confidence as 'high' | 'medium' | 'low') || 'medium',
            note: i.note ?? null,
          }))
          const p = Math.round(items.reduce((s, i) => s + i.protein_g, 0))
          const c = Math.round(items.reduce((s, i) => s + i.carbs_g, 0))
          const f = Math.round(items.reduce((s, i) => s + i.fat_g, 0))
          const total = Math.round(analysis.total_calories || 0)
          const dishList = items.map((i) => i.name).join(', ') || 'meal photo'
          const summary = analysis.is_food
            ? `Rough estimate (${res.data.provider || 'vision'}): about ${total} kcal (${p}g protein · ${c}g carbs · ${f}g fat).`
            : 'No food was clearly detected in that photo.'
          const spoken = analysis.is_food
            ? `Rough estimate for ${dishList}: about ${total} calories, with ${p} grams of protein.`
            : 'I could not spot any food in that photo.'

          haptics.confirm()
          appendMessage({
            id: `a-img-${Date.now()}`,
            role: 'assistant',
            title: 'AI Vision Estimate',
            text: analysis.advice ? `${summary}\n${analysis.advice}` : summary,
            spokenText: spoken,
            mealEstimate: analysis.is_food
              ? {
                  label: dishList.slice(0, 48),
                  slot: currentSlot,
                  totalCalories: total,
                  proteinG: p,
                  carbsG: c,
                  fatG: f,
                  items,
                  logged: false,
                }
              : undefined,
          })
          speakOut(spoken)
          return
        }
      }

      if (note) {
        runCalorieEstimateFromText(note)
        return
      }

      setPendingPhotoNote(true)
      const promptMsg =
        'Photo attached. Full camera AI runs once signed into Supabase with an analyze-meal key — tell or type what dish is in the photo (e.g. "jollof rice and chicken") for an instant rough calorie estimate.'
      appendMessage({
        id: `a-img-${Date.now()}`,
        role: 'assistant',
        title: 'Describe What You Are Eating',
        text: promptMsg,
        spokenText: 'Photo attached. Tell me or type what food is on your plate for an instant calorie estimate.',
      })
      speakOut('Photo attached. Tell me or type what food is on your plate for an instant calorie estimate.')
    },
    [session, previewMode, currentSlot, appendMessage, runCalorieEstimateFromText, speakOut],
  )

  useEffect(() => {
    ImagePicker.getPendingResultAsync?.()
      .then((pending) => {
        if (pending && 'canceled' in pending && !pending.canceled && pending.assets?.[0]) {
          analyzeMealAsset(pending.assets[0])
        }
      })
      .catch(() => {})
  }, [analyzeMealAsset])

  const pickMealPhoto = async (source: 'camera' | 'gallery') => {
    haptics.tick()
    await stopSpeaking()
    try {
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync()
        if (!perm.granted) {
          appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Camera Permission', text: 'Allow camera access to snap your meal.' })
          return
        }
        const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], base64: true, quality: 0.6 })
        if (!res.canceled && res.assets?.[0]) await analyzeMealAsset(res.assets[0])
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync()
        if (!perm.granted) {
          appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Photo Permission', text: 'Allow photo access to select a meal picture.' })
          return
        }
        const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.6 })
        if (!res.canceled && res.assets?.[0]) await analyzeMealAsset(res.assets[0])
      }
    } catch (err: any) {
      appendMessage({ id: `a-${Date.now()}`, role: 'assistant', title: 'Photo Error', text: err?.message || 'Could not capture meal photo.' })
    }
  }

  const handleLogEstimatedMeal = async (msgId: string, est: NonNullable<ChatMessage['mealEstimate']>) => {
    await queueSavedMealLog(
      {
        name: est.label,
        kcal: est.totalCalories,
        protein_g: est.proteinG,
        carbs_g: est.carbsG,
        fat_g: est.fatG,
        source: 'photo',
        items: est.items.map((i) => ({
          name: i.name,
          grams: i.grams,
          kcal: i.calories,
          protein_g: i.protein_g,
          carbs_g: i.carbs_g,
          fat_g: i.fat_g,
        })),
      },
      est.slot,
    )
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId && m.mealEstimate ? { ...m, mealEstimate: { ...m.mealEstimate, logged: true } } : m)),
    )
    speakOut(`Logged ${est.label}, about ${est.totalCalories} calories.`)
  }

  return (
    <SafeAreaView edges={['bottom']} style={[styles.root, { backgroundColor: palette.background }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={84}>
        {/* Status & Narration Bar */}
        <View style={[styles.topStrip, { backgroundColor: palette.card, borderBottomColor: palette.border }]}>
          <Pressable
            onPress={() => {
              const next = !narrationOn
              setNarrationOn(next)
              if (!next) stopSpeaking()
              haptics.tick()
            }}
            accessibilityRole="button"
            accessibilityLabel={narrationOn ? 'Mute voice narration' : 'Enable voice narration'}
            style={({ pressed }) => [styles.stripBtn, { borderColor: palette.border, transform: [{ scale: pressed ? 0.97 : 1 }] }]}
          >
            <Ionicons name={narrationOn ? 'volume-high-outline' : 'volume-mute-outline'} size={18} color={narrationOn ? palette.accent : palette.muted} />
            <Text style={[TYPE_SCALE.bodySm, { color: palette.foreground, fontWeight: '600' }]}>
              {narrationOn ? 'Narration On' : 'Muted'}
            </Text>
          </Pressable>

          {isSpeaking ? (
            <Pressable
              onPress={stopSpeaking}
              accessibilityRole="button"
              accessibilityLabel="Stop narration"
              style={({ pressed }) => [styles.stripBtn, { borderColor: palette.danger, transform: [{ scale: pressed ? 0.97 : 1 }] }]}
            >
              <Ionicons name="stop-circle-outline" size={18} color={palette.danger} />
              <Text style={[TYPE_SCALE.bodySm, { color: palette.danger, fontWeight: '600' }]}>Stop Voice</Text>
            </Pressable>
          ) : (
            <Text style={[TYPE_SCALE.data, { color: palette.muted }]}>
              {previewMode ? 'Demo Mode' : `Safe ${nairaForSpeech(ctx.position?.safeToSpend)}`}
            </Text>
          )}
        </View>

        {/* Quick Prompts */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.chipBar, { borderBottomColor: palette.border }]} contentContainerStyle={styles.chipContent}>
          {QUICK_PROMPTS.map((q) => (
            <Pressable
              key={q.id}
              onPress={() => sendQuestion(q.label)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.chip,
                { backgroundColor: palette.surface2, borderColor: palette.border, transform: [{ scale: pressed ? 0.97 : 1 }] },
              ]}
            >
              <Text style={[TYPE_SCALE.bodySm, { color: palette.foreground }]}>{q.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Conversation Timeline */}
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          contentContainerStyle={styles.thread}
          renderItem={({ item }) => {
            const isUser = item.role === 'user'
            return (
              <View
                style={[
                  styles.bubble,
                  isUser
                    ? [styles.userBubble, { backgroundColor: palette.surface2, borderColor: palette.accent }]
                    : [styles.assistantBubble, { backgroundColor: palette.card, borderColor: palette.border }],
                ]}
              >
                <View style={styles.bubbleHeader}>
                  <Text style={[TYPE_SCALE.label, { color: isUser ? palette.accent : palette.muted }]}>
                    {isUser ? 'YOU' : item.title || 'ASSISTANT'}
                  </Text>
                  {!isUser && item.spokenText ? (
                    <Pressable
                      onPress={() => speakOut(item.spokenText)}
                      accessibilityRole="button"
                      accessibilityLabel="Read answer aloud"
                      style={styles.replayBtn}
                    >
                      <Ionicons name="volume-medium-outline" size={18} color={palette.accent} />
                    </Pressable>
                  ) : null}
                </View>

                {item.imageUri ? <Image source={{ uri: item.imageUri }} style={styles.mealThumb} resizeMode="cover" /> : null}

                <Text style={[TYPE_SCALE.body, { color: palette.foreground }]}>{item.text}</Text>

                {item.figures && item.figures.length > 0 ? (
                  <View style={[styles.figureBox, { borderTopColor: palette.border }]}>
                    {item.figures.map((fig, idx) => (
                      <View key={`${fig.label}-${idx}`} style={styles.figureRow}>
                        <Text style={[TYPE_SCALE.bodySm, { color: palette.muted }]}>{fig.label}</Text>
                        <Text style={[TYPE_SCALE.heading, { color: palette.foreground, fontVariant: ['tabular-nums'] }]}>{fig.value}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {item.mealEstimate ? (
                  <View style={[styles.figureBox, { borderTopColor: palette.border }]}>
                    {item.mealEstimate.items.map((food, idx) => (
                      <View key={`${food.name}-${idx}`} style={styles.figureRow}>
                        <Text style={[TYPE_SCALE.bodySm, { color: palette.muted, flex: 1 }]}>{food.name}</Text>
                        <Text style={[TYPE_SCALE.data, { color: palette.foreground, fontVariant: ['tabular-nums'] }]}>
                          ~{food.calories} kcal
                        </Text>
                      </View>
                    ))}
                    <View style={styles.logActionRow}>
                      <Button
                        title={item.mealEstimate.logged ? 'Logged to Today' : `Log Meal (${item.mealEstimate.totalCalories} kcal)`}
                        variant={item.mealEstimate.logged ? 'secondary' : 'primary'}
                        size="sm"
                        disabled={Boolean(item.mealEstimate.logged)}
                        onPress={() => handleLogEstimatedMeal(item.id, item.mealEstimate!)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            )
          }}
        />

        {/* Composer Bar (Voice + Camera + Gallery + Text + Send) */}
        <View style={[styles.composerWrap, { backgroundColor: palette.card, borderTopColor: palette.border }]}>
          <Pressable
            onPress={toggleVoiceInput}
            accessibilityRole="button"
            accessibilityLabel={listening ? 'Stop voice listening' : 'Ask by voice'}
            style={({ pressed }) => [
              styles.iconAction,
              {
                backgroundColor: listening ? palette.danger : palette.surface2,
                borderColor: listening ? palette.danger : palette.border,
                transform: [{ scale: pressed ? 0.96 : 1 }],
              },
            ]}
          >
            <Ionicons name={listening ? 'mic' : 'mic-outline'} size={22} color={listening ? palette.onAccent : palette.accent} />
          </Pressable>

          <Pressable
            onPress={() => pickMealPhoto('camera')}
            accessibilityRole="button"
            accessibilityLabel="Take meal photo for calorie estimate"
            style={({ pressed }) => [
              styles.iconAction,
              { backgroundColor: palette.surface2, borderColor: palette.border, transform: [{ scale: pressed ? 0.96 : 1 }] },
            ]}
          >
            <Ionicons name="camera-outline" size={22} color={palette.foreground} />
          </Pressable>

          <Pressable
            onPress={() => pickMealPhoto('gallery')}
            accessibilityRole="button"
            accessibilityLabel="Choose meal photo from gallery"
            style={({ pressed }) => [
              styles.iconAction,
              { backgroundColor: palette.surface2, borderColor: palette.border, transform: [{ scale: pressed ? 0.96 : 1 }] },
            ]}
          >
            <Ionicons name="image-outline" size={22} color={palette.foreground} />
          </Pressable>

          <TextInput
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => sendQuestion(input)}
            returnKeyType="send"
            placeholder={listening ? 'Listening...' : pendingPhotoNote ? 'Name the dish in your photo...' : 'Ask amount or name meal...'}
            placeholderTextColor={palette.hint}
            style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
          />

          <Pressable
            onPress={() => sendQuestion(input)}
            disabled={busy || !input.trim()}
            accessibilityRole="button"
            accessibilityLabel="Send question"
            style={({ pressed }) => [
              styles.sendBtn,
              {
                backgroundColor: palette.accent,
                opacity: busy || !input.trim() ? 0.45 : pressed ? 0.85 : 1,
                transform: [{ scale: pressed ? 0.96 : 1 }],
              },
            ]}
          >
            {busy ? <ActivityIndicator size="small" color={palette.onAccent} /> : <Ionicons name="arrow-up" size={22} color={palette.onAccent} />}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  topStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.gutter,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  stripBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: RADIUS.control,
  },
  chipBar: { maxHeight: 60, borderBottomWidth: 1 },
  chipContent: { paddingHorizontal: SPACING.gutter, paddingVertical: 8, gap: 8, alignItems: 'center' },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderRadius: RADIUS.full,
    justifyContent: 'center',
  },
  thread: { padding: SPACING.gutter, gap: 12, paddingBottom: 20 },
  bubble: {
    borderWidth: 1,
    borderRadius: RADIUS.panel,
    padding: 12,
    gap: 8,
  },
  userBubble: { marginLeft: 32 },
  assistantBubble: { marginRight: 16 },
  bubbleHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  replayBtn: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  mealThumb: { width: '100%', height: 170, borderRadius: RADIUS.control },
  figureBox: { borderTopWidth: 1, paddingTop: 8, gap: 6 },
  figureRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  logActionRow: { paddingTop: 6 },
  composerWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  iconAction: {
    width: SPACING.targetSize,
    height: SPACING.targetSize,
    borderRadius: RADIUS.control,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    ...TYPE_SCALE.bodySm,
    flex: 1,
    minHeight: SPACING.targetSize,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sendBtn: {
    width: SPACING.targetSize,
    height: SPACING.targetSize,
    borderRadius: RADIUS.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
