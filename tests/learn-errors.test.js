import { describe, it, expect } from 'vitest'
import { failureText } from '../src/lib/learn/errors.js'

describe('failureText', () => {
  it('says what to do when the function is not deployed', () => {
    expect(failureText({ name: 'FunctionsHttpError', status: 404 })).toMatch(/Deploy Diet Functions/)
  })
  it('asks for a fresh sign-in on 401 and names the owner rule on 403', () => {
    expect(failureText({ name: 'FunctionsHttpError', status: 401 })).toMatch(/Sign out and in again/)
    expect(failureText({ name: 'FunctionsHttpError', status: 403 })).toMatch(/owner/)
  })
  it('blames the connection when the request never arrived', () => {
    expect(failureText({ name: 'FunctionsFetchError' })).toMatch(/connection/)
    expect(failureText({ name: 'FunctionsRelayError' })).toMatch(/connection/)
  })
  it('passes the function reason through, with a next step', () => {
    expect(failureText({ reason: 'Could not write an explanation: NVIDIA 503' })).toBe('Could not write an explanation: NVIDIA 503. Try again in a minute.')
    expect(failureText({ reason: 'Type a topic of at least 2 characters.' })).toBe('Type a topic of at least 2 characters.')
  })
  it('never answers nothing', () => {
    expect(failureText({})).toMatch(/Try again/)
    expect(failureText(null)).toMatch(/Try again/)
  })
})
