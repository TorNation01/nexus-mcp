import { EventEmitter } from 'node:events';

import type { Logger } from 'pino';

export type EventHandler<T = unknown> = (payload: T) => void | Promise<void>;

export class EventBus {
  private emitter: EventEmitter;
  private logger: Logger;

  constructor(logger: Logger) {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
    this.logger = logger;
  }

  emit<T = unknown>(event: string, payload: T): void {
    this.logger.debug({ event, payload }, 'event-bus emit');
    this.emitter.emit(event, payload);
  }

  on<T = unknown>(event: string, handler: EventHandler<T>): () => void {
    const wrapped = (payload: T): void => {
      try {
        const result = handler(payload);
        if (result instanceof Promise) {
          result.catch((error: unknown) => {
            this.logger.error({ event, error }, 'async event handler threw');
          });
        }
      } catch (error) {
        this.logger.error({ event, error }, 'sync event handler threw');
      }
    };
    this.emitter.on(event, wrapped as (...args: unknown[]) => void);
    return () => {
      this.emitter.off(event, wrapped as (...args: unknown[]) => void);
    };
  }

  once<T = unknown>(event: string, handler: EventHandler<T>): void {
    this.emitter.once(event, handler as (...args: unknown[]) => void);
  }

  removeAllListeners(event?: string): void {
    this.emitter.removeAllListeners(event);
  }
}
