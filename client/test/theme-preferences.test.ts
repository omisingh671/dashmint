import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parsePinnedSources, pinnedSourcesKey, toggleSourcePin } from '../src/lib/pinnedSources';
import { DEFAULT_THEME, resolveTheme, THEMES, THEME_BOOTSTRAP, THEME_STORAGE_KEY } from '../src/lib/theme';

test('the first-paint script and preference resolver agree for all themes and stale values', () => {
  for (const value of [...THEMES.map(theme => theme.id), 'dark', 'constructor', '', null]) {
    const dataset = { theme: DEFAULT_THEME };
    runInNewContext(THEME_BOOTSTRAP, {
      document: { documentElement: { dataset } },
      localStorage: { getItem(key: string) { assert.equal(key, THEME_STORAGE_KEY); return value; } }
    });
    assert.equal(dataset.theme, resolveTheme(value));
  }
});

test('first paint uses the server default if access to storage throws', () => {
  const dataset = { theme: DEFAULT_THEME };
  assert.doesNotThrow(() => runInNewContext(THEME_BOOTSTRAP, {
    document: { documentElement: { dataset } },
    get localStorage() { throw new Error('Storage blocked'); }
  }));
  assert.equal(dataset.theme, DEFAULT_THEME);
});

test('source pins keep their order, recover from invalid data, and use an account-specific key', () => {
  assert.notEqual(pinnedSourcesKey('operator-a'), pinnedSourcesKey('operator-b'));
  assert.deepEqual(parsePinnedSources('{bad json'), []);
  assert.deepEqual(parsePinnedSources('{"source":"a"}'), []);
  const restored = parsePinnedSources('["first","second",null,"first",""]');
  assert.deepEqual(restored, ['first', 'second']);
  assert.deepEqual(toggleSourcePin(restored, 'third'), ['first', 'second', 'third']);
  assert.deepEqual(toggleSourcePin(restored, 'first'), ['second']);
});

function contrast(first: number[], second: number[]) {
  function luminance(rgb: number[]) {
    const linear = rgb.map(component => {
      const value = component / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('all registered palettes keep readable text and visible control boundaries', () => {
  const css = readFileSync(new URL('../src/app/themes.css', import.meta.url), 'utf8');
  for (const theme of THEMES) {
    const palette = css.match(new RegExp(`\\[data-theme="${theme.id}"\\]\\s*\\{([^}]+)\\}`))?.[1];
    assert.ok(palette, theme.id);
    function rgb(token: string) {
      const hex = palette?.match(new RegExp(`--${token}: #([a-f\\d]{6});`))?.[1];
      assert.ok(hex, `${theme.id} ${token}`);
      return [0, 2, 4].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
    }
    const white = [255, 255, 255];
    const rail = rgb('sidebar-bg');
    const railSurface = rgb('rail-surface');
    const railMuted = rgb('rail-muted');
    const accent = rgb('accent');
    for (const [ink, surface] of [
      [white, accent], [rgb('rail-ink'), rail], [railMuted, railSurface],
      [rgb('text-muted'), rgb('surface-subtle')], [rgb('accent-ink'), rgb('accent-soft')],
      [rgb('rail-accent'), railSurface]
    ]) assert.ok(contrast(ink, surface) >= 4.5, theme.id);
    const control = rgb('text-muted').map((component, index) => component * 0.73 + white[index] * 0.27);
    const railControl = railMuted.map((component, index) => component * 0.60 + railSurface[index] * 0.40);
    assert.ok(contrast(control, white) >= 3, theme.id);
    assert.ok(contrast(railControl, railSurface) >= 3, theme.id);
    assert.ok(contrast(accent, rgb('background')) >= 3, theme.id);
    for (let idx = 1; idx <= 8; idx++) {
      rgb(`chart-${idx}`);
    }
  }
});
