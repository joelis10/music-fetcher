import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COLOURS, contrast, palette, readable } from '../src/theme.ts'

test('every accent stays readable', () => {
  for (const colour of ['#000000', '#0000ff', '#ff0000', '#123456']) assert.ok(contrast(readable(colour), '#1b2e28') >= 4.5)
  assert.equal(readable('#f2b33d'), '#f2b33d')
})

test('text stays readable in every app colour', () => {
  const extremes = ['#000000', '#ffffff', '#808080', '#0000ff', '#00ff00', '#ff0000', '#ffff00', '#ff00ff', '#00ffff']
  for (const colour of [...COLOURS.map((c) => c.colour), ...extremes]) {
    for (const accent of [undefined, '#0000ff', '#ffffff']) {
      const p = palette({ colour, accent })
      const check = (front: string, back: string, least: number) =>
        assert.ok(contrast(p[front], p[back]) >= least, `${front} on ${back} with ${colour}: ${contrast(p[front], p[back])}`)
      check('text', 'line', 4.5)
      check('muted', 'raised', 4.5)
      check('accent', 'raised', 4.5)
      check('ground', 'accent', 4.5)
      // Status colours don't change with the theme.
      for (const status of ['#8fd0a5', '#f08a6b']) assert.ok(contrast(status, p.raised) >= 4.5, `${status} with ${colour}`)
    }
  }
})

test('the original look only changes its accent, and grey stays grey', () => {
  assert.deepEqual(palette({}), { accent: '#f2b33d' })
  const { ground } = palette({ colour: '#808080' })
  assert.equal(ground.slice(1, 3), ground.slice(3, 5))
})
