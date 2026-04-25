import { describe, it, expect } from 'vitest';
import pino from 'pino';

import { EventBus } from '../utils/event-bus.js';

const silent = pino({ level: 'silent' });

describe('EventBus', () => {
  it('delivers events to subscribed handlers', () => {
    const bus = new EventBus(silent);
    const seen: number[] = [];
    bus.on<number>('tick', (n) => seen.push(n));
    bus.emit('tick', 1);
    bus.emit('tick', 2);
    expect(seen).toEqual([1, 2]);
  });

  it('off unsubscribes', () => {
    const bus = new EventBus(silent);
    const seen: number[] = [];
    const off = bus.on<number>('tick', (n) => seen.push(n));
    bus.emit('tick', 1);
    off();
    bus.emit('tick', 2);
    expect(seen).toEqual([1]);
  });

  it('catches handler exceptions and continues', async () => {
    const bus = new EventBus(silent);
    const seen: number[] = [];
    bus.on<number>('go', () => {
      throw new Error('boom');
    });
    bus.on<number>('go', (n) => {
      seen.push(n);
    });
    bus.emit('go', 42);
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual([42]);
  });
});
