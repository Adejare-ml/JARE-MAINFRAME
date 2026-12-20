// Shared test data for the Learn feature (src/lib/learn).

export const words = (n, w = 'word') => Array.from({ length: n }, () => w).join(' ')

export const GOOD = {
  title: 'Attention in transformers',
  what_it_is: `Attention lets every token look at every other token and decide how much each one matters. ${words(60)}`,
  click: `Attention is a soft dictionary lookup: queries ask, keys answer, values are what you get back. ${words(50)}`,
  example: {
    setup: `Take a three-token sentence and one head of size 4. ${words(30)}`,
    steps: [`Project each token to q, k and v with three linear layers. ${words(20)}`, `Score q against every k, scale by the square root of d, softmax. ${words(20)}`, `Weight the values by those scores and sum. ${words(20)}`],
    code: 'scores = q @ k.T / d ** 0.5\nweights = scores.softmax(-1)\nout = weights @ v',
  },
  traps: [`Forgetting the scale makes softmax saturate. ${words(15)}`, `Masking after softmax leaks the future. ${words(15)}`],
  check: 'If d doubles and you drop the scale, what happens to the softmax?',
  next: ['Multi-head attention', 'KV caching for inference'],
  search_query: 'attention mechanism transformers',
}

