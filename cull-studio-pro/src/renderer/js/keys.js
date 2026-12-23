// Customisable keyboard shortcuts.
export const DEFAULT_KEYS = {
  pick: 'p', reject: 'x', unflag: 'u', star0: '0', star1: '1', star2: '2', star3: '3', star4: '4', star5: '5',
  prev: 'ArrowLeft', next: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', loupe: ' ', zoom: 'z', compare: 'c', grid: 'g',
  accept: 'a', red: '6', yellow: '7', green: '8', blue: '9', purple: 'Shift+6',
  undo: 'Ctrl+z', redo: 'Ctrl+Shift+z', save: 'Ctrl+s', nextGroup: 'n', selectAll: 'Ctrl+a', fullscreen: 'F11', enter: 'Enter', escape: 'Escape'
};
export function comboOf(e) {
  let k = e.key;
  if (k.length === 1) k = k.toLowerCase();
  if (e.shiftKey && /^[0-9]$/.test(e.code.replace(/^Digit/, ''))) k = e.code.replace(/^Digit/, ''); // Shift+6 on any layout
  return (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey && k.length === 1 ? 'Shift+' : e.shiftKey && !/^Arrow/.test(k) ? 'Shift+' : '') + k;
}
export const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '');
export const CTRL = IS_MAC ? '⌘' : 'Ctrl'; // shown to the user; shortcuts accept Cmd or Ctrl either way
export function keyLabel(c) {
  if (!c) return 'None';
  return c.split('+').map(p => (IS_MAC && p === 'Ctrl' ? '⌘' : p)).map(p => (p === ' ' ? 'Space' : p.length === 1 ? p.toUpperCase() : p.replace('Arrow', '').replace('Escape', 'Esc'))).join('+')
    .replace(/^Left$/, '←').replace(/^Right$/, '→').replace(/^Up$/, '↑').replace(/^Down$/, '↓');
}
