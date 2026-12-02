import { afterEach, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
const browser = new Window({ url: 'https://example.test/app' });
Object.assign(globalThis, { window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage, location: browser.location,
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  innerWidth: 1512, innerHeight: 982, matchMedia: browser.matchMedia.bind(browser), IS_REACT_ACT_ENVIRONMENT: true });
let completeExit: (() => void) | undefined;
mock.module('../src/features/work/WidgetPetRig', () => ({
  WidgetPetRig: ({presence, onExited}: {presence: string; onExited: () => void}) => {
    completeExit = onExited;
    return <div data-pet data-presence={presence} />;
  },
}));
mock.module('../src/features/work/WidgetTimerText', () => ({ WidgetTimerText: ({time}: {time:string}) => <b>{time}</b> }));
const { Widget } = await import('../src/features/work/Widget');
const host = document.createElement('div'); document.body.append(host); let root = createRoot(host);
const state = { sessionId: 'click-test', remainingMs: 60000, durationMs: 120000, phase: 'focus' as const, paused: false, bad: false, badSince: null, cycle: 1, cycles: 2 };
const actions: string[] = []; let drags = 0;
afterEach(async () => { await act(() => root.unmount()); root = createRoot(host); actions.length = 0; drags = 0; });
async function render(native = false) {
  await act(() => root.render(<Widget state={state} native={native} onAction={a => actions.push(a)} onDrag={() => drags++} />));
  const pet = host.querySelector<HTMLDivElement>('.work-widget-character')!;
  let captured = false;
  pet.setPointerCapture = () => { captured = true; }; pet.hasPointerCapture = () => captured; pet.releasePointerCapture = () => { captured = false; };
  return pet;
}
async function pointer(target: Element, type: string, x = 500, y = 500, button = 0) {
  await act(() => target.dispatchEvent(new browser.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button, clientX: x, clientY: y }) as unknown as Event));
}
test('pet click, bubble click, keyboard and bar background open once; controls keep their own actions', async () => {
  const pet = await render();
  for (const target of [host.querySelector('[data-pet]')!, host.querySelector('.work-widget-speech')!]) {
    await pointer(target, 'pointerdown'); await pointer(pet, 'pointerup');
  }
  await act(() => pet.click());
  await act(() => pet.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event));
  for (const selector of ['.work-widget-bar', 'progress', '.work-widget-time', '.work-widget-toggle', '.work-widget-stop']) {
    await act(() => host.querySelector<HTMLElement>(selector)!.click());
  }
  expect(actions).toEqual(['open','open','open','open','open','open','open','pause','finish']);
});
test('drag, cancelled gesture and secondary click never open the main window', async () => {
  const pet = await render(); const before = host.querySelector<HTMLElement>('aside')!.style.left;
  await pointer(pet,'pointerdown'); await pointer(pet,'pointermove',450,450); await pointer(pet,'pointermove'); await pointer(pet,'pointerup');
  expect(actions).toEqual([]);
  await pointer(pet,'pointerdown'); await pointer(pet,'pointermove',450,450); await pointer(pet,'pointercancel'); await pointer(pet,'pointerup');
  expect(host.querySelector<HTMLElement>('aside')!.style.left).toBe(before);
  await pointer(pet,'pointerdown',500,500,2); await pointer(pet,'pointerup',500,500,2);
  expect(actions).toEqual([]); expect(drags).toBe(0);
});
test('native pet waits for movement before OS drag and does not open on drag completion', async () => {
  const pet = await render(true);
  await pointer(pet,'pointerdown'); await pointer(pet,'pointermove',502,500); await pointer(pet,'pointerup',502,500);
  expect(actions).toEqual(['open']); expect(drags).toBe(0); actions.length = 0;
  await pointer(pet,'pointerdown'); await pointer(pet,'pointermove',510,500); await pointer(pet,'pointerup',510,500);
  expect(drags).toBe(1); expect(actions).toEqual([]);
  await pointer(pet,'pointerdown'); await act(() => browser.dispatchEvent(new browser.Event('blur'))); await pointer(pet,'pointerup');
  expect(actions).toEqual([]);
  await pointer(pet,'pointerdown'); await pointer(pet,'pointerup'); expect(actions).toEqual(['open']);
});

test('outgoing feedback keeps its width until the existing fade has finished', async () => {
  const now = Date.now();
  const event = { id:'long', code:'general' as const, text:'Right shoulder higher! Reset your chin position!', startedAt:now, endsAt:now+60000, whileBad:true };
  const value = {...state,bad:true,badSince:now,feedbackVersion:1 as const,speech:event};
  await act(() => root.render(<Widget state={value} onAction={() => {}} />));
  const width = () => +host.querySelector<HTMLElement>('aside')!.style.getPropertyValue('--widget-bubbleWidth').replace('px','');
  const before = width();
  await act(() => root.render(<Widget state={{...value,speech:{...event,id:'short',text:'顔が近い！'}}} onAction={() => {}} />));
  expect(host.querySelector('.work-widget-speech span')!.textContent).toBe(event.text);
  expect(width()).toBe(before);
  await act(() => new Promise(resolve => setTimeout(resolve, 350)));
  expect(host.querySelector('.work-widget-speech span')!.textContent).toBe('顔が近い！');
  expect(width()).toBeLessThan(before);
});


test('closing retains the timer until the pet exits; reopening cancels concealment', async () => {
  let hidden = 0;
  const onHidden = () => { hidden++; };
  const show = (value: typeof state | null) => act(() => root.render(<Widget state={value} onAction={() => {}} onHidden={onHidden} />));
  await show(state);
  const pet = host.querySelector('[data-pet]');
  await show(null);
  expect(host.querySelector('aside')?.hasAttribute('inert')).toBe(true);
  expect(pet?.getAttribute('data-presence')).toBe('exiting');
  expect(hidden).toBe(0);
  await show(state);
  expect(host.querySelector('[data-pet]')).toBe(pet);
  expect(pet?.getAttribute('data-presence')).toBe('visible');
  expect(host.querySelector('aside')?.hasAttribute('inert')).toBe(false);
  await show(null);
  await act(() => completeExit?.());
  expect(host.querySelector('aside')).toBeNull();
  expect(hidden).toBe(1);
  await show({...state,sessionId:'next-session'});
  expect(host.querySelector('[data-pet]')).not.toBe(pet);
});

test('an already hidden widget acknowledges a new host close without waiting for an asset', async () => {
  let generation = 0;
  const draw = (value: number) => act(() => root.render(<Widget state={null} onAction={() => {}} onHidden={() => { generation = value; }} />));
  await draw(8);
  expect(generation).toBe(8);
  await draw(10);
  expect(generation).toBe(10);
  expect(host.querySelector('aside')).toBeNull();
});
