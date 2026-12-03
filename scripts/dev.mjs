process.env.DEMO_MODE ??= '1';
process.env.HOST ??= '127.0.0.1';
await import('../src/index.mjs');
