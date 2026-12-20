/**
 * DEV-ONLY: a canned answer from the learn edge function, so /learn?fixture
 * shows a full result without a network, a model or a YouTube key. Used by
 * src/dev/fixture.js; dropped from production builds with it.
 *
 * The video rows point at YouTube searches, not at made-up video ids: even
 * a fixture should not link to a video nobody checked.
 */

import { topicKey, cleanTopic } from '../lib/learn/topic'
import { searchLinks } from '../lib/learn/videos'

const search = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`

function explanationFor(topic) {
  return {
    title: topic,
    what_it_is:
      'Picture a chat model answering a long question. For every new token it has to look back at every earlier token, and without help it recomputes the keys and values for the whole prefix each step, so step 500 costs roughly 500 times step one. A **KV cache** keeps the keys and values from earlier steps in memory, so each new token only computes its own and reads the rest. It is why the first token of an answer is slow and the rest stream quickly.',
    click:
      'Attention for the new token needs `q` for that token only, but `k` and `v` for every token so far, and those never change once computed. So you compute them once, append them to a buffer, and from then on each step does one row of work instead of the whole matrix. You trade memory for time, and the memory grows with sequence length, layers and heads.',
    example: {
      setup:
        'One attention layer, head size 64, generating token by token. You already ran the prompt of 10 tokens through it, so the cache holds `k` and `v` of shape (10, 64).',
      steps: [
        'Embed the new token and project it to `q`, `k` and `v`, each of shape (1, 64).',
        'Append the new `k` and `v` to the cache, which is now (11, 64).',
        'Score `q` against all 11 keys, scale by the square root of 64, and take the softmax.',
        'Weight the 11 cached values by those scores and sum: that is the output for this token.',
      ],
      code: 'k_cache = torch.cat([k_cache, k_new], dim=0)\nv_cache = torch.cat([v_cache, v_new], dim=0)\nw = (q @ k_cache.T / 64 ** 0.5).softmax(-1)\nout = w @ v_cache',
    },
    traps: [
      'Memory, not compute, becomes the limit: the cache is 2 x layers x heads x head size x tokens per sequence, and long contexts run out of GPU memory before they run out of time.',
      'Positions must be applied before caching. With rotary embeddings, rotate `k` at its own position, then cache it; rotating again later double-counts.',
      'A cache belongs to one sequence. Reusing it across a batch with different prompts mixes their histories silently.',
    ],
    check: 'If you double the context length, what happens to the time per new token with a cache, and what happens to the memory?',
    next: ['Multi-query and grouped-query attention', 'Paged attention in vLLM', 'Speculative decoding'],
    search_query: cleanTopic(topic),
  }
}

/** What the learn function answers for `topic`, shaped exactly like the real one. */
export function learnFixtureResult(rawTopic, { refresh = false } = {}) {
  const topic = cleanTopic(rawTopic) || 'KV cache'
  const q = topic
  return {
    ok: true,
    topic,
    key: topicKey(topic),
    explanation: explanationFor(topic),
    videos: {
      source: 'youtube',
      items: [
        { kind: 'playlist', id: 'fx1', title: `${q}: building it from scratch`, channel: 'Fixture Channel A', url: search(`${q} from scratch`), parts: 6, typicalSeconds: 840, typical: '14 min', views: 312000, likes: 14100, publishedAt: '2025-08-01T00:00:00Z', why: '4.5% like rate on 312K views' },
        { kind: 'playlist', id: 'fx2', title: `Inference engineering, ${q} and friends`, channel: 'Fixture Channel B', url: search(`${q} inference`), parts: 9, typicalSeconds: 1260, typical: '21 min', views: 98000, likes: 3900, publishedAt: '2026-02-11T00:00:00Z', why: '4.0% like rate on 98K views' },
        { kind: 'series', id: 'fx3', title: `${q} explained, part 1 of 3`, channel: 'Fixture Channel C', url: search(`${q} part 1`), parts: 3, typicalSeconds: 1500, typical: '25 min', views: 54000, likes: 1900, publishedAt: '2025-11-20T00:00:00Z', why: '3.5% like rate on 54K views' },
        { kind: 'video', id: 'fx4', title: `${q} in 12 minutes, with code`, channel: 'Fixture Channel D', url: search(`${q} with code`), parts: null, typicalSeconds: 720, typical: '12 min', views: 41000, likes: 1200, publishedAt: '2026-05-02T00:00:00Z', why: '2.9% like rate on 41K views' },
      ],
      searches: [],
      note: null,
    },
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    cached: false,
    createdAt: new Date().toISOString(),
    saved: true,
    refreshed: refresh,
  }
}

/** Stored rows for the Recent list (learning_topics, 059). */
export function learnFixtureRows(isoAt) {
  const row = (n, topic, daysAgo, videosSearchOnly = false) => {
    const r = learnFixtureResult(topic)
    return {
      id: `00000000-0000-4000-8000-0000000059${String(n).padStart(2, '0')}`,
      topic: r.topic,
      topic_key: r.key,
      explanation: r.explanation,
      videos: videosSearchOnly
        ? { source: 'search', items: [], searches: searchLinks(r.topic), note: 'No YouTube key is set, so these are searches, not recommendations.' }
        : r.videos,
      explanation_source: n % 2 ? 'nvidia' : 'claude',
      video_source: videosSearchOnly ? 'search' : 'youtube',
      model: n % 2 ? 'nvidia/nemotron-3.5-lightning-30b-a3b' : 'claude-haiku-5-5',
      created_at: isoAt(-daysAgo, 21, 15),
    }
  }
  return [row(1, 'Grouped-query attention', 1), row(2, 'Contrastive loss for image and text', 4, true), row(3, 'Docker multi-stage builds', 12)]
}
