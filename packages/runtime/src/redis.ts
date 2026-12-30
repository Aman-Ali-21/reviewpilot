import { Redis } from 'ioredis';

export interface RedisOptions {
  url: string;
  timeoutMs: number;
  /** Called on the first connection and again after each outage. */
  onConnected?: () => void;
  /** Called once per outage, not once per reconnection attempt. */
  onConnectionLost: (error: Error) => void;
}

export interface RedisConnection {
  /** Resolves when Redis answers, and rejects otherwise. */
  ping(): Promise<void>;
  close(): void;
}

export function connectRedis(options: RedisOptions): RedisConnection {
  const client = new Redis(options.url, {
    connectTimeout: options.timeoutMs,
    commandTimeout: options.timeoutMs,
    // Fail at once while disconnected, instead of holding commands until Redis returns.
    enableOfflineQueue: false,
  });

  let outageReported = false;
  let closed = false;
  client.on('ready', () => {
    outageReported = false;
    options.onConnected?.();
  });
  client.on('error', (error: Error) => {
    // Closing during connection setup also emits an error, which is not an outage.
    if (closed || outageReported) return;
    outageReported = true;
    options.onConnectionLost(error);
  });

  return {
    async ping() {
      await client.ping();
    },
    close() {
      closed = true;
      client.disconnect();
    },
  };
}
