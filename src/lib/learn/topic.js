/**
 * Learn: the topic the owner typed, checked and given a cache key.
 *
 * Pure, so the learn edge function (supabase/functions/learn) and the page
 * share it, and it loads under plain Node (CI checks it).
 */

export const TOPIC_LIMITS = Object.freeze({ min: 2, max: 120 })

/** Whitespace collapsed, control characters and angle brackets dropped. */
export function cleanTopic(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The cache key: lower case, punctuation gone except the symbols that
 * change a topic (C++, C#, F#), letters outside ASCII kept.
 */
export function topicKey(topic) {
  return cleanTopic(topic)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#.\- ]/gu, ' ')
    .replace(/(^|\s)[.-]+|[.-]+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @returns {{ok: true, topic: string, key: string} | {ok: false, reason: string}}
 */
export function checkTopic(raw) {
  const topic = cleanTopic(raw)
  if (topic.length > TOPIC_LIMITS.max) return { ok: false, reason: `Keep the topic to ${TOPIC_LIMITS.max} characters or fewer.` }
  const key = topicKey(topic)
  if (topic.length < TOPIC_LIMITS.min || key.replace(/[^\p{L}\p{N}]/gu, '').length < 1) {
    return { ok: false, reason: `Type a topic of at least ${TOPIC_LIMITS.min} characters, for example "attention in transformers".` }
  }
  return { ok: true, topic, key }
}
